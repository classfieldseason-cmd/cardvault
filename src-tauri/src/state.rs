use crate::models::{
    AppConfig, CardVolume, LedgerData, LedgerEntry, SyncHistoryRecord, SyncProgress, SyncStage,
};
use anyhow::{Context, Result};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{Mutex, RwLock};
use tokio_util::sync::CancellationToken;

const MAX_HISTORY_ITEMS: usize = 200;

/// Atomic write helper (writes temp file in same directory, sets 0600 on Unix, then renames).
fn atomic_write_json<T: serde::Serialize>(path: &Path, value: &T) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .with_context(|| format!("failed to create directory {}", parent.display()))?;
    }
    let tmp_path = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(value)?;
    fs::write(&tmp_path, &bytes)
        .with_context(|| format!("failed to write temp file {}", tmp_path.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }

    fs::rename(&tmp_path, path)
        .with_context(|| format!("failed to replace {}", path.display()))?;
    Ok(())
}

fn load_json_or_default<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => T::default(),
    }
}

/// Shared application state stored inside Tauri's managed state.
pub struct AppState {
    pub data_dir: PathBuf,
    pub config: RwLock<AppConfig>,
    pub ledger: RwLock<LedgerData>,
    pub history: RwLock<Vec<SyncHistoryRecord>>,
    pub detected_cards: RwLock<Vec<CardVolume>>,
    pub active_progress: RwLock<Option<SyncProgress>>,
    pub active_cancel: Mutex<Option<CancellationToken>>,
    /// Tracks card IDs already auto-triggered during the current mount session
    /// so we don't re-trigger in a loop while the card stays inserted.
    pub auto_triggered_cards: Mutex<std::collections::HashSet<String>>,
}

impl AppState {
    pub fn load(data_dir: PathBuf) -> Result<Arc<Self>> {
        fs::create_dir_all(&data_dir)
            .with_context(|| format!("failed to create data dir {}", data_dir.display()))?;

        let config_path = data_dir.join("config.json");
        let ledger_path = data_dir.join("ledger.json");
        let history_path = data_dir.join("history.json");

        let config: AppConfig = load_json_or_default(&config_path);
        let ledger: LedgerData = load_json_or_default(&ledger_path);
        let history: Vec<SyncHistoryRecord> = load_json_or_default(&history_path);

        Ok(Arc::new(Self {
            data_dir,
            config: RwLock::new(config),
            ledger: RwLock::new(ledger),
            history: RwLock::new(history),
            detected_cards: RwLock::new(Vec::new()),
            active_progress: RwLock::new(None),
            active_cancel: Mutex::new(None),
            auto_triggered_cards: Mutex::new(std::collections::HashSet::new()),
        }))
    }

    pub async fn save_config(&self) -> Result<()> {
        let cfg = self.config.read().await.clone();
        atomic_write_json(&self.data_dir.join("config.json"), &cfg)
    }

    pub async fn save_ledger(&self) -> Result<()> {
        let ledger = self.ledger.read().await.clone();
        atomic_write_json(&self.data_dir.join("ledger.json"), &ledger)
    }

    pub async fn save_history(&self) -> Result<()> {
        let history = self.history.read().await.clone();
        atomic_write_json(&self.data_dir.join("history.json"), &history)
    }

    pub async fn is_backed_up(&self, target_id: &str, fingerprint: &str) -> bool {
        let ledger = self.ledger.read().await;
        ledger
            .entries
            .get(target_id)
            .and_then(|m| m.get(fingerprint))
            .is_some()
    }

    pub async fn record_synced_file(&self, target_id: &str, entry: LedgerEntry) {
        let mut ledger = self.ledger.write().await;
        ledger
            .entries
            .entry(target_id.to_string())
            .or_default()
            .insert(entry.fingerprint.clone(), entry);
    }

    pub async fn clear_target_ledger(&self, target_id: &str) -> Result<()> {
        {
            let mut ledger = self.ledger.write().await;
            ledger.entries.remove(target_id);
        }
        self.save_ledger().await
    }

    pub async fn push_history(&self, record: SyncHistoryRecord) -> Result<()> {
        {
            let mut history = self.history.write().await;
            history.insert(0, record);
            if history.len() > MAX_HISTORY_ITEMS {
                history.truncate(MAX_HISTORY_ITEMS);
            }
        }
        self.save_history().await
    }

    pub async fn is_sync_running(&self) -> bool {
        let active = self.active_progress.read().await;
        matches!(
            active.as_ref().map(|p| p.stage),
            Some(
                SyncStage::Scanning
                    | SyncStage::Organizing
                    | SyncStage::Transferring
                    | SyncStage::Verifying
            )
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{StorageTarget, TargetConfig};
    use tempfile::tempdir;

    #[tokio::test]
    async fn persists_config_and_ledger_atomically() {
        let dir = tempdir().unwrap();
        let state = AppState::load(dir.path().to_path_buf()).unwrap();

        {
            let mut cfg = state.config.write().await;
            cfg.auto_sync_delay_secs = 8;
            cfg.targets.push(StorageTarget {
                id: "tgt_fnos".to_string(),
                name: "飞牛 NAS".to_string(),
                enabled: true,
                config: TargetConfig::Smb {
                    vendor: "fnos".to_string(),
                    host: "192.168.1.50".to_string(),
                    port: 445,
                    share: "Photos".to_string(),
                    sub_path: "Camera".to_string(),
                    username: "simon".to_string(),
                    password: "secret".to_string(),
                    local_mount_hint: None,
                },
                last_dest_subpath: None,
                last_sync_at: None,
                total_synced_files: 0,
                total_synced_bytes: 0,
            });
        }
        state.save_config().await.unwrap();

        state
            .record_synced_file(
                "tgt_fnos",
                LedgerEntry {
                    fingerprint: "abc123".to_string(),
                    size_bytes: 12345,
                    dest_rel_path: "2026/2026-12-20/RAW/DSC0001.ARW".to_string(),
                    synced_at: "2026-12-20T12:00:00Z".to_string(),
                },
            )
            .await;
        state.save_ledger().await.unwrap();

        // Reload fresh instance from disk and assert state survived.
        let reloaded = AppState::load(dir.path().to_path_buf()).unwrap();
        let cfg = reloaded.config.read().await;
        assert_eq!(cfg.auto_sync_delay_secs, 8);
        assert_eq!(cfg.targets.len(), 1);
        assert_eq!(cfg.targets[0].name, "飞牛 NAS");
        assert!(reloaded.is_backed_up("tgt_fnos", "abc123").await);
    }
}
