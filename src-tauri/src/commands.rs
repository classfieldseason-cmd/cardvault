use crate::detector::{
    compute_target_statuses, current_platform_name, detect_cards,
    detect_unassigned_external_drives, infer_volume_mount_root, query_macos_mounts,
};
use crate::engine::{
    run_sync_job, EVT_CARDS_CHANGED, EVT_EXTERNAL_DRIVES_CHANGED, EVT_TARGET_STATUSES_CHANGED,
};
use crate::models::{
    AppConfig, CardScanResult, CardVolume, ConnectionTestResult, CustomSourceEntry,
    ExternalDriveInfo, MountedVolumeInfo, OpenTargetResult, OrganizerPreviewItem, OrganizerRule,
    PlatformInfo, RemoteBrowseResult, StorageTarget, SyncHistoryRecord, SyncProgress,
    TargetConfig, TargetRuntimeStatus,
};
use crate::opener::open_target_destination;
use crate::organizer::preview_organizer_rule;
use crate::scanner::{scan_card_files, summarize_scan};
use crate::state::AppState;
use crate::storage::build_backend;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

type CmdResult<T> = Result<T, String>;

fn err_str<E: std::fmt::Display>(err: E) -> String {
    err.to_string()
}

#[tauri::command]
pub async fn get_platform_info(state: State<'_, Arc<AppState>>) -> CmdResult<PlatformInfo> {
    Ok(PlatformInfo {
        os: current_platform_name().to_string(),
        arch: std::env::consts::ARCH.to_string(),
        is_mobile: cfg!(any(target_os = "android", target_os = "ios")),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        data_dir: state.data_dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn get_config(state: State<'_, Arc<AppState>>) -> CmdResult<AppConfig> {
    Ok(state.config.read().await.clone())
}

#[tauri::command]
pub async fn save_config(
    state: State<'_, Arc<AppState>>,
    config: AppConfig,
) -> CmdResult<AppConfig> {
    {
        let mut guard = state.config.write().await;
        *guard = config.clone();
    }
    state.save_config().await.map_err(err_str)?;
    Ok(config)
}

#[tauri::command]
pub async fn list_cards(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<CardVolume>> {
    let (detect_all, custom_sources, targets) = {
        let cfg = state.config.read().await;
        (
            cfg.detect_all_removable,
            cfg.custom_sources.clone(),
            cfg.targets.clone(),
        )
    };
    let cards =
        tokio::task::spawn_blocking(move || detect_cards(detect_all, &custom_sources, &targets))
            .await
            .map_err(err_str)?;
    {
        let mut guard = state.detected_cards.write().await;
        *guard = cards.clone();
    }
    Ok(cards)
}

#[tauri::command]
pub async fn list_target_statuses(
    state: State<'_, Arc<AppState>>,
) -> CmdResult<Vec<TargetRuntimeStatus>> {
    let targets = state.config.read().await.targets.clone();
    tokio::task::spawn_blocking(move || compute_target_statuses(&targets))
        .await
        .map_err(err_str)
}

#[tauri::command]
pub async fn list_external_drives(
    state: State<'_, Arc<AppState>>,
) -> CmdResult<Vec<ExternalDriveInfo>> {
    let (detect_all, custom_sources, targets) = {
        let cfg = state.config.read().await;
        (
            cfg.detect_all_removable,
            cfg.custom_sources.clone(),
            cfg.targets.clone(),
        )
    };
    tokio::task::spawn_blocking(move || {
        let cards = detect_cards(detect_all, &custom_sources, &targets);
        detect_unassigned_external_drives(&cards, &targets)
    })
    .await
    .map_err(err_str)
}

/// Safely eject an unassigned external hard drive / SSD.
#[tauri::command]
pub async fn eject_external_drive(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    mount_path: String,
    drive_name: String,
) -> CmdResult<Vec<ExternalDriveInfo>> {
    if state.is_sync_running().await {
        return Err("当前有同步任务正在运行，请等待完成或先停止任务后再推出硬盘".to_string());
    }
    let mp = mount_path.clone();
    let name = drive_name.clone();
    tokio::task::spawn_blocking(move || eject_volume_native(&mp, &name))
        .await
        .map_err(err_str)??;

    let updated = list_external_drives(state).await?;
    let _ = app.emit(EVT_EXTERNAL_DRIVES_CHANGED, &updated);
    Ok(updated)
}

/// Safely eject a mounted portable storage target drive.
#[tauri::command]
pub async fn eject_target_drive(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    target_id: String,
) -> CmdResult<Vec<TargetRuntimeStatus>> {
    if state.is_sync_running().await {
        return Err("当前有同步任务正在运行，请等待完成或先停止任务后再推出硬盘".to_string());
    }

    let target = {
        let cfg = state.config.read().await;
        cfg.targets.iter().find(|t| t.id == target_id).cloned()
    }
    .ok_or_else(|| "找不到指定的存储目标".to_string())?;

    let (mount_root, display_name) = match &target.config {
        TargetConfig::Local {
            base_path,
            volume_mount_root,
            ..
        } => {
            let root = volume_mount_root
                .clone()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    infer_volume_mount_root(std::path::Path::new(base_path.trim()))
                        .map(|p| p.to_string_lossy().to_string())
                })
                .ok_or_else(|| "该目录不是可推出的外置移动硬盘".to_string())?;
            (root, target.name.clone())
        }
        _ => return Err("仅本地外置移动硬盘支持安全推出".to_string()),
    };

    tokio::task::spawn_blocking(move || eject_volume_native(&mount_root, &display_name))
        .await
        .map_err(err_str)??;

    let statuses = list_target_statuses(state).await?;
    let _ = app.emit(EVT_TARGET_STATUSES_CHANGED, &statuses);
    Ok(statuses)
}

#[tauri::command]
pub async fn add_custom_source(
    state: State<'_, Arc<AppState>>,
    name: Option<String>,
    path: String,
) -> CmdResult<Vec<CardVolume>> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("路径不能为空".to_string());
    }
    let p = PathBuf::from(&trimmed);
    if !p.exists() && !trimmed.starts_with("content://") {
        return Err(format!("目录不存在：{}", trimmed));
    }
    let display_name = name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            p.file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "自定义存储卡".to_string())
        });

    let entry = CustomSourceEntry {
        id: format!("src_{}", &uuid::Uuid::new_v4().to_string()[..8]),
        name: display_name,
        path: trimmed.clone(),
    };

    {
        let mut cfg = state.config.write().await;
        if !cfg.custom_sources.iter().any(|s| s.path == trimmed) {
            cfg.custom_sources.push(entry);
        }
    }
    state.save_config().await.map_err(err_str)?;
    list_cards(state).await
}

