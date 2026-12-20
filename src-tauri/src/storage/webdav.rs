use crate::models::ConnectionTestResult;
use crate::organizer::normalize_rel_path;
use crate::storage::{ProgressCallback, StorageBackend, UploadOutcome};
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use bytes::Bytes;
use reqwest::{Client, Method, StatusCode};
use std::path::Path;
use std::time::{Duration, Instant};
use tokio::fs::File;
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

const STREAM_CHUNK_SIZE: usize = 256 * 1024;

/// Pure-Rust WebDAV storage adapter (works identically on macOS, Windows, and Android).
/// Ideal for 飞牛 fnOS WebDAV、群晖 Synology WebDAV、Alist / OpenList、坚果云、Nextcloud.
pub struct WebDavBackend {
    endpoint: String,
    sub_path: String,
    username: String,
    password: String,
    client: Client,
}

impl WebDavBackend {
    pub fn new(
        endpoint: String,
        sub_path: String,
        username: String,
        password: String,
        accept_invalid_certs: bool,
    ) -> Result<Self> {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .danger_accept_invalid_certs(accept_invalid_certs)
            .build()
            .context("初始化 WebDAV HTTP 客户端失败")?;

        Ok(Self {
            endpoint: endpoint.trim().trim_end_matches('/').to_string(),
            sub_path: normalize_rel_path(&sub_path),
            username,
            password,
            client,
        })
    }

    fn build_url(&self, rel_path: &str) -> String {
        let combined = if self.sub_path.is_empty() {
            normalize_rel_path(rel_path)
        } else if rel_path.trim().is_empty() {
            self.sub_path.clone()
        } else {
            format!("{}/{}", self.sub_path, normalize_rel_path(rel_path))
        };

        if combined.is_empty() {
            return self.endpoint.clone();
        }

        let encoded: String = combined
            .split('/')
            .map(|seg| urlencoding::encode(seg).into_owned())
            .collect::<Vec<_>>()
            .join("/");

        format!("{}/{}", self.endpoint, encoded)
    }

    fn apply_auth(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        if self.username.is_empty() {
            req
        } else {
            req.basic_auth(&self.username, Some(&self.password))
        }
    }
}

