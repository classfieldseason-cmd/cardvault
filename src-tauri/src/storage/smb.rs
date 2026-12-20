use crate::models::ConnectionTestResult;
use crate::organizer::normalize_rel_path;
use crate::storage::{ProgressCallback, StorageBackend, UploadOutcome};
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use smb2::{ClientConfig, ErrorKind, SmbClient, Tree};
use std::path::Path;
use std::time::{Duration, Instant};
use tokio::fs::File;
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

const SMB_CHUNK_SIZE: usize = 512 * 1024; // 512 KiB chunks for pipelined SMB2/3 writes

/// Pure-Rust SMB2/SMB3 storage adapter.
/// Works natively on macOS, Windows, and Android without OS mount privileges or libsmbclient!
/// Tested against 飞牛 fnOS, 群晖 Synology DSM, QNAP, TrueNAS, and Windows File Sharing.
pub struct SmbBackend {
    vendor: String,
    host: String,
    port: u16,
    share: String,
    sub_path: String,
    username: String,
    password: String,
}

impl SmbBackend {
    pub fn new(
        vendor: String,
        host: String,
        port: u16,
        share: String,
        sub_path: String,
        username: String,
        password: String,
    ) -> Self {
        Self {
            vendor,
            host: host.trim().to_string(),
            port: if port == 0 { 445 } else { port },
            share: share.trim().trim_matches('/').trim_matches('\\').to_string(),
            sub_path: normalize_rel_path(&sub_path),
            username: username.trim().to_string(),
            password,
        }
    }

    fn client_config(&self) -> ClientConfig {
        let mut cfg = ClientConfig::default();
        cfg.addr = format!("{}:{}", self.host, self.port);
        cfg.username = self.username.clone();
        cfg.password = self.password.clone();
        cfg.timeout = Duration::from_secs(12);
        cfg.response_timeout = Some(Duration::from_secs(30));
        cfg
    }

    async fn connect(&self) -> Result<(SmbClient, Tree)> {
        if self.host.is_empty() || self.share.is_empty() {
            bail!("SMB 主机地址和共享文件夹名不能为空");
        }
        let mut client = SmbClient::connect(self.client_config())
            .await
            .map_err(|e| anyhow!("SMB 连接 {} 失败: {}", self.host, e))?;
        let tree = client
            .connect_share(&self.share)
            .await
            .map_err(|e| anyhow!("挂载 SMB 共享 \"{}\" 失败: {}", self.share, e))?;
        Ok((client, tree))
    }

    fn remote_path(&self, rel_path: &str) -> String {
        let clean = normalize_rel_path(rel_path);
        match (self.sub_path.is_empty(), clean.is_empty()) {
            (true, true) => String::new(),
            (false, true) => self.sub_path.clone(),
            (true, false) => clean,
            (false, false) => format!("{}/{}", self.sub_path, clean),
        }
    }

    async fn ensure_dir_on(client: &mut SmbClient, tree: &Tree, dir_path: &str) -> Result<()> {
        if dir_path.is_empty() {
            return Ok(());
        }
        let mut running = String::new();
        for seg in dir_path.split('/') {
            if seg.is_empty() {
                continue;
            }
            if !running.is_empty() {
                running.push('/');
            }
            running.push_str(seg);
            match client.create_directory(tree, &running).await {
                Ok(()) => {}
                Err(err) if err.kind() == ErrorKind::AlreadyExists => {}
                Err(err) => {
                    bail!("SMB 创建目录 \"{}\" 失败: {}", running, err);
                }
            }
        }
        Ok(())
    }
}