#[tauri::command]
pub async fn remove_custom_source(
    state: State<'_, Arc<AppState>>,
    source_id: String,
) -> CmdResult<Vec<CardVolume>> {
    {
        let mut cfg = state.config.write().await;
        cfg.custom_sources.retain(|s| s.id != source_id);
    }
    state.save_config().await.map_err(err_str)?;
    list_cards(state).await
}

/// Safely eject a removable SD card / external volume (macOS diskutil, Windows Shell Eject, Linux gio/umount).
#[tauri::command]
pub async fn eject_card(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    card_id: String,
) -> CmdResult<Vec<CardVolume>> {
    if state.is_sync_running().await {
        return Err("当前有同步任务正在运行，请等待完成或先停止任务后再安全推出".to_string());
    }

    let card = {
        let cards = state.detected_cards.read().await;
        cards.iter().find(|c| c.id == card_id).cloned()
    }
    .ok_or_else(|| "未找到该存储卡，可能已经被推出或拔出".to_string())?;

    if card.is_manual || !card.is_removable {
        return Err("该项是手动添加的本地目录，不是可移动存储卡（可点击移除按钮从列表移除）".to_string());
    }

    let mount_path = card.mount_path.clone();
    let card_name = card.name.clone();

    tokio::task::spawn_blocking(move || eject_volume_native(&mount_path, &card_name))
        .await
        .map_err(err_str)??;

    {
        let mut triggered = state.auto_triggered_cards.lock().await;
        triggered.remove(&card_id);
    }

    let updated = list_cards(state).await?;
    let _ = app.emit(EVT_CARDS_CHANGED, &updated);
    Ok(updated)
}

