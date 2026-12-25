use crate::models::{ConnectionTestResult, RemoteBrowseResult, RemoteDirEntry};
use crate::organizer::normalize_rel_path;
use crate::storage::{parent_of_rel_path, ProgressCallback, StorageBackend, UploadOutcome};
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Instant;
use tokio::fs;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

const COPY_CHUNK_SIZE: usize = 1024 * 1024; // 1 MiB chunks for faster sequential I/O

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
        if self.mount_root.as_os_str().is_empty() {
            bail!("请先选择挂载根目录或本地目录");
        }
        if !self.mount_root.exists() {
            bail!(
                "挂载根目录不存在：{}（请确认第三方网盘挂载工具如 CloudDrive2 / Rclone / Alist 已启动并挂载）",
                self.mount_root.display()
            );
        }
        if !self.mount_root.is_dir() {
            bail!("路径不是有效文件夹：{}", self.mount_root.display());
        }

        if !self.is_cloud_mount || !self.verify_mount_health {
            return Ok(format!("目录可访问：{}", self.effective_root.display()));
        }

        let requires_mount_boundary = !matches!(self.provider.as_str(), "sync_folder");

        #[cfg(unix)]
        if requires_mount_boundary {
            use std::os::unix::fs::MetadataExt;
            let root_meta = std::fs::metadata(&self.mount_root)?;
            let host_root_dev = std::fs::metadata("/").map(|m| m.dev()).ok();

            // If this path lives on a different device than `/` (e.g. FUSE / SMB / CloudDrive2 / external disk),
            // it is definitely a real mounted filesystem!
            if let Some(sys_dev) = host_root_dev {
                if root_meta.dev() != sys_dev {
                    return Ok(format!(
                        "已验证独立挂载卷 (dev={})：{}",
                        root_meta.dev(),
                        self.mount_root.display()
                    ));
                }
            }

            // Same device as `/`: only block if it's an empty stub right inside `/Volumes` or `/mnt`,
            // which is the classic macOS/Linux disconnected mount stub pattern.
            let path_str = self.mount_root.to_string_lossy();
            let looks_like_mount_stub_parent =
                path_str.starts_with("/Volumes/") || path_str.starts_with("/mnt/");
            let has_entries = std::fs::read_dir(&self.mount_root)
                .map(|mut rd| rd.next().is_some())
                .unwrap_or(false);

            if looks_like_mount_stub_parent && !has_entries {
                bail!(
                    "检测到 {} 与系统盘在同一设备且为空目录，可能网盘挂载已断开（已拦截防误写入系统盘）。请先启动 CloudDrive2/Rclone 挂载，或关闭「挂载点防误写保护」。",
                    self.mount_root.display()
                );
            }
        }

        #[cfg(windows)]
        if requires_mount_boundary {
            std::fs::read_dir(&self.mount_root).with_context(|| {
                format!(
                    "无法读取挂载目录 {}，请确认 CloudDrive2 / RaiDrive / Rclone 挂载正常",
                    self.mount_root.display()
                )
            })?;
        }

        Ok(format!(
            "挂载目录状态正常 ({})：{}",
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

    fn resolve_browse_abs(&self, browse_path: &str) -> PathBuf {
        let cleaned = normalize_rel_path(browse_path);
        if cleaned.is_empty() {
            self.mount_root.clone()
        } else {
            self.mount_root.join(cleaned)
        }
    }
}

#[async_trait]
impl StorageBackend for LocalBackend {
    fn recommended_concurrency(&self) -> usize {
        if self.is_cloud_mount {
            1
        } else {
            2
        }
    }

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
                        "网盘挂载目录连接成功，读写权限正常".to_string()
                    } else {
                        "本地/外置目录连接成功，读写权限正常".to_string()
                    },
                    details: Some(health_msg),
                })
            }
            Err(err) => {
                let err_str = err.to_string();
                let friendly = if err_str.to_lowercase().contains("read-only")
                    || err.raw_os_error() == Some(30)
                {
                    "目录为只读文件系统（无法写入）。如果是 Windows NTFS 格式移动硬盘插在 macOS 上，系统默认只读；请备份数据后用「磁盘工具」转为 exFAT，或安装 NTFS 写入驱动（如 Paragon / Tuxera / Mounty）。".to_string()
                } else {
                    format!("目录无写入权限：{}", err)
                };
                Ok(ConnectionTestResult {
                    ok: false,
                    latency_ms: started.elapsed().as_millis() as u64,
                    message: friendly,
                    details: Some(self.effective_root.display().to_string()),
                })
            }
        }
    }

    async fn browse_directories(&self, browse_path: &str) -> Result<RemoteBrowseResult> {
        let started = Instant::now();
        self.check_mount_health()?;
        let clean = normalize_rel_path(browse_path);
        let abs = self.resolve_browse_abs(&clean);
        if !abs.exists() {
            bail!("目录不存在：{}", abs.display());
        }

        let mut entries = Vec::new();
        let mut rd = fs::read_dir(&abs)
            .await
            .with_context(|| format!("读取目录失败：{}", abs.display()))?;
        while let Some(entry) = rd.next_entry().await? {
            let file_type = match entry.file_type().await {
                Ok(ft) => ft,
                Err(_) => continue,
            };
            if !file_type.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name == "$RECYCLE.BIN" || name == "System Volume Information"
            {
                continue;
            }
            let child_path = if clean.is_empty() {
                name.clone()
            } else {
                format!("{clean}/{name}")
            };
            entries.push(RemoteDirEntry {
                name,
                path: child_path,
                is_share: false,
                comment: None,
            });
        }
        entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

        Ok(RemoteBrowseResult {
            current_path: clean.clone(),
            parent_path: parent_of_rel_path(&clean),
            entries,
            latency_ms: started.elapsed().as_millis() as u64,
            hint: Some(abs.display().to_string()),
        })
    }

    async fn create_browse_dir(&self, browse_path: &str) -> Result<()> {
        self.check_mount_health()?;
        let abs = self.resolve_browse_abs(browse_path);
        fs::create_dir_all(&abs)
            .await
            .with_context(|| format!("创建文件夹失败：{}", abs.display()))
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

        let ft = filetime::FileTime::from_unix_time(mtime_secs, 0);
        let _ = filetime::set_file_mtime(&dest_abs, ft);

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
    async fn local_backend_copies_browses_and_verifies_sha256() {
        let src_dir = tempdir().unwrap();
        let dst_dir = tempdir().unwrap();
        let src_file = src_dir.path().join("DSC0001.ARW");
        std::fs::write(&src_file, vec![42u8; 1024 * 600]).unwrap();

        let backend = LocalBackend::new_local(dst_dir.path().to_string_lossy().to_string());
        let test_res = backend.test_connection().await.unwrap();
        assert!(test_res.ok);

        backend.create_browse_dir("CameraBackup").await.unwrap();
        let browse = backend.browse_directories("").await.unwrap();
        assert!(browse.entries.iter().any(|e| e.name == "CameraBackup"));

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
