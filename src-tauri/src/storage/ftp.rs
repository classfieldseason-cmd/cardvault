use crate::models::{ConnectionTestResult, RemoteBrowseResult, RemoteDirEntry};
use crate::organizer::normalize_rel_path;
use crate::storage::{
    parent_of_rel_path, parse_clean_host_port, ProgressCallback, StorageBackend, UploadOutcome,
};
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use std::path::Path;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Instant;
use suppaftp::list::File as FtpListFile;
use suppaftp::tokio::{AsyncFtpStream, AsyncRustlsConnector, AsyncRustlsFtpStream};
use suppaftp::tokio_rustls::rustls;
use suppaftp::tokio_rustls::rustls::client::danger::{
    HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier,
};
use suppaftp::tokio_rustls::rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use suppaftp::tokio_rustls::rustls::{DigitallySignedStruct, SignatureScheme};
use suppaftp::tokio_rustls::TlsConnector as RustlsTlsConnector;
use suppaftp::types::FileType;
use suppaftp::Mode;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

const FTP_CHUNK_SIZE: usize = 256 * 1024;

/// Permissive certificate verifier for LAN NAS FTPS servers using self-signed certificates.
#[derive(Debug)]
struct LanSelfSignedCertVerifier;

impl ServerCertVerifier for LanSelfSignedCertVerifier {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![
            SignatureScheme::RSA_PKCS1_SHA256,
            SignatureScheme::RSA_PKCS1_SHA384,
            SignatureScheme::RSA_PKCS1_SHA512,
            SignatureScheme::ECDSA_NISTP256_SHA256,
            SignatureScheme::ECDSA_NISTP384_SHA384,
            SignatureScheme::ECDSA_NISTP521_SHA512,
            SignatureScheme::RSA_PSS_SHA256,
            SignatureScheme::RSA_PSS_SHA384,
            SignatureScheme::RSA_PSS_SHA512,
            SignatureScheme::ED25519,
        ]
    }
}

/// Pure-Rust FTP / FTPS (Explicit TLS via rustls) storage adapter.
pub struct FtpBackend {
    host: String,
    port: u16,
    base_path: String,
    username: String,
    password: String,
    use_tls: bool,
    passive_mode: bool,
    accept_invalid_certs: bool,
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
        accept_invalid_certs: bool,
    ) -> Self {
        let default_port = if port == 0 { 21 } else { port };
        let (clean_host, resolved_port) = parse_clean_host_port(&host, default_port);
        Self {
            host: clean_host,
            port: resolved_port,
            base_path: normalize_rel_path(&base_path),
            username: if username.trim().is_empty() {
                "anonymous".to_string()
            } else {
                username.trim().to_string()
            },
            password,
            use_tls,
            passive_mode,
            accept_invalid_certs,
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
            bail!("请填写 FTP 服务器 IP 或主机名");
        }
        let addr = format!("{}:{}", self.host, self.port);
        let mode = if self.passive_mode {
            Mode::Passive
        } else {
            Mode::Active
        };

        if self.use_tls {
            #[allow(deprecated)]
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            let builder = rustls::ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .map_err(|e| anyhow!("初始化 FTPS TLS 配置失败: {}", e))?;

            let tls_cfg = if self.accept_invalid_certs {
                builder
                    .dangerous()
                    .with_custom_certificate_verifier(Arc::new(LanSelfSignedCertVerifier))
                    .with_no_client_auth()
            } else {
                let root_store = rustls::RootCertStore::from_iter(
                    webpki_roots::TLS_SERVER_ROOTS.iter().cloned(),
                );
                builder
                    .with_root_certificates(root_store)
                    .with_no_client_auth()
            };

            let connector =
                AsyncRustlsConnector::from(RustlsTlsConnector::from(Arc::new(tls_cfg)));

            let stream = AsyncRustlsFtpStream::connect(&addr)
                .await
                .map_err(|e| anyhow!("无法连接 FTPS ({addr})：{e}。请确认 NAS 已开启 FTP 服务及端口正确。"))?;
            let mut stream = stream
                .into_secure(connector, &self.host)
                .await
                .map_err(|e| anyhow!("FTPS TLS 握手失败：{e}。如果 NAS 未开启 TLS 加密，请关闭「启用 FTPS」开关。"))?;
            stream
                .login(&self.username, &self.password)
                .await
                .map_err(|e| anyhow!("FTPS 登录失败（请检查账号和密码）：{e}"))?;
            stream.set_mode(mode);
            stream
                .transfer_type(FileType::Binary)
                .await
                .map_err(|e| anyhow!("设置 FTP 二进制传输模式失败: {}", e))?;
            Ok(ConnectedFtp::Tls(stream))
        } else {
            let mut stream = AsyncFtpStream::connect(&addr)
                .await
                .map_err(|e| anyhow!("无法连接 FTP ({addr})：{e}。请确认 NAS 已开启 FTP 服务且在同一局域网。"))?;
            stream
                .login(&self.username, &self.password)
                .await
                .map_err(|e| anyhow!("FTP 登录失败（请检查账号和密码；部分 NAS 强制要求 FTPS 加密可尝试勾选 FTPS）：{e}"))?;
            stream.set_mode(mode);
            stream
                .transfer_type(FileType::Binary)
                .await
                .map_err(|e| anyhow!("设置 FTP 二进制传输模式失败: {}", e))?;
            Ok(ConnectedFtp::Plain(stream))
        }
    }
}