fn eject_volume_native(mount_path: &str, card_name: &str) -> CmdResult<()> {
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("diskutil")
            .args(["eject", mount_path])
            .output()
            .map_err(|e| format!("调用 macOS diskutil 失败：{e}"))?;

        if output.status.success() {
            return Ok(());
        }

        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };

        if detail.to_lowercase().contains("busy") || detail.contains("in use") {
            return Err(format!(
                "推出「{card_name}」失败：存储卡正在被访达或其他程序占用，请关闭相关窗口后重试（{detail}）"
            ));
        }
        return Err(format!("推出「{card_name}」失败：{detail}"));
    }

    #[cfg(target_os = "windows")]
    {
        let drive = mount_path.trim_end_matches('\\');
        let script = format!(
            "$shell = New-Object -ComObject Shell.Application; $item = $shell.Namespace(17).ParseName('{}'); if ($null -eq $item) {{ exit 1 }}; $item.InvokeVerb('Eject')",
            drive.replace('\'', "''")
        );
        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .map_err(|e| format!("调用 Windows 安全弹出失败：{e}"))?;
        if output.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("推出「{card_name}」失败：{stderr}"));
    }

    #[cfg(target_os = "android")]
    {
        let _ = (mount_path, card_name);
        return Err("安卓系统需在通知栏或「系统设置 → 存储」中点击卸载/推出 SD 卡或 USB OTG 设备".to_string());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "android")))]
    {
        let output = std::process::Command::new("gio")
            .args(["mount", "-u", mount_path])
            .output()
            .or_else(|_| std::process::Command::new("umount").arg(mount_path).output())
            .map_err(|e| format!("调用卸载命令失败：{e}"))?;
        if output.status.success() {
            Ok(())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(format!("推出「{card_name}」失败：{stderr}"))
        }
    }
}

