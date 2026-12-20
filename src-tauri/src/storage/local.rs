use crate::models::ConnectionTestResult;
use crate::organizer::normalize_rel_path;
use crate::storage::{ProgressCallback, StorageBackend, UploadOutcome};
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Instant;
use tokio::fs;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

const COPY_CHUNK_SIZE: usize = 512 * 1024; // 512 KiB chunks for smooth live progress

/// Handles both Local/External Drive targets and Third-Party Mounted Cloud Drives
/// (CloudDrive2, Alist mount, Rclone mount, RaiDrive, iCloud/OneDrive sync folders).
pub struct LocalBackend {
    pub is_cloud_mount: bool,
    pub provider: String,
    pub mount_root: PathBuf,
    pub effective_root: PathBuf,
    pub verify_mount_health: bool,
    pub direct_write: bool,
}

impl LocalBackend {
    pub fn new_local(base_path: String) -> Self {
        let root = PathBuf::from(base_path.trim());
        Self {
            is_cloud_mount: false,
            provider: "local".to_string(),
            mount_root: root.clone(),
            effective_root: root,
            verify_mount_health: false,
            direct_write: false,
        }
    }

    pub fn new_cloud_mount(
        provider: String,
        mount_root: String,
        sub_path: String,
        verify_mount_health: bool,
        direct_write: bool,
    ) -> Self {
        let mount = PathBuf::from(mount_root.trim());
        let cleaned_sub = normalize_rel_path(&sub_path);
        let effective = if cleaned_sub.is_empty() {
            mount.clone()
        } else {
            mount.join(cleaned_sub)
        };
        Self {
            is_cloud_mount: true,
            provider,
            mount_root: mount,
            effective_root: effective,
            verify_mount_health,
            direct_write,
        }
    }

    /// Guard against writing to an unmounted cloud-drive stub directory (e.g., an empty `/Volumes/CloudDrive` folder
    /// left behind after CloudDrive2 / Rclone / Alist disconnected).
    fn check_mount_health(&self) -> Result<String> {
        if !self.mount_root.exists() {
            bail!(
                "挂载根目录不存在：{}（请确认第三方网盘挂载工具如 CloudDrive2 / Rclone / Alist 已启动并挂载）",
                self.mount_root.display()
            );
        }
        if !self.mount_root.is_dir() {
            bail!("挂载路径不是目录：{}", self.mount_root.display());
        }

        if !self.is_cloud_mount || !self.verify_mount_health {
            return Ok(format!("目录可访问：{}", self.effective_root.display()));
        }

        // Sync folders (iCloud / OneDrive / Baidu sync folder) share the host filesystem device,
        // so only require device-boundary check for actual virtual mount providers.
        let requires_mount_boundary = !matches!(self.provider.as_str(), "sync_folder");

        #[cfg(unix)]
        if requires_mount_boundary {
            use std::os::unix::fs::MetadataExt;
            let root_meta = std::fs::metadata(&self.mount_root)?;
            if let Some(parent) = self.mount_root.parent() {
                if let Ok(parent_meta) = std::fs::metadata(parent) {
                    if root_meta.dev() != parent_meta.dev() {
                        return Ok(format!(
                            "已验证独立挂载点 (dev={})：{}",
                            root_meta.dev(),
                            self.mount_root.display()
                        ));
                    }
                    // If dev matches parent (e.g. FUSE subpath inside a mount), check non-empty mount root
                    // so we still catch an empty unmounted stub directory.
                    let has_entries = std::fs::read_dir(&self.mount_root)
                        .map(|mut rd| rd.next().is_some())
                        .unwrap_or(false);
                    if !has_entries {
                        bail!(
                            "检测到挂载点 {} 与宿主磁盘处于同一设备且为空目录，可能尚未挂载（已拦截以防误写入本地磁盘）。如为本地同步盘，请切换类型为「网盘本地同步目录」或关闭挂载健康检测。",
                            self.mount_root.display()
                        );
                    }
                }
            }
        }

        #[cfg(windows)]
        if requires_mount_boundary {
            // Confirm directory listing succeeds on the mounted drive letter / UNC mount.
            std::fs::read_dir(&self.mount_root).with_context(|| {
                format!(
                    "无法读取挂载目录 {}，请确认 CloudDrive2 / RaiDrive / Rclone 挂载正常",
                    self.mount_root.display()
                )
            })?;
        }

        Ok(format!(
            "网盘挂载点状态正常 ({})：{}",
            self.provider,
            self.effective_root.display()
        ))
    }

    fn resolve_abs_path(&self, rel_path: &str) -> PathBuf {
        let cleaned = normalize_rel_path(rel_path);
        if cleaned.is_empty() {
            self.effective_root.clone()
        } else {
            self.effective_root.join(cleaned)
        }
    }
}

#[async_trait]
impl StorageBackend for LocalBackend {
    async fn test_connection(&self) -> Result<ConnectionTestResult> {
        let started = Instant::now();
        let health_msg = match self.check_mount_health() {
            Ok(msg) => msg,
            Err(err) => {
                return Ok(ConnectionTestResult {
                    ok: false,
                    latency_ms: started.elapsed().as_millis() as u64,
                    message: err.to_string(),
                    details: None,
                });
            }
        };

        // Ensure effective root exists & is writable via a tiny probe file.
        if let Err(err) = fs::create_dir_all(&self.effective_root).await {
            return Ok(ConnectionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                message: format!("无法创建目标目录：{}", err),
                details: Some(self.effective_root.display().to_string()),
            });
        }

