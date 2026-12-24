pub mod ftp;
pub mod local;
pub mod smb;
pub mod webdav;

use crate::models::{ConnectionTestResult, RemoteBrowseResult, StorageTarget, TargetConfig};
use anyhow::Result;
use async_trait::async_trait;
use std::path::Path;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

/// Progress callback invoked incrementally with newly transferred byte delta.
pub type ProgressCallback = Arc<dyn Fn(u64) + Send + Sync>;

#[derive(Debug, Clone)]
pub struct UploadOutcome {
    pub bytes_written: u64,
    pub verified: bool,
}

/// Normalize a user-entered host string (strips smb://, ftp://, ftps://, http://, \\, trailing paths)
/// and extracts an embedded `:port` if present.
pub fn parse_clean_host_port(raw_host: &str, fallback_port: u16) -> (String, u16) {
    let mut s = raw_host.trim().to_string();
    for prefix in ["smb://", "SMB://", "ftp://", "FTP://", "ftps://", "FTPS://", "http://", "https://"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.to_string();
            break;
        }
    }
    s = s.trim_start_matches('\\').trim_start_matches('/').to_string();
    // Drop optional user@ prefix if pasted from URI
    if let Some((_, after_at)) = s.rsplit_once('@') {
        s = after_at.to_string();
    }
    // Drop anything after first slash or backslash (path/share suffix)
    if let Some((before_slash, _)) = s.split_once('/') {
        s = before_slash.to_string();
    }
    if let Some((before_bslash, _)) = s.split_once('\\') {
        s = before_bslash.to_string();
    }
    s = s.trim().to_string();

    // Handle [IPv6]:port or host:port
    if s.starts_with('[') {
        if let Some((addr, port_str)) = s.rsplit_once("]:") {
            if let Ok(p) = port_str.parse::<u16>() {
                return (format!("{addr}]"), p);
            }
        }
        return (s, fallback_port);
    }

    if let Some((host_part, port_str)) = s.rsplit_once(':') {
        if !host_part.contains(':') {
            if let Ok(p) = port_str.parse::<u16>() {
                return (host_part.trim().to_string(), p);
            }
        }
    }

    (s, fallback_port)
}

pub fn parent_of_rel_path(rel: &str) -> Option<String> {
    let clean = rel.trim_matches('/');
    if clean.is_empty() {
        return None;
    }
    match clean.rsplit_once('/') {
        Some((parent, _)) => Some(parent.to_string()),
        None => Some(String::new()),
    }
}

#[async_trait]
pub trait StorageBackend: Send + Sync {
    /// Recommended concurrent file transfers for this backend (e.g., 3 for SMB/WebDAV, 1 for FTP/CloudMount).
    fn recommended_concurrency(&self) -> usize {
        1
    }

    /// Test connectivity / mount health and return latency + diagnostic details.
    async fn test_connection(&self) -> Result<ConnectionTestResult>;

    /// Browse subdirectories at `browse_path` (relative to server/mount root) so users can visually pick folders.
    async fn browse_directories(&self, browse_path: &str) -> Result<RemoteBrowseResult>;

    /// Create a new folder at `browse_path` (relative to server/mount root) from the directory browser.
    async fn create_browse_dir(&self, browse_path: &str) -> Result<()>;

    /// Ensure relative directory (forward-slash separated) exists under the configured target root.
    async fn ensure_dir(&self, rel_dir: &str) -> Result<()>;

    /// Check whether a file already exists on the destination (optionally matching size).
    async fn file_exists(&self, rel_path: &str, expected_size: u64) -> Result<bool>;

    /// Upload/copy a local file to `rel_dest_path` (relative to the target's configured base root).
    async fn upload_file(
        &self,
        local_path: &Path,
        rel_dest_path: &str,
        mtime_secs: i64,
        verify_checksum: bool,
        progress_cb: ProgressCallback,
        cancel_token: CancellationToken,
    ) -> Result<UploadOutcome>;
}

/// Build a concrete `StorageBackend` from a `StorageTarget`.
pub fn build_backend(target: &StorageTarget) -> Result<Box<dyn StorageBackend>> {
    match &target.config {
        TargetConfig::Local { base_path, .. } => Ok(Box::new(local::LocalBackend::new_local(
            base_path.clone(),
        ))),
        TargetConfig::CloudMount {
            provider,
            mount_root,
            sub_path,
            verify_mount_health,
            direct_write,
        } => Ok(Box::new(local::LocalBackend::new_cloud_mount(
            provider.clone(),
            mount_root.clone(),
            sub_path.clone(),
            *verify_mount_health,
            *direct_write,
        ))),
        TargetConfig::Smb {
            vendor,
            host,
            port,
            share,
            sub_path,
            username,
            password,
            ..
        } => Ok(Box::new(smb::SmbBackend::new(
            vendor.clone(),
            host.clone(),
            *port,
            share.clone(),
            sub_path.clone(),
            username.clone(),
            password.clone(),
        ))),
        TargetConfig::Ftp {
            host,
            port,
            base_path,
            username,
            password,
            use_tls,
            passive_mode,
            accept_invalid_certs,
        } => Ok(Box::new(ftp::FtpBackend::new(
            host.clone(),
            *port,
            base_path.clone(),
            username.clone(),
            password.clone(),
            *use_tls,
            *passive_mode,
            *accept_invalid_certs,
        ))),
        TargetConfig::WebDav {
            endpoint,
            sub_path,
            username,
            password,
            accept_invalid_certs,
        } => Ok(Box::new(webdav::WebDavBackend::new(
            endpoint.clone(),
            sub_path.clone(),
            username.clone(),
            password.clone(),
            *accept_invalid_certs,
        )?)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_pasted_smb_and_ftp_hosts() {
        assert_eq!(
            parse_clean_host_port("smb://192.168.1.88/Photos", 445),
            ("192.168.1.88".to_string(), 445)
        );
        assert_eq!(
            parse_clean_host_port(r"\\192.168.1.88\Photos", 445),
            ("192.168.1.88".to_string(), 445)
        );
        assert_eq!(
            parse_clean_host_port("ftp://user@nas.local:2121/Backup", 21),
            ("nas.local".to_string(), 2121)
        );
    }
}