/// Create a realistic simulated Sony/Fujifilm SD card + local backup vault inside the app data dir
/// so users can immediately test auto-detection, EXIF/date organization, incremental skip, and one-click open.
#[tauri::command]
pub async fn create_demo_workspace(
    state: State<'_, Arc<AppState>>,
) -> CmdResult<(CardVolume, StorageTarget)> {
    let demo_card_dir = state.data_dir.join("demo_sd_card_sony");
    let demo_vault_dir = state.data_dir.join("demo_nas_vault");

    let dcim = demo_card_dir.join("DCIM/100MSDCF");
    let clip = demo_card_dir.join("PRIVATE/M4ROOT/CLIP");
    fs::create_dir_all(&dcim).map_err(err_str)?;
    fs::create_dir_all(&clip).map_err(err_str)?;
    fs::create_dir_all(&demo_vault_dir).map_err(err_str)?;

    // Create sample RAW, JPG, MP4, and paired Sony XML/XMP sidecars with deterministic bytes.
    let samples = vec![
        (dcim.join("DSC08412.ARW"), 420_000usize),
        (dcim.join("DSC08412.JPG"), 185_000usize),
        (dcim.join("DSC08412.XMP"), 2_048usize),
        (dcim.join("DSC08413.ARW"), 430_000usize),
        (dcim.join("DSC08413.JPG"), 192_000usize),
        (clip.join("C0019.MP4"), 1_250_000usize),
        (clip.join("C0019M01.XML"), 1_640usize),
    ];

    for (idx, (path, size)) in samples.into_iter().enumerate() {
        if !path.exists() {
            let mut data = vec![((idx * 37 + 13) % 251) as u8; size];
            if size > 16 {
                data[0..8].copy_from_slice(b"CARDVLT!");
            }
            fs::write(&path, &data).map_err(err_str)?;
        }
    }

    let card_path_str = demo_card_dir.to_string_lossy().to_string();
    let vault_path_str = demo_vault_dir.to_string_lossy().to_string();

    let created_target: StorageTarget = {
        let mut cfg = state.config.write().await;
        if !cfg.custom_sources.iter().any(|s| s.path == card_path_str) {
            cfg.custom_sources.push(CustomSourceEntry {
                id: "demo_sony_card".to_string(),
                name: "SONY_A7M4_DEMO (模拟 SD 卡)".to_string(),
                path: card_path_str.clone(),
            });
        }
        if let Some(existing) = cfg.targets.iter().find(|t| t.id == "demo_local_vault") {
            existing.clone()
        } else {
            let target = StorageTarget {
                id: "demo_local_vault".to_string(),
                name: "本地演练备份库 (Demo Vault)".to_string(),
                enabled: true,
                config: TargetConfig::Local {
                    base_path: vault_path_str,
                    is_removable_drive: false,
                    volume_mount_root: None,
                    volume_name: None,
                },
                last_dest_subpath: None,
                last_sync_at: None,
                total_synced_files: 0,
                total_synced_bytes: 0,
            };
            cfg.targets.push(target.clone());
            target
        }
    };
    state.save_config().await.map_err(err_str)?;

    let cards = list_cards(state).await?;
    let card = cards
        .into_iter()
        .find(|c| c.mount_path == card_path_str)
        .ok_or_else(|| "创建模拟 SD 卡失败".to_string())?;

    Ok((card, created_target))
}

#[tauri::command]
pub async fn scan_card(
    state: State<'_, Arc<AppState>>,
    card_id: String,
) -> CmdResult<CardScanResult> {
    let card = {
        let cards = state.detected_cards.read().await;
        cards.iter().find(|c| c.id == card_id).cloned()
    };

    let card = match card {
        Some(c) => c,
        None => {
            let refreshed = list_cards(state.clone()).await?;
            refreshed
                .into_iter()
                .find(|c| c.id == card_id)
                .ok_or_else(|| format!("未找到存储卡: {}", card_id))?
        }
    };

    let (rule, enabled_ids) = {
        let cfg = state.config.read().await;
        let ids: Vec<String> = cfg
            .targets
            .iter()
            .filter(|t| t.enabled)
            .map(|t| t.id.clone())
            .collect();
        (cfg.organizer.clone(), ids)
    };

    let files = scan_card_files(&card, &rule, &state, &enabled_ids)
        .await
        .map_err(err_str)?;
    Ok(summarize_scan(card, &files))
}

