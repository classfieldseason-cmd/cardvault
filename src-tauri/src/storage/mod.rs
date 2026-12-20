pub mod ftp;
pub mod local;
pub mod smb;
pub mod webdav;

use crate::models::{ConnectionTestResult, StorageTarget, TargetConfig};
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

#[async_trait]
pub trait StorageBackend: Send + Sync {
    /// Test connectivity / mount health and return latency + diagnostic details.
    async fn test_connection(&self) -> Result<ConnectionTestResult>;

    /// Ensure relative directory (forward-slash separated) exists on destination.
    async fn ensure_dir(&self, rel_dir: &str) -> Result<()>;

    /// Check whether a file already exists on the destination (optionally matching size).
    async fn file_exists(&self, rel_path: &str, expected_size: u64) -> Result<bool>;

    /// Upload/copy a local file to `rel_dest_path` (relative to the target's base root).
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
        TargetConfig::Local { base_path } => Ok(Box::new(local::LocalBackend::new_local(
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
        } => Ok(Box::new(ftp::FtpBackend::new(
            host.clone(),
            *port,
            base_path.clone(),
            username.clone(),
            password.clone(),
            *use_tls,
            *passive_mode,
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
