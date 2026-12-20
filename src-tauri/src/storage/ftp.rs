use crate::models::ConnectionTestResult;
use crate::organizer::normalize_rel_path;
use crate::storage::{ProgressCallback, StorageBackend, UploadOutcome};
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;
use suppaftp::tokio::{AsyncFtpStream, AsyncRustlsConnector, AsyncRustlsFtpStream};
use suppaftp::tokio_rustls::rustls;
use suppaftp::tokio_rustls::TlsConnector as RustlsTlsConnector;
use suppaftp::types::FileType;
use suppaftp::Mode;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

const FTP_CHUNK_SIZE: usize = 256 * 1024;

/// Pure-Rust FTP / FTPS (Explicit TLS via rustls) storage adapter.
/// Works natively on macOS, Windows, and Android.
pub struct FtpBackend {
    host: String,
    port: u16,
    base_path: String,
    username: String,
    password: String,
    use_tls: bool,
    passive_mode: bool,
}

enum ConnectedFtp {
    Plain(AsyncFtpStream),
    Tls(AsyncRustlsFtpStream),
}

impl FtpBackend {
    pub fn new(
        host: String,
        port: u16,
        base_path: String,
        username: String,
        password: String,
        use_tls: bool,
        passive_mode: bool,
    ) -> Self {
        Self {
            host: host.trim().to_string(),
            port: if port == 0 { 21 } else { port },
            base_path: normalize_rel_path(&base_path),
            username: if username.trim().is_empty() {
                "anonymous".to_string()
            } else {
                username.trim().to_string()
            },
            password,
            use_tls,
            passive_mode,
        }
    }

    fn remote_path(&self, rel_path: &str) -> String {
        let clean = normalize_rel_path(rel_path);
        match (self.base_path.is_empty(), clean.is_empty()) {
            (true, true) => String::new(),
            (false, true) => self.base_path.clone(),
            (true, false) => clean,
            (false, false) => format!("{}/{}", self.base_path, clean),
        }
    }

    async fn connect(&self) -> Result<ConnectedFtp> {
        if self.host.is_empty() {
            bail!("FTP 服务器地址不能为空");
        }
        let addr = format!("{}:{}", self.host, self.port);
        let mode = if self.passive_mode {
            Mode::Passive
        } else {
            Mode::Active
        };

        if self.use_tls {
            let root_store = rustls::RootCertStore::from_iter(
                webpki_roots::TLS_SERVER_ROOTS.iter().cloned(),
            );
            #[allow(deprecated)]
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            let tls_cfg = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| anyhow!("初始化 FTPS TLS 配置失败: {}", e))?
            .with_root_certificates(root_store)
            .with_no_client_auth();
            let connector =
                AsyncRustlsConnector::from(RustlsTlsConnector::from(Arc::new(tls_cfg)));

            let stream = AsyncRustlsFtpStream::connect(&addr)
                .await
                .map_err(|e| anyhow!("FTPS 连接 {} 失败: {}", addr, e))?;
            let mut stream = stream
                .into_secure(connector, &self.host)
                .await
                .map_err(|e| anyhow!("FTPS TLS 握手失败: {}", e))?;
            stream
                .login(&self.username, &self.password)
                .await
                .map_err(|e| anyhow!("FTPS 登录失败: {}", e))?;
            stream.set_mode(mode);
            stream
                .transfer_type(FileType::Binary)
                .await
                .map_err(|e| anyhow!("设置 FTP 二进制传输模式失败: {}", e))?;
            Ok(ConnectedFtp::Tls(stream))
        } else {
            let mut stream = AsyncFtpStream::connect(&addr)
                .await
                .map_err(|e| anyhow!("FTP 连接 {} 失败: {}", addr, e))?;
            stream
                .login(&self.username, &self.password)
                .await
                .map_err(|e| anyhow!("FTP 登录失败: {}", e))?;
            stream.set_mode(mode);
            stream
                .transfer_type(FileType::Binary)
                .await
                .map_err(|e| anyhow!("设置 FTP 二进制传输模式失败: {}", e))?;
            Ok(ConnectedFtp::Plain(stream))
        }
    }
}

impl ConnectedFtp {
    async fn pwd(&mut self) -> Result<String> {
        match self {
            ConnectedFtp::Plain(s) => s.pwd().await.map_err(|e| anyhow!("{e}")),
            ConnectedFtp::Tls(s) => s.pwd().await.map_err(|e| anyhow!("{e}")),
        }
    }

    async fn mkdir_recursive(&mut self, dir: &str) -> Result<()> {
        if dir.is_empty() {
            return Ok(());
        }
        let mut running = String::new();
        for seg in dir.split('/') {
            if seg.is_empty() {
                continue;
            }
            if !running.is_empty() {
                running.push('/');
            }
            running.push_str(seg);
            let _ = match self {
                ConnectedFtp::Plain(s) => s.mkdir(&running).await,
                ConnectedFtp::Tls(s) => s.mkdir(&running).await,
            };
        }
        Ok(())
    }

