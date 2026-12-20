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

use crate::detector::detect_cards;
use crate::engine::{run_sync_job, EVT_AUTO_SYNC_COUNTDOWN, EVT_CARDS_CHANGED};
use crate::state::AppState;
use serde::Serialize;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AutoSyncCountdownPayload {
    card_id: String,
    card_name: String,
    camera_brand: String,
    seconds_left: u64,
}

fn spawn_card_monitor(app: AppHandle, state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        // Seed initial cards so already-inserted cards don't unexpectedly auto-fire on cold boot.
        let initial_cards = {
            let cfg = state.config.read().await;
            let detect_all = cfg.detect_all_removable;
            let custom = cfg.custom_sources.clone();
            tokio::task::spawn_blocking(move || detect_cards(detect_all, &custom))
                .await
                .unwrap_or_default()
        };

        let mut known_ids: HashSet<String> = initial_cards.iter().map(|c| c.id.clone()).collect();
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
            tokio::time::sleep(Duration::from_millis(2500)).await;

            let (detect_all, custom, auto_sync, delay_secs, has_enabled_targets) = {
                let cfg = state.config.read().await;
                (
                    cfg.detect_all_removable,
                    cfg.custom_sources.clone(),
                    cfg.auto_sync_on_insert,
                    cfg.auto_sync_delay_secs,
                    cfg.targets.iter().any(|t| t.enabled),
                )
            };

            let current_cards =
                match tokio::task::spawn_blocking(move || detect_cards(detect_all, &custom)).await {
                    Ok(c) => c,
                    Err(_) => continue,
                };

            let current_ids: HashSet<String> =
                current_cards.iter().map(|c| c.id.clone()).collect();

            if current_ids != known_ids {
                // Remove ejected cards from auto-triggered cache so re-inserting them triggers again!
                {
                    let mut triggered = state.auto_triggered_cards.lock().await;
                    triggered.retain(|id| current_ids.contains(id));
                }

                // Identify freshly inserted removable camera cards (confidence >= 50).
                let newly_inserted: Vec<_> = current_cards
                    .iter()
                    .filter(|c| {
                        !known_ids.contains(&c.id)
                            && c.is_removable
                            && !c.is_manual
                            && c.confidence >= 50
                    })
                    .cloned()
                    .collect();

                known_ids = current_ids;
                {
                    let mut guard = state.detected_cards.write().await;
                    *guard = current_cards.clone();
                }
                let _ = app.emit(EVT_CARDS_CHANGED, &current_cards);

                if auto_sync && has_enabled_targets && !state.is_sync_running().await {
                    if let Some(card) = newly_inserted.into_iter().next() {
                        let should_trigger = {
                            let mut triggered = state.auto_triggered_cards.lock().await;
                            triggered.insert(card.id.clone())
                        };
                        if should_trigger {
                            let app_clone = app.clone();
                            let state_clone = state.clone();
                            tauri::async_runtime::spawn(async move {
                                for sec in (1..=delay_secs).rev() {
                                    let _ = app_clone.emit(
                                        EVT_AUTO_SYNC_COUNTDOWN,
                                        AutoSyncCountdownPayload {
                                            card_id: card.id.clone(),
                                            card_name: card.name.clone(),
                                            camera_brand: card.camera_brand.clone(),
                                            seconds_left: sec,
                                        },
                                    );
                                    tokio::time::sleep(Duration::from_secs(1)).await;
                                    // Abort countdown if user turned off auto_sync or started a manual sync.
                                    let still_auto =
                                        state_clone.config.read().await.auto_sync_on_insert;
                                    if !still_auto || state_clone.is_sync_running().await {
                                        return;
                                    }
                                }
                                let _ = app_clone.emit(
                                    EVT_AUTO_SYNC_COUNTDOWN,
                                    AutoSyncCountdownPayload {
                                        card_id: card.id.clone(),
                                        card_name: card.name.clone(),
                                        camera_brand: card.camera_brand.clone(),
                                        seconds_left: 0,
                                    },
                                );
                                let _ =
                                    run_sync_job(app_clone, state_clone, card, Vec::new()).await;
                            });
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
            commands::add_custom_source,
            commands::remove_custom_source,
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
            commands::pick_android_saf_directory,
        ])
        .run(tauri::generate_context!())
        .expect("error while running CardVault application");
}
