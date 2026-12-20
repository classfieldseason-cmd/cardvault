use crate::models::{ConnectionTestResult, RemoteBrowseResult, RemoteDirEntry};
use crate::organizer::normalize_rel_path;
use crate::storage::{parent_of_rel_path, ProgressCallback, StorageBackend, UploadOutcome};
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use bytes::Bytes;
use reqwest::{Client, Method, StatusCode};
use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, Instant};
use tokio::fs::File;
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

const STREAM_CHUNK_SIZE: usize = 512 * 1024;

/// Pure-Rust WebDAV storage adapter (works identically on macOS, Windows, and Android).
/// Ideal for 飞牛 fnOS WebDAV、群晖 Synology WebDAV、Alist / OpenList、坚果云、Nextcloud.
pub struct WebDavBackend {
    endpoint: String,
    sub_path: String,
    username: String,
    password: String,
    client: Client,
    created_dirs: tokio::sync::RwLock<HashSet<String>>,
}

impl WebDavBackend {
    pub fn new(
        endpoint: String,
        sub_path: String,
        username: String,
        password: String,
        accept_invalid_certs: bool,
    ) -> Result<Self> {
        let mut ep = endpoint.trim().trim_end_matches('/').to_string();
        if !ep.is_empty() && !ep.starts_with("http://") && !ep.starts_with("https://") {
            ep = format!("http://{ep}");
        }

        let client = Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(60))
            .danger_accept_invalid_certs(accept_invalid_certs)
            .build()
            .context("初始化 WebDAV HTTP 客户端失败")?;

        Ok(Self {
            endpoint: ep,
            sub_path: normalize_rel_path(&sub_path),
            username: username.trim().to_string(),
            password,
            client,
            created_dirs: tokio::sync::RwLock::new(HashSet::new()),
        })
    }

    fn build_url_from_root(&self, rel_from_endpoint: &str) -> String {
        let clean = normalize_rel_path(rel_from_endpoint);
        if clean.is_empty() {
            return format!("{}/", self.endpoint);
        }
        let encoded: String = clean
            .split('/')
            .map(|seg| urlencoding::encode(seg).into_owned())
            .collect::<Vec<_>>()
            .join("/");
        format!("{}/{}/", self.endpoint, encoded)
    }

    fn build_file_url(&self, rel_path: &str) -> String {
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

    async fn mkcol_recursive_from_endpoint(&self, rel_dir: &str) -> Result<()> {
        let clean = normalize_rel_path(rel_dir);
        if clean.is_empty() {
            return Ok(());
        }
        if self.created_dirs.read().await.contains(&clean) {
            return Ok(());
        }
        let mkcol = Method::from_bytes(b"MKCOL")?;
        let mut running = String::new();
        let mut running_raw = String::new();
        for seg in clean.split('/') {
            if !running.is_empty() {
                running.push('/');
                running_raw.push('/');
            }
            running.push_str(&urlencoding::encode(seg));
            running_raw.push_str(seg);
            if self.created_dirs.read().await.contains(&running_raw) {
                continue;
            }
            let url = format!("{}/{}/", self.endpoint, running);
            let resp = self
                .apply_auth(self.client.request(mkcol.clone(), &url))
                .send()
                .await
                .with_context(|| format!("WebDAV MKCOL 失败: {}", url))?;

            let status = resp.status();
            if !(status.is_success()
                || status == StatusCode::METHOD_NOT_ALLOWED
                || status == StatusCode::MOVED_PERMANENTLY)
            {
                bail!("WebDAV 创建目录失败 ({}): HTTP {}", url, status.as_u16());
            }
            self.created_dirs.write().await.insert(running_raw.clone());
        }
        Ok(())
    }
}

/// Extract child directories from a WebDAV PROPFIND XML body (namespace-agnostic).
fn parse_propfind_directories(xml: &str, requested_url: &str, current_rel: &str) -> Vec<RemoteDirEntry> {
    let req_path = extract_url_path(requested_url);
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();

    for block in split_xml_tag_blocks(xml, "response") {
        let lower_block = block.to_lowercase();
        let is_collection = lower_block.contains(":collection") || lower_block.contains("<collection");
        if !is_collection {
            continue;
        }
        let Some(raw_href) = extract_xml_tag_text(&block, "href") else {
            continue;
        };
        let href_path = extract_url_path(raw_href.trim());
        // Skip the directory itself
        if href_path == req_path {
            continue;
        }
        let decoded_name = href_path
            .rsplit('/')
            .next()
            .and_then(|seg| urlencoding::decode(seg).ok())
            .map(|c| c.into_owned())
            .unwrap_or_default();

        if decoded_name.is_empty()
            || decoded_name == "."
            || decoded_name == ".."
            || decoded_name.starts_with('.')
            || decoded_name == "@eaDir"
            || decoded_name == "#recycle"
        {
            continue;
        }

        if !seen.insert(decoded_name.clone()) {
            continue;
        }

        let child_rel = if current_rel.is_empty() {
            decoded_name.clone()
        } else {
            format!("{current_rel}/{decoded_name}")
        };

        dirs.push(RemoteDirEntry {
            name: decoded_name,
            path: child_rel,
            is_share: false,
            comment: None,
        });
    }

    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    dirs
}

