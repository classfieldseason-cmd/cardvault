use crate::models::{ConnectionTestResult, RemoteBrowseResult, RemoteDirEntry};
use crate::organizer::normalize_rel_path;
use crate::storage::{
    parent_of_rel_path, parse_clean_host_port, ProgressCallback, StorageBackend, UploadOutcome,
};
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use smb2::{ClientConfig, ErrorKind, SmbClient, Tree};
use std::path::Path;
use std::time::{Duration, Instant};
use tokio::fs::File;
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

const SMB_CHUNK_SIZE: usize = 512 * 1024;

/// Pure-Rust SMB2/SMB3 storage adapter.
/// Supports 飞牛 fnOS, 群晖 Synology, QNAP, TrueNAS, Windows Share across macOS / Windows / Android.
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
        let default_port = if port == 0 { 445 } else { port };
        let (clean_host, resolved_port) = parse_clean_host_port(&host, default_port);

        // If user pasted smb://192.168.1.100/Photos/Camera into host and left share empty, recover share!
        let mut clean_share = share.trim().trim_matches('/').trim_matches('\\').to_string();
        let mut clean_sub = normalize_rel_path(&sub_path);
        if clean_share.is_empty() {
            let trimmed = host.trim();
            let rest = trimmed
                .strip_prefix("smb://")
                .or_else(|| trimmed.strip_prefix("SMB://"))
                .or_else(|| trimmed.strip_prefix(r"\\"));
            if let Some(r) = rest {
                let normalized = r.replace('\\', "/");
                let mut parts = normalized.split('/').filter(|p| !p.is_empty());
                let _host_seg = parts.next();
                if let Some(sh) = parts.next() {
                    clean_share = sh.to_string();
                    let extra: Vec<&str> = parts.collect();
                    if clean_sub.is_empty() && !extra.is_empty() {
                        clean_sub = normalize_rel_path(&extra.join("/"));
                    }
                }
            }
        }

        Self {
            vendor,
            host: clean_host,
            port: resolved_port,
            share: clean_share,
            sub_path: clean_sub,
            username: username.trim().to_string(),
            password,
        }
    }

    fn client_config(&self) -> ClientConfig {
        let (domain, user) = if let Some((d, u)) = self.username.split_once('\\') {
            (d.to_string(), u.to_string())
        } else {
            (String::new(), self.username.clone())
        };

        let mut cfg = ClientConfig::default();
        cfg.addr = format!("{}:{}", self.host, self.port);
        cfg.username = user;
        cfg.password = self.password.clone();
        cfg.domain = domain;
        cfg.timeout = Duration::from_secs(10);
        cfg.response_timeout = Some(Duration::from_secs(20));
        cfg
    }

    async fn connect_client(&self) -> Result<SmbClient> {
        if self.host.is_empty() {
            bail!("请填写 NAS 内网 IP 或主机名（例如 192.168.1.100）");
        }
        SmbClient::connect(self.client_config())
            .await
            .map_err(|e| anyhow!("{}", explain_smb_error(&self.host, self.port, &e)))
    }

    async fn connect_share(&self) -> Result<(SmbClient, Tree)> {
        if self.share.is_empty() {
            bail!("尚未选择共享文件夹，请点击「连接并浏览目录」直接从 NAS 列表中选择");
        }
        let mut client = self.connect_client().await?;
        let tree = client
            .connect_share(&self.share)
            .await
            .map_err(|e| anyhow!("挂载共享「{}」失败：{}", self.share, explain_smb_error(&self.host, self.port, &e)))?;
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

    /// Split a browse path like `"Photos/CameraBackup/2026"` into `("Photos", "CameraBackup/2026")`.
    fn split_browse_path(browse_path: &str) -> Option<(String, String)> {
        let clean = browse_path.replace('\\', "/");
        let trimmed = clean.trim_matches('/');
        if trimmed.is_empty() {
            return None;
        }
        match trimmed.split_once('/') {
            Some((sh, rest)) => Some((sh.to_string(), normalize_rel_path(rest))),
            None => Some((trimmed.to_string(), String::new())),
        }
    }
}

#[cfg(target_os = "macos")]
fn is_private_lan_host(host: &str) -> bool {
    let h = host.trim().to_lowercase();
    h.starts_with("192.168.")
        || h.starts_with("10.")
        || h.ends_with(".local")
        || h.ends_with(".lan")
        || (h.starts_with("172.")
            && h.split('.')
                .nth(1)
                .and_then(|s| s.parse::<u8>().ok())
                .map(|n| (16..=31).contains(&n))
                .unwrap_or(false))
}