#[async_trait]
impl StorageBackend for WebDavBackend {
    async fn test_connection(&self) -> Result<ConnectionTestResult> {
        let started = Instant::now();
        if !self.endpoint.starts_with("http://") && !self.endpoint.starts_with("https://") {
            return Ok(ConnectionTestResult {
                ok: false,
                latency_ms: 0,
                message: "WebDAV 地址必须以 http:// 或 https:// 开头".to_string(),
                details: None,
            });
        }

        let propfind = Method::from_bytes(b"PROPFIND")?;
        let url = format!("{}/", self.endpoint);
        let resp = self
            .apply_auth(self.client.request(propfind, &url).header("Depth", "0"))
            .send()
            .await;

        match resp {
            Ok(r) => {
                let status = r.status();
                let latency_ms = started.elapsed().as_millis() as u64;
                if status == StatusCode::MULTI_STATUS || status.is_success() {
                    Ok(ConnectionTestResult {
                        ok: true,
                        latency_ms,
                        message: "WebDAV 连接与鉴权成功".to_string(),
                        details: Some(format!("HTTP {} · {}", status.as_u16(), self.build_url(""))),
                    })
                } else if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
                    Ok(ConnectionTestResult {
                        ok: false,
                        latency_ms,
                        message: format!("WebDAV 认证失败 (HTTP {})，请检查账号和密码", status.as_u16()),
                        details: Some(url),
                    })
                } else {
                    Ok(ConnectionTestResult {
                        ok: false,
                        latency_ms,
                        message: format!("WebDAV 服务返回异常状态 HTTP {}", status.as_u16()),
                        details: Some(url),
                    })
                }
            }
            Err(err) => Ok(ConnectionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                message: format!("无法连接到 WebDAV 服务：{}", err),
                details: Some(url),
            }),
        }
    }

    async fn ensure_dir(&self, rel_dir: &str) -> Result<()> {
        let combined = if self.sub_path.is_empty() {
            normalize_rel_path(rel_dir)
        } else if rel_dir.trim().is_empty() {
            self.sub_path.clone()
        } else {
            format!("{}/{}", self.sub_path, normalize_rel_path(rel_dir))
        };

        if combined.is_empty() {
            return Ok(());
        }

        let mkcol = Method::from_bytes(b"MKCOL")?;
        let mut running = String::new();
        for seg in combined.split('/') {
            if !running.is_empty() {
                running.push('/');
            }
            running.push_str(&urlencoding::encode(seg));
            let url = format!("{}/{}/", self.endpoint, running);
            let resp = self
                .apply_auth(self.client.request(mkcol.clone(), &url))
                .send()
                .await
                .with_context(|| format!("WebDAV MKCOL 失败: {}", url))?;

            let status = resp.status();
            // 201 Created, 405 Method Not Allowed (already exists), 301/200 OK
            if !(status.is_success()
                || status == StatusCode::METHOD_NOT_ALLOWED
                || status == StatusCode::MOVED_PERMANENTLY)
            {
                bail!("WebDAV 创建目录失败 ({}): HTTP {}", url, status.as_u16());
            }
        }
        Ok(())
    }

    async fn file_exists(&self, rel_path: &str, expected_size: u64) -> Result<bool> {
        let url = self.build_url(rel_path);
        let resp = self.apply_auth(self.client.head(&url)).send().await;
        match resp {
            Ok(r) if r.status().is_success() => {
                if expected_size == 0 {
                    return Ok(true);
                }
                if let Some(len) = r
                    .headers()
                    .get(reqwest::header::CONTENT_LENGTH)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok())
                {
                    Ok(len == expected_size)
                } else {
                    Ok(true)
                }
            }
            _ => Ok(false),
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
        if let Some((parent, _)) = rel_dest_path.rsplit_once('/') {
            self.ensure_dir(parent).await?;
        } else if !self.sub_path.is_empty() {
            self.ensure_dir("").await?;
        }

        let meta = tokio::fs::metadata(local_path).await?;
        let file_size = meta.len();
        let file = File::open(local_path)
            .await
            .with_context(|| format!("打开源文件失败: {}", local_path.display()))?;

        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(4);
        let cancel_reader = cancel_token.clone();
        let cb = progress_cb.clone();

        tokio::spawn(async move {
            let mut file = file;
            let mut buf = vec![0u8; STREAM_CHUNK_SIZE];
            loop {
                if cancel_reader.is_cancelled() {
                    let _ = tx
                        .send(Err(std::io::Error::new(
                            std::io::ErrorKind::Interrupted,
                            "cancelled",
                        )))
                        .await;
                    break;
                }
                match file.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        cb(n as u64);
                        if tx.send(Ok(Bytes::copy_from_slice(&buf[..n]))).await.is_err() {
                            break;
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err)).await;
                        break;
                    }
                }
            }
        });

        let stream = futures_util::stream::unfold(rx, |mut rx| async {
            rx.recv().await.map(|item| (item, rx))
        });

        let url = self.build_url(rel_dest_path);
        let req = self
            .apply_auth(
                self.client
                    .put(&url)
                    .header(reqwest::header::CONTENT_LENGTH, file_size)
                    .body(reqwest::Body::wrap_stream(stream)),
            );

        let resp = req
            .send()
            .await
            .map_err(|e| anyhow!("WebDAV 上传失败 ({}): {}", url, e))?;

        if cancel_token.is_cancelled() {
            bail!("用户已取消同步");
        }

        if !resp.status().is_success() {
            bail!(
                "WebDAV PUT 返回错误 HTTP {} ({})",
                resp.status().as_u16(),
                url
            );
        }

        Ok(UploadOutcome {
            bytes_written: file_size,
            verified: false,
        })
    }
}