#[tauri::command]
pub async fn upsert_target(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    mut target: StorageTarget,
) -> CmdResult<StorageTarget> {
    if target.id.trim().is_empty() {
        target.id = format!("tgt_{}", &uuid::Uuid::new_v4().to_string()[..8]);
    }
    if target.name.trim().is_empty() {
        return Err("存储目标名称不能为空".to_string());
    }

    // Automatically enrich volume mount metadata for Local targets on external/removable drives.
    if let TargetConfig::Local {
        ref base_path,
        ref mut is_removable_drive,
        ref mut volume_mount_root,
        ref mut volume_name,
    } = target.config
    {
        let inferred_root = infer_volume_mount_root(std::path::Path::new(base_path.trim()));
        if volume_mount_root
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            if let Some(ref root) = inferred_root {
                *volume_mount_root = Some(root.to_string_lossy().to_string());
            }
        }
        if volume_name
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            if let Some(ref root) = volume_mount_root {
                let p = PathBuf::from(root);
                if let Some(lbl) = p.file_name().map(|n| n.to_string_lossy().to_string()) {
                    if !lbl.is_empty() {
                        *volume_name = Some(lbl);
                    }
                }
            }
        }
        // Keep user choice for is_removable_drive; if mount root doesn't exist and user unchecked it, clear mount root.
        let _ = is_removable_drive;
    }

    {
        let mut cfg = state.config.write().await;
        if let Some(pos) = cfg.targets.iter().position(|t| t.id == target.id) {
            let prev = &cfg.targets[pos];
            if target.last_dest_subpath.is_none() {
                target.last_dest_subpath = prev.last_dest_subpath.clone();
            }
            if target.last_sync_at.is_none() {
                target.last_sync_at = prev.last_sync_at.clone();
            }
            target.total_synced_files = prev.total_synced_files;
            target.total_synced_bytes = prev.total_synced_bytes;
            cfg.targets[pos] = target.clone();
        } else {
            cfg.targets.push(target.clone());
        }
    }
    state.save_config().await.map_err(err_str)?;

    // Immediately re-scan cards, target statuses, and unassigned external drives!
    let updated_cards = list_cards(state.clone()).await?;
    let updated_statuses = list_target_statuses(state.clone()).await?;
    let updated_drives = list_external_drives(state).await?;
    let _ = app.emit(EVT_CARDS_CHANGED, &updated_cards);
    let _ = app.emit(EVT_TARGET_STATUSES_CHANGED, &updated_statuses);
    let _ = app.emit(EVT_EXTERNAL_DRIVES_CHANGED, &updated_drives);

    Ok(target)
}

#[tauri::command]
pub async fn delete_target(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    target_id: String,
) -> CmdResult<()> {
    {
        let mut cfg = state.config.write().await;
        cfg.targets.retain(|t| t.id != target_id);
        cfg.last_used_target_ids.retain(|id| id != &target_id);
    }
    state.save_config().await.map_err(err_str)?;
    state.clear_target_ledger(&target_id).await.map_err(err_str)?;

    // Immediately re-scan cards & target statuses so a cancelled portable drive becomes detectable as a source card again!
    let updated_cards = list_cards(state.clone()).await?;
    {
        // Mark restored cards as already-seen for this plug-in session so cancelling a target
        // doesn't immediately ambush the user with an auto-countdown popup on the Targets tab.
        // Once unplugged and re-inserted later, it will pop up normally as an SD card.
        let mut triggered = state.auto_triggered_cards.lock().await;
        for c in &updated_cards {
            triggered.insert(c.id.clone());
        }
    }
    let updated_statuses = list_target_statuses(state.clone()).await?;
    let updated_drives = list_external_drives(state).await?;
    let _ = app.emit(EVT_CARDS_CHANGED, &updated_cards);
    let _ = app.emit(EVT_TARGET_STATUSES_CHANGED, &updated_statuses);
    let _ = app.emit(EVT_EXTERNAL_DRIVES_CHANGED, &updated_drives);

    Ok(())
}

#[tauri::command]
pub async fn toggle_target(
    state: State<'_, Arc<AppState>>,
    target_id: String,
    enabled: bool,
) -> CmdResult<StorageTarget> {
    let updated = {
        let mut cfg = state.config.write().await;
        let t = cfg
            .targets
            .iter_mut()
            .find(|t| t.id == target_id)
            .ok_or_else(|| "找不到指定的存储目标".to_string())?;
        t.enabled = enabled;
        t.clone()
    };
    state.save_config().await.map_err(err_str)?;
    Ok(updated)
}

#[tauri::command]
pub async fn test_target_connection(target: StorageTarget) -> CmdResult<ConnectionTestResult> {
    let backend = build_backend(&target).map_err(err_str)?;
    backend.test_connection().await.map_err(err_str)
}

#[tauri::command]
pub async fn browse_target_directories(
    target: StorageTarget,
    path: String,
) -> CmdResult<RemoteBrowseResult> {
    let backend = build_backend(&target).map_err(err_str)?;
    backend.browse_directories(&path).await.map_err(err_str)
}

