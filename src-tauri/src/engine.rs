use crate::detector::compute_target_statuses;
use crate::models::{
    CardVolume, ConflictPolicy, FileTransferEvent, LedgerEntry, StorageTarget, SyncHistoryRecord,
    SyncProgress, SyncStage, TargetConfig,
};
use crate::organizer::suffixed_rel_path;
use crate::scanner::scan_card_files;
use crate::state::AppState;
use crate::storage::{build_backend, StorageBackend};
use anyhow::{bail, Result};
use chrono::Local;
use futures_util::stream::{self, StreamExt};
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

/// Event channel names emitted to the frontend.
pub const EVT_SYNC_PROGRESS: &str = "cardvault:sync-progress";
pub const EVT_FILE_EVENT: &str = "cardvault:file-event";
pub const EVT_SYNC_FINISHED: &str = "cardvault:sync-finished";
pub const EVT_CARDS_CHANGED: &str = "cardvault:cards-changed";
pub const EVT_CARD_INSERTED: &str = "cardvault:card-inserted";
pub const EVT_TARGET_STATUSES_CHANGED: &str = "cardvault:target-statuses-changed";
pub const EVT_PORTABLE_TARGET_CONNECTED: &str = "cardvault:portable-target-connected";
pub const EVT_EXTERNAL_DRIVES_CHANGED: &str = "cardvault:external-drives-changed";
pub const EVT_EXTERNAL_DRIVE_CONNECTED: &str = "cardvault:external-drive-connected";

fn is_portable_drive_target(t: &StorageTarget) -> bool {
    matches!(
        &t.config,
        TargetConfig::Local {
            is_removable_drive: true,
            ..
        }
    )
}

/// Resolve default targets according to priority:
/// 1. Online & enabled portable storage target(s) FIRST;
/// 2. Otherwise, last-used non-portable target(s) (e.g. NAS);
/// 3. Otherwise, any remaining enabled online target(s).
pub fn resolve_priority_targets(
    targets: &[StorageTarget],
    last_used_ids: &[String],
) -> Vec<StorageTarget> {
    let statuses = compute_target_statuses(targets);
    let is_online = |id: &str| {
        statuses
            .iter()
            .find(|s| s.target_id == id)
            .map(|s| s.online && !s.is_read_only)
            .unwrap_or(true)
    };

    // Priority 1: Online & enabled portable drive targets
    let portable_online: Vec<StorageTarget> = targets
        .iter()
        .filter(|t| t.enabled && is_portable_drive_target(t) && is_online(&t.id))
        .cloned()
        .collect();
    if !portable_online.is_empty() {
        return portable_online;
    }

    // Priority 2: Last-used targets that are currently online
    let last_used_online: Vec<StorageTarget> = targets
        .iter()
        .filter(|t| last_used_ids.contains(&t.id) && is_online(&t.id))
        .cloned()
        .collect();
    if !last_used_online.is_empty() {
        return last_used_online;
    }

    // Priority 3: Any enabled online target
    targets
        .iter()
        .filter(|t| t.enabled && is_online(&t.id))
        .cloned()
        .collect()
}