fn extract_url_path(url_or_path: &str) -> String {
    let trimmed = url_or_path.trim();
    let path_part = if let Some(idx) = trimmed.find("://") {
        let after_scheme = &trimmed[idx + 3..];
        match after_scheme.find('/') {
            Some(slash) => &after_scheme[slash..],
            None => "/",
        }
    } else {
        trimmed
    };
    let decoded = urlencoding::decode(path_part)
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| path_part.to_string());
    decoded.trim_end_matches('/').to_string()
}

fn split_xml_tag_blocks(xml: &str, local_name: &str) -> Vec<String> {
    let lower = xml.to_lowercase();
    let mut blocks = Vec::new();
    let mut cursor = 0usize;

    while cursor < xml.len() {
        let Some(open_pos) = find_open_tag(&lower, cursor, local_name) else {
            break;
        };
        let Some(open_end_rel) = lower[open_pos..].find('>') else {
            break;
        };
        let content_start = open_pos + open_end_rel + 1;
        let Some(close_pos) = find_close_tag(&lower, content_start, local_name) else {
            break;
        };
        blocks.push(xml[content_start..close_pos].to_string());
        cursor = close_pos + local_name.len() + 3;
    }
    blocks
}

fn extract_xml_tag_text(block: &str, local_name: &str) -> Option<String> {
    let lower = block.to_lowercase();
    let open_pos = find_open_tag(&lower, 0, local_name)?;
    let open_end = open_pos + lower[open_pos..].find('>')? + 1;
    let close_pos = find_close_tag(&lower, open_end, local_name)?;
    Some(block[open_end..close_pos].to_string())
}

fn find_open_tag(lower: &str, from: usize, local_name: &str) -> Option<usize> {
    let bytes = lower.as_bytes();
    let mut i = from;
    while let Some(rel) = lower[i..].find('<') {
        let pos = i + rel;
        let rest = &lower[pos + 1..];
        if rest.starts_with('/') || rest.starts_with('!') || rest.starts_with('?') {
            i = pos + 1;
            continue;
        }
        // Match `<local_name` or `<prefix:local_name` followed by `>`, whitespace, or `/`
        let tag_end = rest.find(|c: char| c == '>' || c.is_whitespace() || c == '/')?;
        let tag_full = &rest[..tag_end];
        let tag_local = tag_full.rsplit_once(':').map(|(_, l)| l).unwrap_or(tag_full);
        if tag_local == local_name && pos < bytes.len() {
            return Some(pos);
        }
        i = pos + 1;
    }
    None
}

fn find_close_tag(lower: &str, from: usize, local_name: &str) -> Option<usize> {
    let mut i = from;
    while let Some(rel) = lower[i..].find("</") {
        let pos = i + rel;
        let rest = &lower[pos + 2..];
        let tag_end = rest.find('>')?;
        let tag_full = rest[..tag_end].trim();
        let tag_local = tag_full.rsplit_once(':').map(|(_, l)| l).unwrap_or(tag_full);
        if tag_local == local_name {
            return Some(pos);
        }
        i = pos + 2;
    }
    None
}

#[async_trait]
impl StorageBackend for WebDavBackend {
    fn recommended_concurrency(&self) -> usize {
        3
    }