#[tauri::command]
pub async fn create_target_directory(
    target: StorageTarget,
    path: String,
) -> CmdResult<()> {
    let backend = build_backend(&target).map_err(err_str)?;
    backend.create_browse_dir(&path).await.map_err(err_str)
}

/// Discover mounted non-system volumes (external SSDs, CloudDrive2 / Alist / Rclone mounts, Finder SMB shares)
/// so beginners can pick a mounted cloud drive or NAS share with a single click.
#[tauri::command]
pub async fn list_mounted_volumes() -> CmdResult<Vec<MountedVolumeInfo>> {
    tokio::task::spawn_blocking(collect_mounted_volumes)
        .await
        .map_err(err_str)
}

fn collect_mounted_volumes() -> Vec<MountedVolumeInfo> {
    let mut volumes: Vec<MountedVolumeInfo> = Vec::new();
    #[cfg(not(target_os = "android"))]
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    #[cfg(not(target_os = "android"))]
    let mac_mounts = query_macos_mounts();

    #[cfg(not(target_os = "android"))]
    {
        use sysinfo::Disks;
        let disks = Disks::new_with_refreshed_list();
        for disk in disks.list() {
            let mp = disk.mount_point();
            let mp_str = mp.to_string_lossy().to_string();
            #[cfg(target_os = "macos")]
            let is_sys = mp_str == "/"
                || mp_str.starts_with("/System")
                || mp_str.starts_with("/private")
                || mp_str.starts_with("/dev")
                || mp_str.contains("com.apple.")
                || mp_str.ends_with("/Macintosh HD")
                || mp_str.ends_with("/Recovery")
                || mp_str.ends_with("/Preboot")
                || mp_str.ends_with("/VM");
            #[cfg(target_os = "windows")]
            let is_sys = mp_str.to_uppercase() == "C:\\" || mp_str.to_uppercase() == "C:";
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            let is_sys = mp_str == "/"
                || mp_str.starts_with("/boot")
                || mp_str.starts_with("/proc")
                || mp_str.starts_with("/sys");

            if is_sys {
                continue;
            }
            if let Some(m) = mac_mounts.get(&mp_str) {
                if m.is_nobrowse {
                    continue;
                }
            }
            if !seen.insert(mp_str.clone()) {
                continue;
            }
            let mac_meta = mac_mounts.get(&mp_str);
            let mut fs_name = disk.file_system().to_string_lossy().to_string();
            if let Some(m) = mac_meta {
                if fs_name.is_empty() || m.fs_type.eq_ignore_ascii_case("ntfs") {
                    fs_name = m.fs_type.to_uppercase();
                }
            }
            let is_read_only = disk.is_read_only() || mac_meta.map(|m| m.is_read_only).unwrap_or(false);
            let raw_name = disk.name().to_string_lossy().trim().to_string();
            let name = if raw_name.is_empty() {
                mp.file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| mp_str.clone())
            } else {
                raw_name
            };
            let fs_lower = fs_name.to_lowercase();
            let name_lower = name.to_lowercase();
            let likely_cloud_or_nas = fs_lower.contains("smb")
                || fs_lower.contains("nfs")
                || fs_lower.contains("fuse")
                || fs_lower.contains("webdav")
                || fs_lower.contains("macfuse")
                || name_lower.contains("cloud")
                || name_lower.contains("alist")
                || name_lower.contains("rclone")
                || name_lower.contains("nas");

            volumes.push(MountedVolumeInfo {
                name,
                path: mp_str,
                file_system: fs_name,
                total_bytes: disk.total_space(),
                available_bytes: disk.available_space(),
                likely_cloud_or_nas,
                is_read_only,
            });
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(entries) = fs::read_dir("/Volumes") {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                if let Ok(target) = fs::read_link(&path) {
                    if target == std::path::Path::new("/") {
                        continue;
                    }
                }
                let mp_str = path.to_string_lossy().to_string();
                if mp_str.ends_with("/Recovery") || mp_str.ends_with("/Macintosh HD") {
                    continue;
                }
                let mac_meta = mac_mounts.get(&mp_str);
                if let Some(m) = mac_meta {
                    if m.is_nobrowse {
                        continue;
                    }
                }
                if !seen.insert(mp_str.clone()) {
                    continue;
                }
                let name = path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| mp_str.clone());
                let nl = name.to_lowercase();
                volumes.push(MountedVolumeInfo {
                    likely_cloud_or_nas: nl.contains("cloud")
                        || nl.contains("alist")
                        || nl.contains("rclone")
                        || nl.contains("nas"),
                    name,
                    path: mp_str,
                    file_system: mac_meta
                        .map(|m| m.fs_type.to_uppercase())
                        .unwrap_or_else(|| "Mounted".to_string()),
                    total_bytes: 0,
                    available_bytes: 0,
                    is_read_only: mac_meta.map(|m| m.is_read_only).unwrap_or(false),
                });
            }
        }
        // Also surface common macOS CloudStorage sync folders (iCloud / OneDrive / Google Drive)
        if let Ok(home) = std::env::var("HOME") {
            let cloud_storage = PathBuf::from(home).join("Library/CloudStorage");
            if let Ok(entries) = fs::read_dir(&cloud_storage) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if !path.is_dir() {
                        continue;
                    }
                    let mp_str = path.to_string_lossy().to_string();
                    if !seen.insert(mp_str.clone()) {
                        continue;
                    }
                    let name = path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| "CloudStorage".to_string());
                    volumes.push(MountedVolumeInfo {
                        name,
                        path: mp_str,
                        file_system: "CloudSync".to_string(),
                        total_bytes: 0,
                        available_bytes: 0,
                        likely_cloud_or_nas: true,
                        is_read_only: false,
                    });
                }
            }
        }
    }

    volumes.sort_by(|a, b| {
        b.likely_cloud_or_nas
            .cmp(&a.likely_cloud_or_nas)
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    volumes
}

#[tauri::command]
pub async fn clear_target_ledger(
    state: State<'_, Arc<AppState>>,
    target_id: String,
) -> CmdResult<()> {
    state.clear_target_ledger(&target_id).await.map_err(err_str)
}

#[tauri::command]
pub async fn preview_organizer(
    rule: OrganizerRule,
    card_name: Option<String>,
) -> CmdResult<Vec<OrganizerPreviewItem>> {
    let card = card_name.unwrap_or_else(|| "SONY_A7M4".to_string());
    Ok(preview_organizer_rule(&rule, &card))
}

#[tauri::command]
pub async fn start_sync(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    card_id: String,
    target_ids: Option<Vec<String>>,
) -> CmdResult<String> {
    if state.is_sync_running().await {
        return Err("已有转存任务正在运行中".to_string());
    }

    let card = {
        let cards = state.detected_cards.read().await;
        cards.iter().find(|c| c.id == card_id).cloned()
    }
    .ok_or_else(|| format!("找不到存储卡: {}", card_id))?;

    let state_arc = Arc::clone(&state);
    let ids = target_ids.unwrap_or_default();

    tokio::spawn(async move {
        if let Err(err) = run_sync_job(app, state_arc, card, ids).await {
            log::error!("Sync job error: {err}");
        }
    });

    Ok("started".to_string())
}

#[tauri::command]
pub async fn cancel_sync(state: State<'_, Arc<AppState>>) -> CmdResult<bool> {
    let guard = state.active_cancel.lock().await;
    if let Some(token) = guard.as_ref() {
        token.cancel();
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn get_active_progress(
    state: State<'_, Arc<AppState>>,
) -> CmdResult<Option<SyncProgress>> {
    Ok(state.active_progress.read().await.clone())
}

#[tauri::command]
pub async fn get_history(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<SyncHistoryRecord>> {
    Ok(state.history.read().await.clone())
}

#[tauri::command]
pub async fn clear_history(state: State<'_, Arc<AppState>>) -> CmdResult<()> {
    {
        let mut h = state.history.write().await;
        h.clear();
    }
    state.save_history().await.map_err(err_str)
}

#[tauri::command]
pub async fn open_target_folder(
    state: State<'_, Arc<AppState>>,
    target_id: String,
    subpath: Option<String>,
) -> CmdResult<OpenTargetResult> {
    let target = {
        let cfg = state.config.read().await;
        cfg.targets.iter().find(|t| t.id == target_id).cloned()
    }
    .ok_or_else(|| "找不到指定的存储目标".to_string())?;

    open_target_destination(&target, subpath.as_deref()).map_err(err_str)
}

#[tauri::command]
pub async fn open_local_network_settings() -> CmdResult<bool> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.Privacy-Settings.extension?Privacy_LocalNetwork")
            .status()
            .map_err(err_str)?;
        return Ok(status.success());
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(false)
    }
}

#[tauri::command]
pub async fn open_disk_utility() -> CmdResult<bool> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .arg("-a")
            .arg("Disk Utility")
            .status()
            .map_err(err_str)?;
        return Ok(status.success());
    }
    #[cfg(target_os = "windows")]
    {
        let status = std::process::Command::new("cmd")
            .args(["/C", "start", "diskmgmt.msc"])
            .status()
            .map_err(err_str)?;
        return Ok(status.success());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(false)
    }
}