    async fn size(&mut self, path: &str) -> Result<Option<u64>> {
        let res = match self {
            ConnectedFtp::Plain(s) => s.size(path).await,
            ConnectedFtp::Tls(s) => s.size(path).await,
        };
        match res {
            Ok(sz) => Ok(Some(sz as u64)),
            Err(_) => Ok(None),
        }
    }

    async fn upload_stream(
        &mut self,
        local_path: &Path,
        remote_path: &str,
        progress_cb: ProgressCallback,
        cancel_token: CancellationToken,
    ) -> Result<u64> {
        let mut file = File::open(local_path)
            .await
            .with_context(|| format!("打开源文件失败: {}", local_path.display()))?;
        let mut buf = vec![0u8; FTP_CHUNK_SIZE];
        let mut total_written: u64 = 0;

        match self {
            ConnectedFtp::Plain(s) => {
                let mut data = s
                    .put_with_stream(remote_path)
                    .await
                    .map_err(|e| anyhow!("FTP STOR 失败 ({}): {}", remote_path, e))?;
                loop {
                    if cancel_token.is_cancelled() {
                        drop(data);
                        bail!("用户已取消同步");
                    }
                    let n = file.read(&mut buf).await?;
                    if n == 0 {
                        break;
                    }
                    data.write_all(&buf[..n]).await?;
                    total_written += n as u64;
                    progress_cb(n as u64);
                }
                data.finish()
                    .await
                    .map_err(|e| anyhow!("完成 FTP 上传流失败: {}", e))?;
            }
            ConnectedFtp::Tls(s) => {
                let mut data = s
                    .put_with_stream(remote_path)
                    .await
                    .map_err(|e| anyhow!("FTPS STOR 失败 ({}): {}", remote_path, e))?;
                loop {
                    if cancel_token.is_cancelled() {
                        drop(data);
                        bail!("用户已取消同步");
                    }
                    let n = file.read(&mut buf).await?;
                    if n == 0 {
                        break;
                    }
                    data.write_all(&buf[..n]).await?;
                    total_written += n as u64;
                    progress_cb(n as u64);
                }
                data.finish()
                    .await
                    .map_err(|e| anyhow!("完成 FTPS 上传流失败: {}", e))?;
            }
        }
        Ok(total_written)
    }

    async fn quit(self) {
        match self {
            ConnectedFtp::Plain(mut s) => {
                let _ = s.quit().await;
            }
            ConnectedFtp::Tls(mut s) => {
                let _ = s.quit().await;
            }
        }
    }
}

#[async_trait]
impl StorageBackend for FtpBackend {
    async fn test_connection(&self) -> Result<ConnectionTestResult> {
        let started = Instant::now();
        match self.connect().await {
            Ok(mut ftp) => {
                let pwd = ftp.pwd().await.unwrap_or_else(|_| "/".to_string());
                if !self.base_path.is_empty() {
                    let _ = ftp.mkdir_recursive(&self.base_path).await;
                }
                ftp.quit().await;
                Ok(ConnectionTestResult {
                    ok: true,
                    latency_ms: started.elapsed().as_millis() as u64,
                    message: if self.use_tls {
                        "FTPS (Explicit TLS) 登录成功".to_string()
                    } else {
                        "FTP 登录与目录检测成功".to_string()
                    },
                    details: Some(format!("{}:{} · 当前目录 {}", self.host, self.port, pwd)),
                })
            }
            Err(err) => Ok(ConnectionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                message: err.to_string(),
                details: Some(format!("{}:{}", self.host, self.port)),
            }),
        }
    }

    async fn ensure_dir(&self, rel_dir: &str) -> Result<()> {
        let mut ftp = self.connect().await?;
        let full = self.remote_path(rel_dir);
        let res = ftp.mkdir_recursive(&full).await;
        ftp.quit().await;
        res
    }

    async fn file_exists(&self, rel_path: &str, expected_size: u64) -> Result<bool> {
        let mut ftp = self.connect().await?;
        let full = self.remote_path(rel_path);
        let exists = match ftp.size(&full).await? {
            Some(sz) if expected_size > 0 => sz == expected_size,
            Some(_) => true,
            None => false,
        };
        ftp.quit().await;
        Ok(exists)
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
        let mut ftp = self.connect().await?;
        let full = self.remote_path(rel_dest_path);
        if let Some((parent, _)) = full.rsplit_once('/') {
            ftp.mkdir_recursive(parent).await?;
        }
        let written = ftp
            .upload_stream(local_path, &full, progress_cb, cancel_token)
            .await?;
        ftp.quit().await;

        Ok(UploadOutcome {
            bytes_written: written,
            verified: false,
        })
    }
}