fn parse_ftp_directory_lines(lines: &[String], parent: &str) -> Vec<RemoteDirEntry> {
    let mut dirs = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("total ") {
            continue;
        }

        let mut dir_name: Option<String> = None;

        // 1. Try MLSD format (`type=dir;... name`)
        if trimmed.contains("type=") {
            if let Some((facts, name)) = trimmed.split_once(' ') {
                let lower = facts.to_lowercase();
                if lower.contains("type=dir") {
                    dir_name = Some(name.trim().to_string());
                }
            }
        }

        // 2. Try suppaftp built-in POSIX / DOS parser
        if dir_name.is_none() {
            if let Ok(parsed) = FtpListFile::from_str(trimmed) {
                if parsed.is_directory() {
                    dir_name = Some(parsed.name().to_string());
                }
            }
        }

        // 3. Fallback for POSIX `drwxr-xr-x ... <name>` lines with Chinese dates/spaces
        if dir_name.is_none() && trimmed.starts_with('d') {
            let parts: Vec<&str> = trimmed.splitn(9, char::is_whitespace).collect();
            if parts.len() == 9 {
                let name = parts[8].trim();
                if !name.is_empty() {
                    dir_name = Some(name.to_string());
                }
            }
        }

        if let Some(name) = dir_name {
            if name == "."
                || name == ".."
                || name.starts_with('.')
                || name == "@eaDir"
                || name == "#recycle"
            {
                continue;
            }
            if !seen.insert(name.clone()) {
                continue;
            }
            let full = if parent.is_empty() {
                name.clone()
            } else {
                format!("{parent}/{name}")
            };
            dirs.push(RemoteDirEntry {
                name,
                path: full,
                is_share: false,
                comment: None,
            });
        }
    }

    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    dirs
}

impl ConnectedFtp {
    async fn pwd(&mut self) -> Result<String> {
        match self {
            ConnectedFtp::Plain(s) => s.pwd().await.map_err(|e| anyhow!("{e}")),
            ConnectedFtp::Tls(s) => s.pwd().await.map_err(|e| anyhow!("{e}")),
        }
    }

    async fn cwd(&mut self, dir: &str) -> Result<()> {
        match self {
            ConnectedFtp::Plain(s) => s.cwd(dir).await.map_err(|e| anyhow!("{e}")),
            ConnectedFtp::Tls(s) => s.cwd(dir).await.map_err(|e| anyhow!("{e}")),
        }
    }

    async fn list_current_raw(&mut self) -> Result<Vec<String>> {
        // Prefer MLSD where supported, fall back cleanly to LIST.
        let mlsd_res = match self {
            ConnectedFtp::Plain(s) => s.mlsd(None).await,
            ConnectedFtp::Tls(s) => s.mlsd(None).await,
        };
        if let Ok(lines) = mlsd_res {
            if !lines.is_empty() {
                return Ok(lines);
            }
        }
        match self {
            ConnectedFtp::Plain(s) => s.list(None).await.map_err(|e| anyhow!("{e}")),
            ConnectedFtp::Tls(s) => s.list(None).await.map_err(|e| anyhow!("{e}")),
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
                        "FTPS (TLS) 连接与登录成功".to_string()
                    } else {
                        "FTP 连接与登录成功".to_string()
                    },
                    details: Some(format!("{}:{} · 根目录 {}", self.host, self.port, pwd)),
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

    async fn browse_directories(&self, browse_path: &str) -> Result<RemoteBrowseResult> {
        let started = Instant::now();
        let clean = normalize_rel_path(browse_path);
        let mut ftp = self.connect().await?;
        let target_dir = if clean.is_empty() {
            "/".to_string()
        } else {
            format!("/{clean}")
        };
        if let Err(err) = ftp.cwd(&target_dir).await {
            // Some FTP servers chroot relative to user's home without leading slash
            if !clean.is_empty() {
                ftp.cwd(&clean)
                    .await
                    .map_err(|_| anyhow!("进入 FTP 目录「{target_dir}」失败：{err}"))?;
            }
        }
        let raw_lines = ftp.list_current_raw().await?;
        ftp.quit().await;

        let entries = parse_ftp_directory_lines(&raw_lines, &clean);
        Ok(RemoteBrowseResult {
            parent_path: parent_of_rel_path(&clean),
            current_path: clean.clone(),
            entries,
            latency_ms: started.elapsed().as_millis() as u64,
            hint: Some(format!("ftp://{}:{}/{clean}", self.host, self.port)),
        })
    }

    async fn create_browse_dir(&self, browse_path: &str) -> Result<()> {
        let clean = normalize_rel_path(browse_path);
        if clean.is_empty() {
            bail!("目录名不能为空");
        }
        let mut ftp = self.connect().await?;
        let res = ftp.mkdir_recursive(&clean).await;
        ftp.quit().await;
        res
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