#[tauri::command]
pub async fn open_local_path(path: String) -> CmdResult<bool> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .arg(trimmed)
            .status()
            .map_err(err_str)?;
        return Ok(status.success());
    }
    #[cfg(target_os = "windows")]
    {
        let status = std::process::Command::new("explorer")
            .arg(trimmed)
            .status()
            .map_err(err_str)?;
        return Ok(status.success());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "android")))]
    {
        let status = std::process::Command::new("xdg-open")
            .arg(trimmed)
            .status()
            .map_err(err_str)?;
        return Ok(status.success());
    }
    #[cfg(target_os = "android")]
    {
        Ok(false)
    }
}

#[cfg(target_os = "android")]
fn resolve_android_saf_tree_to_path(uri: &str) -> Option<String> {
    // Convert standard ExternalStorageProvider tree URIs:
    // content://com.android.externalstorage.documents/tree/XXXX-XXXX%3ADCIM -> /storage/XXXX-XXXX/DCIM
    let marker = "/tree/";
    let idx = uri.find(marker)?;
    let encoded = &uri[idx + marker.len()..];
    let decoded = urlencoding::decode(encoded).ok()?;
    let (vol, rel) = decoded.split_once(':')?;
    let base = if vol == "primary" {
        "/storage/emulated/0".to_string()
    } else {
        format!("/storage/{vol}")
    };
    let candidate = if rel.is_empty() {
        base
    } else {
        format!("{base}/{rel}")
    };
    if PathBuf::from(&candidate).is_dir() {
        Some(candidate)
    } else {
        None
    }
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn pick_android_saf_directory(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> CmdResult<Vec<CardVolume>> {
    use tauri_plugin_android_fs::AndroidFsExt;
    let api = app.android_fs_async();
    let dir_uri = api
        .picker()
        .pick_dir(None, false)
        .await
        .map_err(err_str)?;
    if let Some(uri) = dir_uri {
        let _ = api.picker().persist_uri_permission(&uri).await;
        let label = api.get_name_or_last_path_segment(&uri).await;
        let display = if label.trim().is_empty() {
            "Android SD/OTG 卡".to_string()
        } else {
            format!("SD/OTG ({label})")
        };
        let resolved_path =
            resolve_android_saf_tree_to_path(&uri.uri).unwrap_or(uri.uri);
        return add_custom_source(state, Some(display), resolved_path).await;
    }
    list_cards(state).await
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn pick_android_saf_directory(
    state: State<'_, Arc<AppState>>,
) -> CmdResult<Vec<CardVolume>> {
    list_cards(state).await
}