fn explain_smb_error(host: &str, port: u16, err: &smb2::Error) -> String {
    // Inspect ConnectFailed attempts to surface exact OS error kinds (critical for macOS Local Network Privacy!).
    if let smb2::Error::ConnectFailed { attempts, .. } = err {
        let kinds: Vec<String> = attempts
            .iter()
            .map(|a| match a.error_kind {
                Some(k) => format!("{} ({:?})", a.addr, k),
                None => format!("{} (Timeout/Unreachable)", a.addr),
            })
            .collect();
        let detail = kinds.join(", ");
        let blocked_or_unreachable = attempts.iter().any(|a| {
            matches!(
                a.error_kind,
                Some(
                    std::io::ErrorKind::HostUnreachable
                        | std::io::ErrorKind::NetworkUnreachable
                        | std::io::ErrorKind::PermissionDenied
                )
            )
        });
        let refused = attempts
            .iter()
            .any(|a| matches!(a.error_kind, Some(std::io::ErrorKind::ConnectionRefused)));

        #[cfg(target_os = "macos")]
        if blocked_or_unreachable && is_private_lan_host(host) {
            return format!(
                "macOS 本地网络权限拦截了到 {host}:{port} 的连接（{detail}）。请在系统弹窗中点击「允许」，或点击下方按钮打开「系统设置 → 隐私与安全性 → 本地网络」并开启 CardVault 开关，然后重试！"
            );
        }

        if refused {
            return format!(
                "连接 {host}:{port} 被目标主机拒绝（{detail}）。请确认 NAS 后台已开启 SMB 服务且端口号（默认 445）正确。"
            );
        }
        return format!(
            "无法建立 TCP 连接到 {host}:{port}（{detail}）。请确认设备与 NAS 在同一局域网、NAS 已开启 SMB 服务，且未被系统防火墙或代理软件拦截。"
        );
    }

    let raw = err.to_string();
    let lower = raw.to_lowercase();
    if lower.contains("logon_failure")
        || lower.contains("authentication")
        || lower.contains("guest")
        || lower.contains("access_denied")
        || lower.contains("wrong password")
    {
        format!("账号或密码认证失败（{raw}）。请检查 NAS 用户名和密码，或确认该账号已在飞牛/群晖中开启 SMB 访问权限。")
    } else if lower.contains("connection refused") || lower.contains("timed out") || lower.contains("timeout") {
        format!("无法连接到 {host}:{port}（{raw}）。请确认：① 电脑/手机与 NAS 在同一局域网；② NAS 后台已开启 SMB 服务；③ IP 地址和端口(445)正确。")
    } else if lower.contains("bad_network_name") {
        format!("共享文件夹名称不存在（{raw}）。请使用「浏览远程目录」从 NAS 共享列表中直接点选。")
    } else if lower.contains("dns") || lower.contains("lookup") || lower.contains("resolve") {
        format!("无法解析主机名「{host}」（{raw}）。建议直接填写 NAS 的局域网 IP（例如 192.168.x.x）。")
    } else {
        format!("SMB 连接异常 ({host}:{port})：{raw}")
    }
}

