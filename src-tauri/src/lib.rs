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
use crate::engine::{EVT_CARDS_CHANGED, EVT_CARD_INSERTED};
use crate::models::CardVolume;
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

fn spawn_card_monitor(app: AppHandle, state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        // Seed initial cards so already-inserted cards don't unexpectedly pop up on cold boot.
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
            tokio::time::sleep(Duration::from_millis(2000)).await;

            let (detect_all, custom, auto_sync, delay_secs) = {
                let cfg = state.config.read().await;
                (
                    cfg.detect_all_removable,
                    cfg.custom_sources.clone(),
                    cfg.auto_sync_on_insert,
                    cfg.auto_sync_delay_secs,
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
                // Remove ejected cards from triggered cache so re-inserting pops up again!
                {
                    let mut triggered = state.auto_triggered_cards.lock().await;
                    triggered.retain(|id| current_ids.contains(id));
                }

                // Identify freshly inserted removable camera cards (or any removable card if detect_all is on).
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
                            // Bring main window to focus best-effort so the user sees the SD card modal!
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
            commands::add_custom_source,
            commands::remove_custom_source,
            commands::eject_card,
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
