pub mod commands;
pub mod detector;
pub mod engine;
pub mod metadata;
pub mod models;
pub mod opener;
pub mod organizer;
pub mod scanner;
pub mod state;
pub mod storage;

use crate::detector::{
    compute_target_statuses, detect_cards, detect_unassigned_external_drives,
};
use crate::engine::{
    EVT_CARDS_CHANGED, EVT_CARD_INSERTED, EVT_EXTERNAL_DRIVES_CHANGED,
    EVT_EXTERNAL_DRIVE_CONNECTED, EVT_PORTABLE_TARGET_CONNECTED, EVT_TARGET_STATUSES_CHANGED,
};
use crate::models::{CardVolume, ExternalDriveInfo};
use crate::state::AppState;
use serde::Serialize;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CardInsertedPayload {
    card: CardVolume,
    auto_start: bool,
    delay_secs: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PortableTargetConnectedPayload {
    target_id: String,
    target_name: String,
    mount_root: Option<String>,
}

fn spawn_card_monitor(app: AppHandle, state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        // Seed initial cards, online portable targets, and unassigned external drives so cold boot doesn't fire false insert events.
        let (initial_cards, initial_statuses, initial_external_drives) = {
            let cfg = state.config.read().await;
            let detect_all = cfg.detect_all_removable;
            let custom = cfg.custom_sources.clone();
            let targets = cfg.targets.clone();
            let targets_for_status = targets.clone();
            let targets_for_ext = targets.clone();
            let cards =
                tokio::task::spawn_blocking(move || detect_cards(detect_all, &custom, &targets))
                    .await
                    .unwrap_or_default();
            let statuses =
                tokio::task::spawn_blocking(move || compute_target_statuses(&targets_for_status))
                    .await
                    .unwrap_or_default();
            let cards_for_ext = cards.clone();
            let ext_drives = tokio::task::spawn_blocking(move || {
                detect_unassigned_external_drives(&cards_for_ext, &targets_for_ext)
            })
            .await
            .unwrap_or_default();
            (cards, statuses, ext_drives)
        };

        let mut known_ids: HashSet<String> = initial_cards.iter().map(|c| c.id.clone()).collect();
        let mut known_portable_ids: HashSet<String> = initial_statuses
            .iter()
            .filter(|s| s.is_removable_drive)
            .map(|s| s.target_id.clone())
            .collect();
        let mut known_online_portables: HashSet<String> = initial_statuses
            .iter()
            .filter(|s| s.is_removable_drive && s.online)
            .map(|s| s.target_id.clone())
            .collect();
        let mut known_external_keys: HashSet<(String, bool)> = initial_external_drives
            .iter()
            .map(|d| (d.mount_path.clone(), d.is_read_only))
            .collect();
        let mut known_external_paths: HashSet<String> = initial_external_drives
            .iter()
            .map(|d| d.mount_path.clone())
            .collect();

        {
            let mut guard = state.detected_cards.write().await;
            *guard = initial_cards;
        }
        {
            let mut triggered = state.auto_triggered_cards.lock().await;
            for id in &known_ids {
                triggered.insert(id.clone());
            }
        }

        loop {
            tokio::time::sleep(Duration::from_millis(2000)).await;

            let (detect_all, custom, targets, auto_sync, delay_secs) = {
                let cfg = state.config.read().await;
                (
                    cfg.detect_all_removable,
                    cfg.custom_sources.clone(),
                    cfg.targets.clone(),
                    cfg.auto_sync_on_insert,
                    cfg.auto_sync_delay_secs,
                )
            };

            let targets_for_cards = targets.clone();
            let targets_for_statuses = targets.clone();
            let current_cards = match tokio::task::spawn_blocking(move || {
                detect_cards(detect_all, &custom, &targets_for_cards)
            })
            .await
            {
                Ok(c) => c,
                Err(_) => continue,
            };

            let current_statuses = match tokio::task::spawn_blocking(move || {
                compute_target_statuses(&targets_for_statuses)
            })
            .await
            {
                Ok(s) => s,
                Err(_) => continue,
            };

            let cards_for_ext = current_cards.clone();
            let targets_for_ext = targets.clone();
            let current_external_drives: Vec<ExternalDriveInfo> =
                match tokio::task::spawn_blocking(move || {
                    detect_unassigned_external_drives(&cards_for_ext, &targets_for_ext)
                })
                .await
                {
                    Ok(d) => d,
                    Err(_) => continue,
                };

            // 0. Track unassigned physical external drives (never triggers SD card countdown!).
            let current_external_keys: HashSet<(String, bool)> = current_external_drives
                .iter()
                .map(|d| (d.mount_path.clone(), d.is_read_only))
                .collect();
            let current_external_paths: HashSet<String> = current_external_drives
                .iter()
                .map(|d| d.mount_path.clone())
                .collect();

            if current_external_keys != known_external_keys {
                let newly_attached: Vec<ExternalDriveInfo> = current_external_drives
                    .iter()
                    .filter(|d| !known_external_paths.contains(&d.mount_path))
                    .cloned()
                    .collect();

                known_external_keys = current_external_keys;
                known_external_paths = current_external_paths;
                let _ = app.emit(EVT_EXTERNAL_DRIVES_CHANGED, &current_external_drives);

                for drive in newly_attached {
                    let _ = app.emit(EVT_EXTERNAL_DRIVE_CONNECTED, &drive);
                }
            }

            // 1. Track portable storage targets coming online/offline (never pops up SD sync dialog!).
            let current_portable_ids: HashSet<String> = current_statuses
                .iter()
                .filter(|s| s.is_removable_drive)
                .map(|s| s.target_id.clone())
                .collect();
            let current_online_portables: HashSet<String> = current_statuses
                .iter()
                .filter(|s| s.is_removable_drive && s.online)
                .map(|s| s.target_id.clone())
                .collect();

            if current_online_portables != known_online_portables
                || current_portable_ids != known_portable_ids
            {
                // Only toast when a previously-remembered portable target transitions offline -> online
                // (avoids duplicate toast right after the user creates a target while the drive is plugged in).
                let newly_connected: Vec<String> = current_online_portables
                    .difference(&known_online_portables)
                    .filter(|tid| known_portable_ids.contains(*tid))
                    .cloned()
                    .collect();

                known_portable_ids = current_portable_ids;
                known_online_portables = current_online_portables;
                let _ = app.emit(EVT_TARGET_STATUSES_CHANGED, &current_statuses);

                for tid in newly_connected {
                    if let Some(t) = targets.iter().find(|x| x.id == tid) {
                        let mount_root = current_statuses
                            .iter()
                            .find(|s| s.target_id == tid)
                            .and_then(|s| s.mount_root.clone());
                        let _ = app.emit(
                            EVT_PORTABLE_TARGET_CONNECTED,
                            PortableTargetConnectedPayload {
                                target_id: t.id.clone(),
                                target_name: t.name.clone(),
                                mount_root,
                            },
                        );
                    }
                }
            }

            // 2. Track newly inserted SD cards (already excludes registered portable target drives!).
            let current_ids: HashSet<String> =
                current_cards.iter().map(|c| c.id.clone()).collect();

            if current_ids != known_ids {
                {
                    let mut triggered = state.auto_triggered_cards.lock().await;
                    triggered.retain(|id| current_ids.contains(id));
                }

                let min_conf = if detect_all { 20 } else { 50 };
                let newly_inserted: Vec<_> = current_cards
                    .iter()
                    .filter(|c| {
                        !known_ids.contains(&c.id)
                            && c.is_removable
                            && !c.is_manual
                            && c.confidence >= min_conf
                    })
                    .cloned()
                    .collect();

                known_ids = current_ids;
                {
                    let mut guard = state.detected_cards.write().await;
                    *guard = current_cards.clone();
                }
                let _ = app.emit(EVT_CARDS_CHANGED, &current_cards);

                if !state.is_sync_running().await {
                    if let Some(card) = newly_inserted.into_iter().next() {
                        let should_prompt = {
                            let mut triggered = state.auto_triggered_cards.lock().await;
                            triggered.insert(card.id.clone())
                        };
                        if should_prompt {
                            #[cfg(not(target_os = "android"))]
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.unminimize();
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                            let _ = app.emit(
                                EVT_CARD_INSERTED,
                                CardInsertedPayload {
                                    card,
                                    auto_start: auto_sync,
                                    delay_secs: if delay_secs == 0 { 10 } else { delay_secs },
                                },
                            );
                        }
                    }
                }
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_android_fs::init());

    builder
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("cardvault"));
            let state = AppState::load(data_dir).expect("failed to initialize CardVault state");
            app.manage(state.clone());
            spawn_card_monitor(app.handle().clone(), state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_platform_info,
            commands::get_config,
            commands::save_config,
            commands::list_cards,
            commands::list_target_statuses,
            commands::list_external_drives,
            commands::add_custom_source,
            commands::remove_custom_source,
            commands::eject_card,
            commands::eject_target_drive,
            commands::eject_external_drive,
            commands::create_demo_workspace,
            commands::scan_card,
            commands::upsert_target,
            commands::delete_target,
            commands::toggle_target,
            commands::test_target_connection,
            commands::browse_target_directories,
            commands::create_target_directory,
            commands::list_mounted_volumes,
            commands::clear_target_ledger,
            commands::preview_organizer,
            commands::start_sync,
            commands::cancel_sync,
            commands::get_active_progress,
            commands::get_history,
            commands::clear_history,
            commands::open_target_folder,
            commands::open_local_network_settings,
            commands::open_disk_utility,
            commands::open_local_path,
            commands::pick_android_saf_directory,
        ])
        .run(tauri::generate_context!())
        .expect("error while running CardVault application");
}