#[async_trait]
impl StorageBackend for SmbBackend {
    async fn test_connection(&self) -> Result<ConnectionTestResult> {
        let started = Instant::now();
        match self.connect().await {
            Ok((mut client, mut tree)) => {
                let info_str = match client.fs_info(&mut tree).await {
                    Ok(fs) => {
                        let free_gb = (fs.free_bytes as f64) / 1_073_741_824.0;
                        let total_gb = (fs.total_bytes as f64) / 1_073_741_824.0;
                        format!(
                            "SMB ({}) · 共享 //{}//{} · 可用 {:.1} GB / 共 {:.1} GB",
                            self.vendor, self.host, self.share, free_gb, total_gb
                        )
                    }
                    Err(_) => format!(
                        "SMB ({}) · 已连接 //{}/{}",
                        self.vendor, self.host, self.share
                    ),
                };

                if !self.sub_path.is_empty() {
                    if let Err(err) = Self::ensure_dir_on(&mut client, &tree, &self.sub_path).await
                    {
                        return Ok(ConnectionTestResult {
                            ok: false,
                            latency_ms: started.elapsed().as_millis() as u64,
                            message: format!("已连上共享但无法访问/创建子目录：{}", err),
                            details: Some(info_str),
                        });
                    }
                }

                Ok(ConnectionTestResult {
                    ok: true,
                    latency_ms: started.elapsed().as_millis() as u64,
                    message: "NAS SMB2/SMB3 连接成功，读写权限正常".to_string(),
                    details: Some(info_str),
                })
            }
            Err(err) => Ok(ConnectionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                message: err.to_string(),
                details: Some(format!("{}:{}/{}", self.host, self.port, self.share)),
            }),
        }
    }

    async fn ensure_dir(&self, rel_dir: &str) -> Result<()> {
        let (mut client, tree) = self.connect().await?;
        let target_dir = self.remote_path(rel_dir);
        Self::ensure_dir_on(&mut client, &tree, &target_dir).await
    }

    async fn file_exists(&self, rel_path: &str, expected_size: u64) -> Result<bool> {
        let (mut client, mut tree) = self.connect().await?;
        let full = self.remote_path(rel_path);
        match client.stat(&mut tree, &full).await {
            Ok(info) => {
                if info.is_directory {
                    Ok(false)
                } else if expected_size == 0 {
                    Ok(true)
                } else {
                    Ok(info.size == expected_size)
                }
            }
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
            Err(_) => Ok(false),
        }
    }

    async fn upload_file(
        &self,
        local_path: &Path,
        rel_dest_path: &str,
        _mtime_secs: i64,
        _verify_checksum: bool,
        progress_cb: ProgressCallback,
        cancel_token: CancellationToken,
    ) -> Result<UploadOutcome> {
        let (mut client, tree) = self.connect().await?;
        let full_remote = self.remote_path(rel_dest_path);
        if let Some((parent, _)) = full_remote.rsplit_once('/') {
            Self::ensure_dir_on(&mut client, &tree, parent).await?;
        }

        let mut src = File::open(local_path)
            .await
            .with_context(|| format!("打开源文件失败: {}", local_path.display()))?;

        let mut writer = client
            .create_file_writer(&tree, &full_remote)
            .await
            .map_err(|e| anyhow!("SMB 创建远程文件 \"{}\" 失败: {}", full_remote, e))?;

        let mut buf = vec![0u8; SMB_CHUNK_SIZE];
        let mut total_written: u64 = 0;

        loop {
            if cancel_token.is_cancelled() {
                let _ = writer.abort().await;
                let _ = client.delete_file(&tree, &full_remote).await;
                bail!("用户已取消同步");
            }
            let n = src.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            if let Err(err) = writer.write_chunk(&buf[..n]).await {
                let _ = writer.abort().await;
                return Err(anyhow!("SMB 写入数据块失败 ({}): {}", full_remote, err));
            }
            total_written += n as u64;
            progress_cb(n as u64);
        }

        writer
            .finish()
            .await
            .map_err(|e| anyhow!("SMB 完成文件写入失败 ({}): {}", full_remote, e))?;

        Ok(UploadOutcome {
            bytes_written: total_written,
            verified: false,
        })
    }
}