        let probe = self
            .effective_root
            .join(format!(".cardvault_probe_{}", uuid::Uuid::new_v4()));
        match fs::write(&probe, b"ok").await {
            Ok(_) => {
                let _ = fs::remove_file(&probe).await;
                Ok(ConnectionTestResult {
                    ok: true,
                    latency_ms: started.elapsed().as_millis() as u64,
                    message: if self.is_cloud_mount {
                        "网盘挂载连接测试通过，读写正常".to_string()
                    } else {
                        "本地/外置目录读写正常".to_string()
                    },
                    details: Some(health_msg),
                })
            }
            Err(err) => Ok(ConnectionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                message: format!("目录不可写：{}", err),
                details: Some(self.effective_root.display().to_string()),
            }),
        }
    }

    async fn ensure_dir(&self, rel_dir: &str) -> Result<()> {
        self.check_mount_health()?;
        let abs = self.resolve_abs_path(rel_dir);
        fs::create_dir_all(&abs)
            .await
            .with_context(|| format!("创建目录失败: {}", abs.display()))
    }

    async fn file_exists(&self, rel_path: &str, expected_size: u64) -> Result<bool> {
        let abs = self.resolve_abs_path(rel_path);
        match fs::metadata(&abs).await {
            Ok(meta) if meta.is_file() => {
                if expected_size == 0 {
                    Ok(true)
                } else {
                    Ok(meta.len() == expected_size)
                }
            }
            _ => Ok(false),
        }
    }

    async fn upload_file(
        &self,
        local_path: &Path,
        rel_dest_path: &str,
        mtime_secs: i64,
        verify_checksum: bool,
        progress_cb: ProgressCallback,
        cancel_token: CancellationToken,
    ) -> Result<UploadOutcome> {
        self.check_mount_health()?;

        let dest_abs = self.resolve_abs_path(rel_dest_path);
        if let Some(parent) = dest_abs.parent() {
            fs::create_dir_all(parent)
                .await
                .with_context(|| format!("创建目标子目录失败: {}", parent.display()))?;
        }

        let write_path = if self.direct_write {
            dest_abs.clone()
        } else {
            let tmp_name = format!(
                ".{}.cardvault.part",
                dest_abs
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("file")
            );
            dest_abs.with_file_name(tmp_name)
        };

        let mut src_file = fs::File::open(local_path)
            .await
            .with_context(|| format!("打开源文件失败: {}", local_path.display()))?;
        let mut dst_file = fs::File::create(&write_path)
            .await
            .with_context(|| format!("创建目标文件失败: {}", write_path.display()))?;

        let mut buf = vec![0u8; COPY_CHUNK_SIZE];
        let mut total_written: u64 = 0;
        let mut src_hasher = verify_checksum.then(Sha256::new);

        loop {
            if cancel_token.is_cancelled() {
                drop(dst_file);
                let _ = fs::remove_file(&write_path).await;
                bail!("用户已取消同步");
            }
            let n = src_file.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            dst_file.write_all(&buf[..n]).await?;
            if let Some(h) = src_hasher.as_mut() {
                h.update(&buf[..n]);
            }
            total_written += n as u64;
            progress_cb(n as u64);
        }

        dst_file.flush().await?;
        drop(dst_file);

        if !self.direct_write {
            fs::rename(&write_path, &dest_abs).await.with_context(|| {
                format!(
                    "重命名临时文件失败: {} -> {}",
                    write_path.display(),
                    dest_abs.display()
                )
            })?;
        }

        // Preserve capture/file modification timestamp best-effort.
        let ft = filetime::FileTime::from_unix_time(mtime_secs, 0);
        let _ = filetime::set_file_mtime(&dest_abs, ft);

        // Optional SHA-256 post-copy integrity verification.
        let mut verified = false;
        if let Some(expected_hasher) = src_hasher {
            let expected = hex::encode(expected_hasher.finalize());
            let actual = hash_file_sha256(&dest_abs).await?;
            if expected != actual {
                let _ = fs::remove_file(&dest_abs).await;
                return Err(anyhow!(
                    "SHA-256 校验不一致（源: {}，目标: {}）",
                    &expected[..12],
                    &actual[..12]
                ));
            }
            verified = true;
        }

        Ok(UploadOutcome {
            bytes_written: total_written,
            verified,
        })
    }
}

async fn hash_file_sha256(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path).await?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; COPY_CHUNK_SIZE];
    loop {
        let n = file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use tempfile::tempdir;

    #[tokio::test]
    async fn local_backend_copies_and_verifies_sha256() {
        let src_dir = tempdir().unwrap();
        let dst_dir = tempdir().unwrap();
        let src_file = src_dir.path().join("DSC0001.ARW");
        std::fs::write(&src_file, vec![42u8; 1024 * 600]).unwrap();

        let backend = LocalBackend::new_local(dst_dir.path().to_string_lossy().to_string());
        let test_res = backend.test_connection().await.unwrap();
        assert!(test_res.ok);

        let progressed = Arc::new(AtomicU64::new(0));
        let p_clone = progressed.clone();
        let outcome = backend
            .upload_file(
                &src_file,
                "2026/2026-12-20/RAW/DSC0001.ARW",
                1700000000,
                true,
                Arc::new(move |n| {
                    p_clone.fetch_add(n, Ordering::Relaxed);
                }),
                CancellationToken::new(),
            )
            .await
            .unwrap();

        assert_eq!(outcome.bytes_written, 1024 * 600);
        assert!(outcome.verified);
        assert_eq!(progressed.load(Ordering::Relaxed), 1024 * 600);
        assert!(backend
            .file_exists("2026/2026-12-20/RAW/DSC0001.ARW", 1024 * 600)
            .await
            .unwrap());
    }
}