/// Start a multi-target incremental backup & organization run for the specified card.
/// Uses persistent backend sessions, directory caches, and concurrent file uploads.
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
        let mut cfg = state.config.write().await;
        let selected: Vec<StorageTarget> = if target_ids.is_empty() {
            resolve_priority_targets(&cfg.targets, &cfg.last_used_target_ids)
        } else {
            cfg.targets
                .iter()
                .filter(|t| target_ids.contains(&t.id))
                .cloned()
                .collect()
        };

        // Preserve non-portable fallback targets (e.g. NAS) when syncing exclusively to a portable drive,
        // so unplugging the portable drive still falls back to the last-used NAS cleanly.
        let non_portable_ids: Vec<String> = selected
            .iter()
            .filter(|t| !is_portable_drive_target(t))
            .map(|t| t.id.clone())
            .collect();
        if !non_portable_ids.is_empty() {
            cfg.last_used_target_ids = non_portable_ids;
        }
        (selected, cfg.organizer.clone())
    };

    if targets.is_empty() {
        bail!("尚未选择或配置任何存储目标（请在「存储目标」中添加 NAS SMB / FTP / WebDAV / 网盘挂载或本地目录）");
    }

    // Persist last_used_target_ids immediately so next card insert remembers the choice.
    let _ = state.save_config().await;

    let cancel_token = CancellationToken::new();
    {
        let mut guard = state.active_cancel.lock().await;
        *guard = Some(cancel_token.clone());
    }

    let task_id = uuid::Uuid::new_v4().to_string();
    let started_at = Local::now().to_rfc3339();

    let initial_progress = SyncProgress {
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
    emit_progress(&app, &state, &initial_progress).await;

    let selected_ids: Vec<String> = targets.iter().map(|t| t.id.clone()).collect();
    let files = match scan_card_files(&card, &rule, &state, &selected_ids).await {
        Ok(f) => f,
        Err(err) => {
            let mut failed = initial_progress;
            failed.stage = SyncStage::Failed;
            failed.message = format!("扫描存储卡失败：{}", err);
            emit_progress(&app, &state, &failed).await;
            clear_cancel(&state).await;
            return Err(err);
        }
    };

    let total_files_all = files.len() * targets.len();
    let initial_total_bytes =
        files.iter().map(|f| f.size_bytes).sum::<u64>() * (targets.len() as u64);

    let mut progress = initial_progress;
    progress.stage = SyncStage::Organizing;
    progress.total_files = total_files_all;
    progress.total_bytes = initial_total_bytes;
    progress.message = format!(
        "发现 {} 个媒体文件，正在按规则「{}」规划整理路径...",
        files.len(),
        rule.path_template
    );
    emit_progress(&app, &state, &progress).await;

    // Start the transfer timer RIGHT HERE — excluding SD card scan/EXIF time so MB/s is accurate!
    let transfer_start = Instant::now();

    let shared_transferred_bytes = Arc::new(AtomicU64::new(0));
    let shared_total_bytes = Arc::new(AtomicU64::new(initial_total_bytes));
    let shared_transferred_files = Arc::new(AtomicUsize::new(0));
    let shared_skipped_files = Arc::new(AtomicUsize::new(0));
    let shared_failed_files = Arc::new(AtomicUsize::new(0));

    let shared_errors: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let shared_last_folder: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let shared_current_file: Arc<Mutex<(Option<String>, Option<String>)>> =
        Arc::new(Mutex::new((None, None)));
    let last_emit = Arc::new(std::sync::Mutex::new(
        Instant::now() - Duration::from_secs(1),
    ));

    for (t_idx, target) in targets.iter().enumerate() {
        if cancel_token.is_cancelled() {
            break;
        }

        let target_idx_1 = t_idx + 1;
        let target_id = target.id.clone();
        let target_name = target.name.clone();

        progress.stage = SyncStage::Transferring;
        progress.target_index = target_idx_1;
        progress.current_target_id = Some(target_id.clone());
        progress.current_target_name = Some(target_name.clone());
        progress.message = format!("正在高速连接「{}」并准备并发转存...", target_name);
        emit_progress(&app, &state, &progress).await;

        let backend: Arc<dyn StorageBackend> = match build_backend(target) {
            Ok(b) => Arc::from(b),
            Err(err) => {
                let msg = format!("初始化目标「{}」失败：{}", target_name, err);
                shared_errors.lock().await.push(msg.clone());
                shared_failed_files.fetch_add(files.len(), Ordering::Relaxed);
                progress.failed_files = shared_failed_files.load(Ordering::Relaxed);
                progress.message = msg;
                emit_progress(&app, &state, &progress).await;
                continue;
            }
        };

        let concurrency = backend.recommended_concurrency().max(1);
        let target_synced_files_delta = Arc::new(AtomicU64::new(0));
        let target_synced_bytes_delta = Arc::new(AtomicU64::new(0));
        let target_last_folder: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

        let files_for_target = files.clone();
        let rule_arc = Arc::new(rule.clone());

        let base_meta = (
            task_id.clone(),
            card.id.clone(),
            card.name.clone(),
            target_id.clone(),
            target_name.clone(),
            target_idx_1,
            targets.len(),
            total_files_all,
        );

        stream::iter(files_for_target)
            .for_each_concurrent(concurrency, |file| {
                let app = app.clone();
                let state = state.clone();
                let backend = backend.clone();
                let rule = rule_arc.clone();
                let cancel_token = cancel_token.clone();

                let shared_transferred_bytes = shared_transferred_bytes.clone();
                let shared_total_bytes = shared_total_bytes.clone();
                let shared_transferred_files = shared_transferred_files.clone();
                let shared_skipped_files = shared_skipped_files.clone();
                let shared_failed_files = shared_failed_files.clone();
                let shared_errors = shared_errors.clone();
                let shared_last_folder = shared_last_folder.clone();
                let shared_current_file = shared_current_file.clone();
                let last_emit = last_emit.clone();

                let target_synced_files_delta = target_synced_files_delta.clone();
                let target_synced_bytes_delta = target_synced_bytes_delta.clone();
                let target_last_folder = target_last_folder.clone();
                let base_meta = base_meta.clone();

                async move {
                    if cancel_token.is_cancelled() {
                        return;
                    }

                    let (
                        ref t_task_id,
                        ref t_card_id,
                        ref t_card_name,
                        ref t_target_id,
                        ref t_target_name,
                        t_index,
                        t_count,
                        t_total_files,
                    ) = base_meta;

                    let mut dest_rel = file.dest_rel_path.clone();

                    // 1. Local incremental ledger deduplication (instant, zero network round-trip!)
                    let already_in_ledger = state.is_backed_up(t_target_id, &file.fingerprint).await;
                    if already_in_ledger && rule.conflict_policy == ConflictPolicy::SkipDuplicate {
                        shared_skipped_files.fetch_add(1, Ordering::Relaxed);
                        shared_total_bytes.fetch_sub(file.size_bytes, Ordering::Relaxed);
                        emit_file_event(
                            &app,
                            FileTransferEvent {
                                task_id: t_task_id.clone(),
                                target_id: t_target_id.clone(),
                                target_name: t_target_name.clone(),
                                file_name: file.file_name.clone(),
                                dest_rel_path: dest_rel.clone(),
                                kind: file.kind,
                                size_bytes: file.size_bytes,
                                status: "skipped".to_string(),
                                error: None,
                                timestamp: Local::now().to_rfc3339(),
                            },
                        );
                        emit_live_snapshot(
                            &app,
                            &state,
                            &base_meta,
                            transfer_start,
                            &shared_transferred_bytes,
                            &shared_total_bytes,
                            &shared_transferred_files,
                            &shared_skipped_files,
                            &shared_failed_files,
                            &shared_last_folder,
                            Some(file.file_name.clone()),
                            Some(dest_rel),
                            format!("跳过已备份：{}", file.file_name),
                            &last_emit,
                            false,
                        )
                        .await;
                        return;
                    }

                    // 2. Remote conflict policy check (reuses persistent connection!)
                    match rule.conflict_policy {
                        ConflictPolicy::SkipDuplicate => {
                            if backend
                                .file_exists(&dest_rel, file.size_bytes)
                                .await
                                .unwrap_or(false)
                            {
                                state
                                    .record_synced_file(
                                        t_target_id,
                                        LedgerEntry {
                                            fingerprint: file.fingerprint.clone(),
                                            size_bytes: file.size_bytes,
                                            dest_rel_path: dest_rel.clone(),
                                            synced_at: Local::now().to_rfc3339(),
                                        },
                                    )
                                    .await;
                                shared_skipped_files.fetch_add(1, Ordering::Relaxed);
                                shared_total_bytes.fetch_sub(file.size_bytes, Ordering::Relaxed);
                                if let Some((folder, _)) = dest_rel.rsplit_once('/') {
                                    *target_last_folder.lock().await = Some(folder.to_string());
                                    *shared_last_folder.lock().await = Some(folder.to_string());
                                }
                                emit_file_event(
                                    &app,
                                    FileTransferEvent {
                                        task_id: t_task_id.clone(),
                                        target_id: t_target_id.clone(),
                                        target_name: t_target_name.clone(),
                                        file_name: file.file_name.clone(),
                                        dest_rel_path: dest_rel.clone(),
                                        kind: file.kind,
                                        size_bytes: file.size_bytes,
                                        status: "skipped".to_string(),
                                        error: None,
                                        timestamp: Local::now().to_rfc3339(),
                                    },
                                );
                                emit_live_snapshot(
                                    &app,
                                    &state,
                                    &base_meta,
                                    transfer_start,
                                    &shared_transferred_bytes,
                                    &shared_total_bytes,
                                    &shared_transferred_files,
                                    &shared_skipped_files,
                                    &shared_failed_files,
                                    &shared_last_folder,
                                    Some(file.file_name.clone()),
                                    Some(dest_rel),
                                    format!("远端已存在，跳过：{}", file.file_name),
                                    &last_emit,
                                    false,
                                )
                                .await;
                                return;
                            }
                        }
                        ConflictPolicy::Rename => {
                            let mut suffix = 1usize;
                            while backend.file_exists(&dest_rel, 0).await.unwrap_or(false)
                                && suffix < 1000
                            {
                                dest_rel = suffixed_rel_path(&file.dest_rel_path, suffix);
                                suffix += 1;
                            }
                        }
                        ConflictPolicy::Overwrite => {}
                    }

                    {
                        let mut cur = shared_current_file.lock().await;
                        *cur = (Some(file.file_name.clone()), Some(dest_rel.clone()));
                    }

                    // 3. Pipelined concurrent upload with throttled byte progress callback
                    let app_cb = app.clone();
                    let cb_transferred = shared_transferred_bytes.clone();
                    let cb_total = shared_total_bytes.clone();
                    let cb_tf = shared_transferred_files.clone();
                    let cb_sk = shared_skipped_files.clone();
                    let cb_fl = shared_failed_files.clone();
                    let cb_last_emit = last_emit.clone();
                    let cb_file_name = file.file_name.clone();
                    let cb_dest = dest_rel.clone();
                    let cb_task_id = t_task_id.clone();
                    let cb_card_id = t_card_id.clone();
                    let cb_card_name = t_card_name.clone();
                    let cb_target_id = t_target_id.clone();
                    let cb_target_name = t_target_name.clone();
                    let cb_file_size = file.size_bytes;
                    let file_progress_bytes = Arc::new(AtomicU64::new(0));
                    let fp_cb = file_progress_bytes.clone();

                    let cb = Arc::new(move |delta: u64| {
                        let cur_file = fp_cb.fetch_add(delta, Ordering::Relaxed) + delta;
                        let cur_total = cb_transferred.fetch_add(delta, Ordering::Relaxed) + delta;
                        if let Ok(mut last) = cb_last_emit.try_lock() {
                            if last.elapsed() >= Duration::from_millis(120) {
                                *last = Instant::now();
                                let elapsed = transfer_start.elapsed().as_secs_f64().max(0.05);
                                let speed = cur_total as f64 / elapsed;
                                let tot = cb_total.load(Ordering::Relaxed);
                                let remaining = tot.saturating_sub(cur_total);
                                let eta = if speed > 100.0 {
                                    Some((remaining as f64 / speed) as u64)
                                } else {
                                    None
                                };
                                let tf = cb_tf.load(Ordering::Relaxed);
                                let sk = cb_sk.load(Ordering::Relaxed);
                                let fl = cb_fl.load(Ordering::Relaxed);
                                let snap = SyncProgress {
                                    task_id: cb_task_id.clone(),
                                    card_id: cb_card_id.clone(),
                                    card_name: cb_card_name.clone(),
                                    stage: SyncStage::Transferring,
                                    current_target_id: Some(cb_target_id.clone()),
                                    current_target_name: Some(cb_target_name.clone()),
                                    target_index: t_index,
                                    target_count: t_count,
                                    total_files: t_total_files,
                                    completed_files: tf + sk + fl,
                                    skipped_files: sk,
                                    failed_files: fl,
                                    total_bytes: tot,
                                    transferred_bytes: cur_total,
                                    current_file_name: Some(cb_file_name.clone()),
                                    current_dest_path: Some(cb_dest.clone()),
                                    current_file_bytes: cur_file,
                                    current_file_total_bytes: cb_file_size,
                                    speed_bytes_per_sec: speed,
                                    eta_secs: eta,
                                    last_created_folder: cb_dest
                                        .rsplit_once('/')
                                        .map(|(d, _)| d.to_string()),
                                    message: format!("正在并发高速转存 {} → {}", cb_file_name, cb_dest),
                                };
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
                            shared_transferred_files.fetch_add(1, Ordering::Relaxed);
                            target_synced_files_delta.fetch_add(1, Ordering::Relaxed);
                            target_synced_bytes_delta
                                .fetch_add(outcome.bytes_written, Ordering::Relaxed);

                            if let Some((folder, _)) = dest_rel.rsplit_once('/') {
                                *target_last_folder.lock().await = Some(folder.to_string());
                                *shared_last_folder.lock().await = Some(folder.to_string());
                            }

                            state
                                .record_synced_file(
                                    t_target_id,
                                    LedgerEntry {
                                        fingerprint: file.fingerprint.clone(),
                                        size_bytes: file.size_bytes,
                                        dest_rel_path: dest_rel.clone(),
                                        synced_at: Local::now().to_rfc3339(),
                                    },
                                )
                                .await;

                            emit_file_event(
                                &app,
                                FileTransferEvent {
                                    task_id: t_task_id.clone(),
                                    target_id: t_target_id.clone(),
                                    target_name: t_target_name.clone(),
                                    file_name: file.file_name.clone(),
                                    dest_rel_path: dest_rel.clone(),
                                    kind: file.kind,
                                    size_bytes: outcome.bytes_written,
                                    status: "transferred".to_string(),
                                    error: None,
                                    timestamp: Local::now().to_rfc3339(),
                                },
                            );

                            emit_live_snapshot(
                                &app,
                                &state,
                                &base_meta,
                                transfer_start,
                                &shared_transferred_bytes,
                                &shared_total_bytes,
                                &shared_transferred_files,
                                &shared_skipped_files,
                                &shared_failed_files,
                                &shared_last_folder,
                                Some(file.file_name.clone()),
                                Some(dest_rel.clone()),
                                format!("已完成 {} → {}", file.file_name, dest_rel),
                                &last_emit,
                                true,
                            )
                            .await;
                        }
                        Err(err) => {
                            if cancel_token.is_cancelled() {
                                return;
                            }
                            let err_msg = format!("[{}] {}: {}", t_target_name, file.file_name, err);
                            shared_errors.lock().await.push(err_msg.clone());
                            shared_failed_files.fetch_add(1, Ordering::Relaxed);

                            emit_file_event(
                                &app,
                                FileTransferEvent {
                                    task_id: t_task_id.clone(),
                                    target_id: t_target_id.clone(),
                                    target_name: t_target_name.clone(),
                                    file_name: file.file_name.clone(),
                                    dest_rel_path: dest_rel.clone(),
                                    kind: file.kind,
                                    size_bytes: file.size_bytes,
                                    status: "failed".to_string(),
                                    error: Some(err.to_string()),
                                    timestamp: Local::now().to_rfc3339(),
                                },
                            );

                            emit_live_snapshot(
                                &app,
                                &state,
                                &base_meta,
                                transfer_start,
                                &shared_transferred_bytes,
                                &shared_total_bytes,
                                &shared_transferred_files,
                                &shared_skipped_files,
                                &shared_failed_files,
                                &shared_last_folder,
                                Some(file.file_name.clone()),
                                Some(dest_rel),
                                err_msg,
                                &last_emit,
                                true,
                            )
                            .await;
                        }
                    }
                }
            })
            .await;

        let delta_files = target_synced_files_delta.load(Ordering::Relaxed);
        let delta_bytes = target_synced_bytes_delta.load(Ordering::Relaxed);
        let t_folder = target_last_folder.lock().await.clone();

        if delta_files > 0 || t_folder.is_some() {
            let mut cfg = state.config.write().await;
            if let Some(t) = cfg.targets.iter_mut().find(|x| x.id == target_id) {
                t.total_synced_files += delta_files;
                t.total_synced_bytes += delta_bytes;
                t.last_sync_at = Some(Local::now().to_rfc3339());
                if let Some(folder) = t_folder {
                    t.last_dest_subpath = Some(folder);
                }
            }
        }
    }

    let _ = state.save_ledger().await;
    let _ = state.save_config().await;

    let transferred_files_count = shared_transferred_files.load(Ordering::Relaxed);
    let skipped_files_count = shared_skipped_files.load(Ordering::Relaxed);
    let failed_files_count = shared_failed_files.load(Ordering::Relaxed);
    let transferred_bytes_total = shared_transferred_bytes.load(Ordering::Relaxed);
    let errors = shared_errors.lock().await.clone();
    let last_dest_subpath = shared_last_folder.lock().await.clone();

    let final_stage = if cancel_token.is_cancelled() {
        SyncStage::Cancelled
    } else if failed_files_count > 0 && transferred_files_count == 0 && skipped_files_count == 0 {
        SyncStage::Failed
    } else {
        SyncStage::Completed
    };

    let transfer_duration_secs = transfer_start.elapsed().as_secs_f64().max(0.05);
    let avg_speed = transferred_bytes_total as f64 / transfer_duration_secs;

    progress.stage = final_stage;
    progress.completed_files = transferred_files_count + skipped_files_count + failed_files_count;
    progress.skipped_files = skipped_files_count;
    progress.failed_files = failed_files_count;
    progress.total_bytes = shared_total_bytes.load(Ordering::Relaxed);
    progress.transferred_bytes = transferred_bytes_total;
    progress.eta_secs = Some(0);
    progress.speed_bytes_per_sec = avg_speed;
    progress.last_created_folder = last_dest_subpath.clone();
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
        SyncStage::Cancelled => format!("同步已取消（已完成 {} 个文件）", transferred_files_count),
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
        total_files: total_files_all,
        transferred_files: transferred_files_count,
        skipped_files: skipped_files_count,
        failed_files: failed_files_count,
        transferred_bytes: transferred_bytes_total,
        avg_speed_bytes_per_sec: avg_speed,
        transfer_duration_secs,
        primary_target_id: targets.first().map(|t| t.id.clone()),
        last_dest_subpath,
        errors: errors.into_iter().take(20).collect(),
    };

    let _ = state.push_history(record.clone()).await;
    let _ = app.emit(EVT_SYNC_FINISHED, &record);

    Ok(record)
}

#[allow(clippy::too_many_arguments)]
async fn emit_live_snapshot(
    app: &AppHandle,
    state: &AppState,
    base_meta: &(String, String, String, String, String, usize, usize, usize),
    transfer_start: Instant,
    transferred_bytes: &AtomicU64,
    total_bytes: &AtomicU64,
    transferred_files: &AtomicUsize,
    skipped_files: &AtomicUsize,
    failed_files: &AtomicUsize,
    last_folder: &Mutex<Option<String>>,
    current_file: Option<String>,
    current_dest: Option<String>,
    message: String,
    last_emit: &std::sync::Mutex<Instant>,
    force: bool,
) {
    if !force {
        if let Ok(mut last) = last_emit.try_lock() {
            if last.elapsed() < Duration::from_millis(120) {
                return;
            }
            *last = Instant::now();
        } else {
            return;
        }
    }

    let cur_bytes = transferred_bytes.load(Ordering::Relaxed);
    let tot_bytes = total_bytes.load(Ordering::Relaxed);
    let elapsed = transfer_start.elapsed().as_secs_f64().max(0.05);
    let speed = cur_bytes as f64 / elapsed;
    let remaining = tot_bytes.saturating_sub(cur_bytes);
    let eta = if speed > 100.0 {
        Some((remaining as f64 / speed) as u64)
    } else {
        None
    };

    let tf = transferred_files.load(Ordering::Relaxed);
    let sk = skipped_files.load(Ordering::Relaxed);
    let fl = failed_files.load(Ordering::Relaxed);

    let snap = SyncProgress {
        task_id: base_meta.0.clone(),
        card_id: base_meta.1.clone(),
        card_name: base_meta.2.clone(),
        stage: SyncStage::Transferring,
        current_target_id: Some(base_meta.3.clone()),
        current_target_name: Some(base_meta.4.clone()),
        target_index: base_meta.5,
        target_count: base_meta.6,
        total_files: base_meta.7,
        completed_files: tf + sk + fl,
        skipped_files: sk,
        failed_files: fl,
        total_bytes: tot_bytes,
        transferred_bytes: cur_bytes,
        current_file_name: current_file,
        current_dest_path: current_dest,
        current_file_bytes: 0,
        current_file_total_bytes: 0,
        speed_bytes_per_sec: speed,
        eta_secs: eta,
        last_created_folder: last_folder.lock().await.clone(),
        message,
    };

    emit_progress(app, state, &snap).await;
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn prioritizes_online_portable_drive_and_falls_back_to_last_used_nas_when_unplugged() {
        let mounted_ssd = tempdir().unwrap();

        let nas = StorageTarget {
            id: "tgt_nas".to_string(),
            name: "飞牛 NAS".to_string(),
            enabled: true,
            config: TargetConfig::Smb {
                vendor: "fnos".to_string(),
                host: "192.168.31.126".to_string(),
                port: 445,
                share: "Photos".to_string(),
                sub_path: "SD".to_string(),
                username: "u".to_string(),
                password: "p".to_string(),
                local_mount_hint: None,
            },
            last_dest_subpath: None,
            last_sync_at: None,
            total_synced_files: 0,
            total_synced_bytes: 0,
        };

        let online_ssd = StorageTarget {
            id: "tgt_ssd_online".to_string(),
            name: "Samsung T7".to_string(),
            enabled: true,
            config: TargetConfig::Local {
                base_path: mounted_ssd.path().to_string_lossy().to_string(),
                is_removable_drive: true,
                volume_mount_root: Some(mounted_ssd.path().to_string_lossy().to_string()),
                volume_name: Some("SamsungT7".to_string()),
            },
            last_dest_subpath: None,
            last_sync_at: None,
            total_synced_files: 0,
            total_synced_bytes: 0,
        };

        // 1. Portable SSD is plugged in -> must take priority over NAS even though NAS is in last_used_ids!
        let picked = resolve_priority_targets(
            &[nas.clone(), online_ssd],
            &["tgt_nas".to_string()],
        );
        assert_eq!(picked.len(), 1);
        assert_eq!(picked[0].id, "tgt_ssd_online");

        // 2. Portable SSD is unplugged (path doesn't exist) -> must fall back to last_used NAS!
        let offline_ssd = StorageTarget {
            id: "tgt_ssd_offline".to_string(),
            name: "Unplugged SSD".to_string(),
            enabled: true,
            config: TargetConfig::Local {
                base_path: "/Volumes/__NONEXISTENT_SSD_TEST__/Photos".to_string(),
                is_removable_drive: true,
                volume_mount_root: Some("/Volumes/__NONEXISTENT_SSD_TEST__".to_string()),
                volume_name: Some("__NONEXISTENT_SSD_TEST__".to_string()),
            },
            last_dest_subpath: None,
            last_sync_at: None,
            total_synced_files: 0,
            total_synced_bytes: 0,
        };

        let fallback = resolve_priority_targets(
            &[nas, offline_ssd],
            &["tgt_nas".to_string()],
        );
        assert_eq!(fallback.len(), 1);
        assert_eq!(fallback[0].id, "tgt_nas");
    }
}