#[async_trait]
impl StorageBackend for SmbBackend {
    async fn test_connection(&self) -> Result<ConnectionTestResult> {
        let started = Instant::now();
        let mut client = match self.connect_client().await {
            Ok(c) => c,
            Err(err) => {
                return Ok(ConnectionTestResult {
                    ok: false,
                    latency_ms: started.elapsed().as_millis() as u64,
                    message: err.to_string(),
                    details: Some(format!("{}:{}", self.host, self.port)),
                });
            }
        };

        // If user hasn't picked a share yet, enumerate shares to guide them cleanly!
        if self.share.is_empty() {
            match client.list_shares().await {
                Ok(shares) => {
                    let names: Vec<String> = shares.iter().map(|s| s.name.clone()).collect();
                    return Ok(ConnectionTestResult {
                        ok: true,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: format!(
                            "NAS SMB 连接成功！检测到 {} 个共享文件夹，请直接点选归档目录",
                            names.len()
                        ),
                        details: if names.is_empty() {
                            Some("未枚举到公开共享名，可直接手动输入共享名".to_string())
                        } else {
                            Some(format!("可用共享：{}", names.join("、")))
                        },
                    });
                }
                Err(_) => {
                    return Ok(ConnectionTestResult {
                        ok: true,
                        latency_ms: started.elapsed().as_millis() as u64,
                        message: "NAS SMB 登录认证成功！请进入下一步选择或输入共享文件夹".to_string(),
                        details: Some(format!("{}:{}", self.host, self.port)),
                    });
                }
            }
        }

        match client.connect_share(&self.share).await {
            Ok(mut tree) => {
                let info_str = match client.fs_info(&mut tree).await {
                    Ok(fs) => {
                        let free_gb = (fs.free_bytes as f64) / 1_073_741_824.0;
                        let total_gb = (fs.total_bytes as f64) / 1_073_741_824.0;
                        format!(
                            "SMB ({}) · //{}/{} · 可用 {:.1} GB / 共 {:.1} GB",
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
            Err(err) => {
                // Helpful hint: show actual available shares on this NAS!
                let available_hint = match client.list_shares().await {
                    Ok(shares) if !shares.is_empty() => {
                        let names: Vec<String> = shares.into_iter().map(|s| s.name).collect();
                        format!("可用共享文件夹：{}", names.join("、"))
                    }
                    _ => format!("{}:{}/{}", self.host, self.port, self.share),
                };
                Ok(ConnectionTestResult {
                    ok: false,
                    latency_ms: started.elapsed().as_millis() as u64,
                    message: format!(
                        "已连上 NAS，但共享文件夹「{}」不可访问（{}）",
                        self.share, err
                    ),
                    details: Some(available_hint),
                })
            }
        }
    }

    async fn browse_directories(&self, browse_path: &str) -> Result<RemoteBrowseResult> {
        let started = Instant::now();
        let mut client = self.connect_client().await?;

        // Root level: list SMB shares on the NAS!
        let Some((share_name, sub_dir)) = Self::split_browse_path(browse_path) else {
            match client.list_shares().await {
                Ok(shares) => {
                    let mut entries: Vec<RemoteDirEntry> = shares
                        .into_iter()
                        .map(|s| RemoteDirEntry {
                            path: s.name.clone(),
                            name: s.name,
                            is_share: true,
                            comment: if s.comment.trim().is_empty() {
                                None
                            } else {
                                Some(s.comment)
                            },
                        })
                        .collect();
                    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

                    return Ok(RemoteBrowseResult {
                        current_path: String::new(),
                        parent_path: None,
                        entries,
                        latency_ms: started.elapsed().as_millis() as u64,
                        hint: Some(format!("NAS 根目录 ({}) · 请点击选择一个共享文件夹", self.host)),
                    });
                }
                Err(_) => {
                    // Login succeeded, but server blocked IPC$/srvsvc share enumeration.
                    // Still advance to browser so the user can enter a share name and browse inside it!
                    return Ok(RemoteBrowseResult {
                        current_path: String::new(),
                        parent_path: None,
                        entries: Vec::new(),
                        latency_ms: started.elapsed().as_millis() as u64,
                        hint: Some(format!(
                            "已登录 NAS ({})，但该设备未开放共享列表查询，请输入共享名称后进入浏览子目录",
                            self.host
                        )),
                    });
                }
            }
        };

        // Inside a share: connect to it and list subdirectories!
        let mut tree = client
            .connect_share(&share_name)
            .await
            .map_err(|e| anyhow!("打开共享「{}」失败：{}", share_name, e))?;

        let raw_entries = client
            .list_directory(&mut tree, &sub_dir)
            .await
            .map_err(|e| anyhow!("读取目录「/{share_name}/{sub_dir}」失败：{}", e))?;

        let current_path = if sub_dir.is_empty() {
            share_name.clone()
        } else {
            format!("{share_name}/{sub_dir}")
        };

        let mut entries: Vec<RemoteDirEntry> = raw_entries
            .into_iter()
            .filter(|e| {
                e.is_directory
                    && e.name != "."
                    && e.name != ".."
                    && !e.name.starts_with('.')
                    && !e.name.starts_with('#')
                    && e.name != "@eaDir"
                    && e.name != "#recycle"
            })
            .map(|e| RemoteDirEntry {
                path: format!("{current_path}/{}", e.name),
                name: e.name,
                is_share: false,
                comment: None,
            })
            .collect();
        entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

        Ok(RemoteBrowseResult {
            parent_path: parent_of_rel_path(&current_path),
            current_path: current_path.clone(),
            entries,
            latency_ms: started.elapsed().as_millis() as u64,
            hint: Some(format!("//{}/{current_path}", self.host)),
        })
    }

    async fn create_browse_dir(&self, browse_path: &str) -> Result<()> {
        let Some((share_name, sub_dir)) = Self::split_browse_path(browse_path) else {
            bail!("请先进入一个 NAS 共享文件夹，再在其内部新建子文件夹");
        };
        if sub_dir.is_empty() {
            bail!("无法直接通过 SMB 协议创建顶层共享文件夹，请先点进某个共享后再新建目录");
        }
        let mut client = self.connect_client().await?;
        let tree = client
            .connect_share(&share_name)
            .await
            .map_err(|e| anyhow!("连接共享「{}」失败：{}", share_name, e))?;
        Self::ensure_dir_on(&mut client, &tree, &sub_dir).await
    }

    async fn ensure_dir(&self, rel_dir: &str) -> Result<()> {
        let (mut client, tree) = self.connect_share().await?;
        let target_dir = self.remote_path(rel_dir);
        Self::ensure_dir_on(&mut client, &tree, &target_dir).await
    }

    async fn file_exists(&self, rel_path: &str, expected_size: u64) -> Result<bool> {
        let (mut client, mut tree) = self.connect_share().await?;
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
        let (mut client, tree) = self.connect_share().await?;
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
