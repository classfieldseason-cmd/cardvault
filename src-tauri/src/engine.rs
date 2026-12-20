use crate::models::{
    CardVolume, ConflictPolicy, FileTransferEvent, LedgerEntry, StorageTarget, SyncHistoryRecord,
    SyncProgress, SyncStage,
};
use crate::organizer::suffixed_rel_path;
use crate::scanner::scan_card_files;
use crate::state::AppState;
use crate::storage::build_backend;
use anyhow::{bail, Result};
use chrono::Local;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;

/// Event channel names emitted to the frontend.
pub const EVT_SYNC_PROGRESS: &str = "cardvault:sync-progress";
pub const EVT_FILE_EVENT: &str = "cardvault:file-event";
pub const EVT_SYNC_FINISHED: &str = "cardvault:sync-finished";
pub const EVT_CARDS_CHANGED: &str = "cardvault:cards-changed";
pub const EVT_AUTO_SYNC_COUNTDOWN: &str = "cardvault:auto-sync-countdown";

/// Start a multi-target incremental backup & organization run for the specified card.
pub async fn run_sync_job(
    app: AppHandle,
    state: Arc<AppState>,
    card: CardVolume,
    target_ids: Vec<String>,
) -> Result<SyncHistoryRecord> {
    if state.is_sync_running().await {
        bail!("当前已有同步任务正在运行，请等待完成或先取消");
    }

    let (targets, rule) = {
        let cfg = state.config.read().await;
        let selected: Vec<StorageTarget> = if target_ids.is_empty() {
            cfg.targets.iter().filter(|t| t.enabled).cloned().collect()
        } else {
            cfg.targets
                .iter()
                .filter(|t| target_ids.contains(&t.id))
                .cloned()
                .collect()
        };
        (selected, cfg.organizer.clone())
    };

    if targets.is_empty() {
        bail!("尚未配置或启用任何存储目标（请在「存储目标」中添加 NAS SMB / FTP / WebDAV / 网盘挂载或本地目录）");
    }

    let cancel_token = CancellationToken::new();
    {
        let mut guard = state.active_cancel.lock().await;
        *guard = Some(cancel_token.clone());
    }

    let task_id = uuid::Uuid::new_v4().to_string();
    let started_at = Local::now().to_rfc3339();
    let run_start = Instant::now();

    let mut progress = SyncProgress {
        task_id: task_id.clone(),
        card_id: card.id.clone(),
        card_name: card.name.clone(),
        stage: SyncStage::Scanning,
        current_target_id: None,
        current_target_name: None,
        target_index: 0,
        target_count: targets.len(),
        total_files: 0,
        completed_files: 0,
        skipped_files: 0,
        failed_files: 0,
        total_bytes: 0,
        transferred_bytes: 0,
        current_file_name: None,
        current_dest_path: None,
        current_file_bytes: 0,
        current_file_total_bytes: 0,
        speed_bytes_per_sec: 0.0,
        eta_secs: None,
        last_created_folder: None,
        message: format!("正在扫描 {} 中的照片与视频并读取 EXIF 信息...", card.name),
    };
    emit_progress(&app, &state, &progress).await;

    let selected_ids: Vec<String> = targets.iter().map(|t| t.id.clone()).collect();
    let files = match scan_card_files(&card, &rule, &state, &selected_ids).await {
        Ok(f) => f,
        Err(err) => {
            progress.stage = SyncStage::Failed;
            progress.message = format!("扫描存储卡失败：{}", err);
            emit_progress(&app, &state, &progress).await;
            clear_cancel(&state).await;
            return Err(err);
        }
    };

    progress.stage = SyncStage::Organizing;
    progress.total_files = files.len() * targets.len();
    progress.total_bytes = files.iter().map(|f| f.size_bytes).sum::<u64>() * (targets.len() as u64);
    progress.message = format!(
        "发现 {} 个媒体文件，正在按规则「{}」规划整理路径...",
        files.len(),
        rule.path_template
    );
    emit_progress(&app, &state, &progress).await;

    let mut transferred_files_count = 0usize;
    let mut skipped_files_count = 0usize;
    let mut failed_files_count = 0usize;
    let mut transferred_bytes_total = 0u64;
    let mut errors: Vec<String> = Vec::new();
    let mut last_dest_subpath: Option<String> = None;

    let shared_transferred = Arc::new(AtomicU64::new(0));

    'target_loop: for (t_idx, target) in targets.iter().enumerate() {
        if cancel_token.is_cancelled() {
            break 'target_loop;
        }

        progress.stage = SyncStage::Transferring;
        progress.target_index = t_idx + 1;
        progress.current_target_id = Some(target.id.clone());
        progress.current_target_name = Some(target.name.clone());
        progress.message = format!("正在连接存储目标「{}」...", target.name);
        emit_progress(&app, &state, &progress).await;

        let backend = match build_backend(target) {
            Ok(b) => b,
            Err(err) => {
                let msg = format!("初始化目标「{}」失败：{}", target.name, err);
                errors.push(msg.clone());
                failed_files_count += files.len();
                progress.failed_files = failed_files_count;
                progress.message = msg;
                emit_progress(&app, &state, &progress).await;
                continue;
            }
        };

        let mut target_synced_files_delta = 0u64;
        let mut target_synced_bytes_delta = 0u64;
        let mut target_last_folder: Option<String> = None;

        for file in &files {
            if cancel_token.is_cancelled() {
                break 'target_loop;
            }

            let mut dest_rel = file.dest_rel_path.clone();
            progress.current_file_name = Some(file.file_name.clone());
            progress.current_dest_path = Some(dest_rel.clone());
            progress.current_file_bytes = 0;
            progress.current_file_total_bytes = file.size_bytes;

            // 1. Check incremental ledger first (fast local deduplication).
            let already_in_ledger = state.is_backed_up(&target.id, &file.fingerprint).await;
            if already_in_ledger && rule.conflict_policy == ConflictPolicy::SkipDuplicate {
                skipped_files_count += 1;
                progress.skipped_files = skipped_files_count;
                progress.completed_files =
                    transferred_files_count + skipped_files_count + failed_files_count;
                // Adjust remaining total_bytes so progress % and ETA reflect actual remaining work cleanly.
                progress.total_bytes = progress.total_bytes.saturating_sub(file.size_bytes);
                progress.message = format!("跳过已备份文件：{}", file.file_name);
                emit_file_event(
                    &app,
                    FileTransferEvent {
                        task_id: task_id.clone(),
                        target_id: target.id.clone(),
                        target_name: target.name.clone(),
                        file_name: file.file_name.clone(),
                        dest_rel_path: dest_rel.clone(),
                        kind: file.kind,
                        size_bytes: file.size_bytes,
                        status: "skipped".to_string(),
                        error: None,
                        timestamp: Local::now().to_rfc3339(),
                    },
                );
                emit_progress(&app, &state, &progress).await;
                continue;
            }

            // 2. Check remote destination existence according to conflict policy.
            match rule.conflict_policy {
                ConflictPolicy::SkipDuplicate => {
                    if backend
                        .file_exists(&dest_rel, file.size_bytes)
                        .await
                        .unwrap_or(false)
                    {
                        // Also record into ledger so future scans skip without network round-trip.
                        state
                            .record_synced_file(
                                &target.id,
                                LedgerEntry {
                                    fingerprint: file.fingerprint.clone(),
                                    size_bytes: file.size_bytes,
                                    dest_rel_path: dest_rel.clone(),
                                    synced_at: Local::now().to_rfc3339(),
                                },
                            )
                            .await;
                        skipped_files_count += 1;
                        progress.skipped_files = skipped_files_count;
                        progress.completed_files =
                            transferred_files_count + skipped_files_count + failed_files_count;
                        progress.total_bytes = progress.total_bytes.saturating_sub(file.size_bytes);
                        if let Some((folder, _)) = dest_rel.rsplit_once('/') {
                            target_last_folder = Some(folder.to_string());
                        }
                        emit_file_event(
                            &app,
                            FileTransferEvent {
                                task_id: task_id.clone(),
                                target_id: target.id.clone(),
                                target_name: target.name.clone(),
                                file_name: file.file_name.clone(),
                                dest_rel_path: dest_rel.clone(),
                                kind: file.kind,
                                size_bytes: file.size_bytes,
                                status: "skipped".to_string(),
                                error: None,
                                timestamp: Local::now().to_rfc3339(),
                            },
                        );
                        emit_progress(&app, &state, &progress).await;
                        continue;
                    }
                }
                ConflictPolicy::Rename => {
                    let mut suffix = 1usize;
                    while backend.file_exists(&dest_rel, 0).await.unwrap_or(false) && suffix < 1000
                    {
                        dest_rel = suffixed_rel_path(&file.dest_rel_path, suffix);
                        suffix += 1;
                    }
                    progress.current_dest_path = Some(dest_rel.clone());
                }
                ConflictPolicy::Overwrite => {}
            }

            // 3. Stream upload with live throttled progress emitter.
            let file_progress_bytes = Arc::new(AtomicU64::new(0));
            let fp_cb = file_progress_bytes.clone();
            let shared_cb = shared_transferred.clone();

            let last_emit = Arc::new(std::sync::Mutex::new(Instant::now() - Duration::from_secs(1)));
            let app_cb = app.clone();
            let base_snapshot = progress.clone();
            let total_bytes_snapshot = progress.total_bytes;

            let cb = Arc::new(move |delta: u64| {
                let cur_file = fp_cb.fetch_add(delta, Ordering::Relaxed) + delta;
                let cur_total = shared_cb.fetch_add(delta, Ordering::Relaxed) + delta;
                if let Ok(mut last) = last_emit.try_lock() {
                    if last.elapsed() >= Duration::from_millis(120) {
                        *last = Instant::now();
                        let elapsed = run_start.elapsed().as_secs_f64().max(0.1);
                        let speed = cur_total as f64 / elapsed;
                        let remaining = total_bytes_snapshot.saturating_sub(cur_total);
                        let eta = if speed > 100.0 {
                            Some((remaining as f64 / speed) as u64)
                        } else {
                            None
                        };
                        let mut snap = base_snapshot.clone();
                        snap.transferred_bytes = cur_total;
                        snap.current_file_bytes = cur_file;
                        snap.speed_bytes_per_sec = speed;
                        snap.eta_secs = eta;
                        snap.message = format!(
                            "正在转存 {} → {}",
                            snap.current_file_name.as_deref().unwrap_or(""),
                            snap.current_dest_path.as_deref().unwrap_or("")
                        );
                        let _ = app_cb.emit(EVT_SYNC_PROGRESS, &snap);
                    }
                }
            });

            match backend
                .upload_file(
                    Path::new(&file.source_path),
                    &dest_rel,
                    file.mtime_secs,
                    rule.verify_checksum,
                    cb,
                    cancel_token.clone(),
                )
                .await
            {
                Ok(outcome) => {
                    transferred_files_count += 1;
                    transferred_bytes_total += outcome.bytes_written;
                    target_synced_files_delta += 1;
                    target_synced_bytes_delta += outcome.bytes_written;

                    if let Some((folder, _)) = dest_rel.rsplit_once('/') {
                        target_last_folder = Some(folder.to_string());
                        last_dest_subpath = Some(folder.to_string());
                        progress.last_created_folder = Some(folder.to_string());
                    }

                    state
                        .record_synced_file(
                            &target.id,
                            LedgerEntry {
                                fingerprint: file.fingerprint.clone(),
                                size_bytes: file.size_bytes,
                                dest_rel_path: dest_rel.clone(),
                                synced_at: Local::now().to_rfc3339(),
                            },
                        )
                        .await;

                    let elapsed = run_start.elapsed().as_secs_f64().max(0.1);
                    let cur_total = shared_transferred.load(Ordering::Relaxed);
                    progress.transferred_bytes = cur_total;
                    progress.current_file_bytes = outcome.bytes_written;
                    progress.completed_files =
                        transferred_files_count + skipped_files_count + failed_files_count;
                    progress.speed_bytes_per_sec = cur_total as f64 / elapsed;
                    let remaining = progress.total_bytes.saturating_sub(cur_total);
                    progress.eta_secs = if progress.speed_bytes_per_sec > 100.0 {
                        Some((remaining as f64 / progress.speed_bytes_per_sec) as u64)
                    } else {
                        None
                    };
                    progress.message = format!("已完成 {} → {}", file.file_name, dest_rel);

                    emit_file_event(
                        &app,
                        FileTransferEvent {
                            task_id: task_id.clone(),
                            target_id: target.id.clone(),
                            target_name: target.name.clone(),
                            file_name: file.file_name.clone(),
                            dest_rel_path: dest_rel.clone(),
                            kind: file.kind,
                            size_bytes: outcome.bytes_written,
                            status: "transferred".to_string(),
                            error: None,
                            timestamp: Local::now().to_rfc3339(),
                        },
                    );
                    emit_progress(&app, &state, &progress).await;
                }
                Err(err) => {
                    if cancel_token.is_cancelled() {
                        break 'target_loop;
                    }
                    let err_msg = format!("[{}] {}: {}", target.name, file.file_name, err);
                    errors.push(err_msg.clone());
                    failed_files_count += 1;
                    progress.failed_files = failed_files_count;
                    progress.completed_files =
                        transferred_files_count + skipped_files_count + failed_files_count;
                    progress.message = err_msg;

                    emit_file_event(
                        &app,
                        FileTransferEvent {
                            task_id: task_id.clone(),
                            target_id: target.id.clone(),
                            target_name: target.name.clone(),
                            file_name: file.file_name.clone(),
                            dest_rel_path: dest_rel.clone(),
                            kind: file.kind,
                            size_bytes: file.size_bytes,
                            status: "failed".to_string(),
                            error: Some(err.to_string()),
                            timestamp: Local::now().to_rfc3339(),
                        },
                    );
                    emit_progress(&app, &state, &progress).await;
                }
            }
        }

        // Update target statistics & last created folder in persisted config.
        if target_synced_files_delta > 0 || target_last_folder.is_some() {
            let mut cfg = state.config.write().await;
            if let Some(t) = cfg.targets.iter_mut().find(|x| x.id == target.id) {
                t.total_synced_files += target_synced_files_delta;
                t.total_synced_bytes += target_synced_bytes_delta;
                t.last_sync_at = Some(Local::now().to_rfc3339());
                if let Some(folder) = target_last_folder {
                    t.last_dest_subpath = Some(folder);
                }
            }
        }
    }

    let _ = state.save_ledger().await;
    let _ = state.save_config().await;

    let final_stage = if cancel_token.is_cancelled() {
        SyncStage::Cancelled
    } else if failed_files_count > 0 && transferred_files_count == 0 && skipped_files_count == 0 {
        SyncStage::Failed
    } else {
        SyncStage::Completed
    };

    let elapsed = run_start.elapsed().as_secs_f64().max(0.1);
    let avg_speed = transferred_bytes_total as f64 / elapsed;

    progress.stage = final_stage;
    progress.eta_secs = Some(0);
    progress.speed_bytes_per_sec = avg_speed;
    progress.message = match final_stage {
        SyncStage::Completed => format!(
            "转存与整理完成！新增 {} 个文件，跳过 {} 个已备份文件{}",
            transferred_files_count,
            skipped_files_count,
            if failed_files_count > 0 {
                format!("，{} 个失败", failed_files_count)
            } else {
                String::new()
            }
        ),
        SyncStage::Cancelled => format!(
            "同步已取消（已完成 {} 个文件）",
            transferred_files_count
        ),
        _ => format!("同步失败（{} 个错误）", errors.len()),
    };

    emit_progress(&app, &state, &progress).await;
    clear_cancel(&state).await;

    let record = SyncHistoryRecord {
        id: task_id,
        card_id: card.id,
        card_name: card.name,
        camera_brand: card.camera_brand,
        target_ids: targets.iter().map(|t| t.id.clone()).collect(),
        target_names: targets.iter().map(|t| t.name.clone()).collect(),
        started_at,
        finished_at: Local::now().to_rfc3339(),
        status: final_stage,
        total_files: progress.total_files,
        transferred_files: transferred_files_count,
        skipped_files: skipped_files_count,
        failed_files: failed_files_count,
        transferred_bytes: transferred_bytes_total,
        avg_speed_bytes_per_sec: avg_speed,
        primary_target_id: targets.first().map(|t| t.id.clone()),
        last_dest_subpath,
        errors: errors.into_iter().take(20).collect(),
    };

    let _ = state.push_history(record.clone()).await;
    let _ = app.emit(EVT_SYNC_FINISHED, &record);

    Ok(record)
}

async fn emit_progress(app: &AppHandle, state: &AppState, progress: &SyncProgress) {
    {
        let mut active = state.active_progress.write().await;
        *active = Some(progress.clone());
    }
    let _ = app.emit(EVT_SYNC_PROGRESS, progress);
}

fn emit_file_event(app: &AppHandle, event: FileTransferEvent) {
    let _ = app.emit(EVT_FILE_EVENT, &event);
}

async fn clear_cancel(state: &AppState) {
    let mut guard = state.active_cancel.lock().await;
    *guard = None;
}