    async fn test_connection(&self) -> Result<ConnectionTestResult> {
        let started = Instant::now();
        if self.endpoint.is_empty() {
            return Ok(ConnectionTestResult {
                ok: false,
                latency_ms: 0,
                message: "请填写 WebDAV 服务地址（例如 http://192.168.1.100:5005/dav）".to_string(),
                details: None,
            });
        }

        let propfind = Method::from_bytes(b"PROPFIND")?;
        let url = format!("{}/", self.endpoint);
        let resp = self
            .apply_auth(self.client.request(propfind.clone(), &url).header("Depth", "1"))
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
                        details: Some(format!("HTTP {} · {}", status.as_u16(), self.build_file_url(""))),
                    })
                } else if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
                    Ok(ConnectionTestResult {
                        ok: false,
                        latency_ms,
                        message: format!("WebDAV 账号或密码认证失败 (HTTP {})，请核对登录信息", status.as_u16()),
                        details: Some(url),
                    })
                } else if status == StatusCode::NOT_FOUND {
                    Ok(ConnectionTestResult {
                        ok: false,
                        latency_ms,
                        message: "WebDAV 路径不存在 (HTTP 404)。飞牛/Alist 通常需包含 /dav，群晖默认端口为 5005/5006。".to_string(),
                        details: Some(url),
                    })
                } else {
                    Ok(ConnectionTestResult {
                        ok: false,
                        latency_ms,
                        message: format!("WebDAV 服务返回异常状态 HTTP {}，请确认地址与端口是否指向 WebDAV 服务", status.as_u16()),
                        details: Some(url),
                    })
                }
            }
            Err(err) => Ok(ConnectionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                message: format!("无法连接到 WebDAV 服务：{}（请确认服务已开启、IP/端口正确且勾选允许自签名证书）", err),
                details: Some(url),
            }),
        }
    }

    async fn browse_directories(&self, browse_path: &str) -> Result<RemoteBrowseResult> {
        let started = Instant::now();
        let clean = normalize_rel_path(browse_path);
        let url = self.build_url_from_root(&clean);
        let propfind = Method::from_bytes(b"PROPFIND")?;
        let resp = self
            .apply_auth(
                self.client
                    .request(propfind, &url)
                    .header("Depth", "1")
                    .header("Content-Type", "application/xml; charset=utf-8")
                    .body(r#"<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/></D:prop></D:propfind>"#),
            )
            .send()
            .await
            .map_err(|e| anyhow!("连接 WebDAV 读取目录失败 ({url})：{e}"))?;

        let status = resp.status();
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
            bail!("WebDAV 认证失败 (HTTP {})，请检查账号和密码", status.as_u16());
        }
        if !(status == StatusCode::MULTI_STATUS || status.is_success()) {
            bail!("WebDAV 读取目录失败：HTTP {} ({})", status.as_u16(), url);
        }

        let body = resp.text().await.unwrap_or_default();
        let entries = parse_propfind_directories(&body, &url, &clean);

        Ok(RemoteBrowseResult {
            parent_path: parent_of_rel_path(&clean),
            current_path: clean,
            entries,
            latency_ms: started.elapsed().as_millis() as u64,
            hint: Some(url),
        })
    }

    async fn create_browse_dir(&self, browse_path: &str) -> Result<()> {
        self.mkcol_recursive_from_endpoint(browse_path).await
    }

    async fn ensure_dir(&self, rel_dir: &str) -> Result<()> {
        let combined = if self.sub_path.is_empty() {
            normalize_rel_path(rel_dir)
        } else if rel_dir.trim().is_empty() {
            self.sub_path.clone()
        } else {
            format!("{}/{}", self.sub_path, normalize_rel_path(rel_dir))
        };
        self.mkcol_recursive_from_endpoint(&combined).await
    }

    async fn file_exists(&self, rel_path: &str, expected_size: u64) -> Result<bool> {
        let url = self.build_file_url(rel_path);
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

        let url = self.build_file_url(rel_dest_path);
        let req = self.apply_auth(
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_webdav_propfind_chinese_and_nested_dirs() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
        <D:multistatus xmlns:D="DAV:">
          <D:response>
            <D:href>/dav/</D:href>
            <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
          </D:response>
          <D:response>
            <D:href>/dav/%E6%91%84%E5%BD%B1%E5%8E%9F%E7%89%87/</D:href>
            <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
          </D:response>
          <D:response>
            <D:href>/dav/Photos/</D:href>
            <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
          </D:response>
          <D:response>
            <D:href>/dav/readme.txt</D:href>
            <D:propstat><D:prop><D:resourcetype/></D:prop></D:propstat>
          </D:response>
        </D:multistatus>"#;

        let dirs = parse_propfind_directories(xml, "http://192.168.1.100:5005/dav/", "");
        assert_eq!(dirs.len(), 2);
        assert_eq!(dirs[0].name, "Photos");
        assert_eq!(dirs[1].name, "摄影原片");
    }
}
