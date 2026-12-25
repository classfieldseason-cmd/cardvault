use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Category of a camera media file discovered on an SD card.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum MediaKind {
    Raw,
    Jpg,
    Video,
    Sidecar,
}

impl MediaKind {
    pub fn default_folder_name(&self) -> &'static str {
        match self {
            MediaKind::Raw => "RAW",
            MediaKind::Jpg => "JPG",
            MediaKind::Video => "VIDEO",
            MediaKind::Sidecar => "SIDECAR",
        }
    }
}

/// A detected SD card, removable drive, Android SAF volume, or user-added custom source.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardVolume {
    /// Stable identifier derived from volume name/capacity/mount path.
    pub id: String,
    /// Human-readable label (volume name or folder name).
    pub name: String,
    /// Filesystem root path (or Android SAF tree URI).
    pub mount_path: String,
    /// Detected camera brand/system (e.g. "Sony α / XAVC", "Canon EOS", "Nikon Z").
    pub camera_brand: String,
    /// Confidence score (0..=100) indicating how likely this is a camera SD card.
    pub confidence: u8,
    /// Whether this volume is a removable disk / SD card vs custom source folder.
    pub is_removable: bool,
    /// Whether this volume was added manually by the user (or demo simulator).
    pub is_manual: bool,
    /// Total capacity in bytes (0 if unknown).
    pub total_bytes: u64,
    /// Available space in bytes (0 if unknown).
    pub available_bytes: u64,
    /// Filesystem format (e.g. exFAT, FAT32, APFS, SAF).
    pub file_system: String,
    /// Detected media root subdirectories relative to mount_path (e.g. ["DCIM", "PRIVATE/M4ROOT/CLIP"]).
    pub media_roots: Vec<String>,
    /// Quick estimated media file count (updated on scan).
    pub estimated_files: Option<usize>,
    /// Quick estimated media size in bytes (updated on scan).
    pub estimated_bytes: Option<u64>,
    /// Platform label ("macos", "windows", "android", "linux").
    pub platform: String,
}

/// Metadata for a single discovered media file on the SD card.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaFile {
    /// Absolute local path on disk.
    pub source_path: String,
    /// Path relative to the SD card root.
    pub rel_source_path: String,
    /// Original filename including extension.
    pub file_name: String,
    /// Uppercase extension without leading dot (e.g. "ARW", "JPG", "MP4").
    pub extension: String,
    /// Media classification.
    pub kind: MediaKind,
    /// File size in bytes.
    pub size_bytes: u64,
    /// Last modified UNIX timestamp (seconds).
    pub mtime_secs: i64,
    /// Best capture timestamp ISO-8601 (EXIF/Video creation time, or mtime fallback).
    pub captured_at: String,
    /// Year/Month/Day strings for deterministic organizing.
    pub capture_year: String,
    pub capture_month: String,
    pub capture_day: String,
    /// Camera make & model from EXIF if present.
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    /// Fast partial fingerprint (size + first 64KB + last 64KB SHA-256 hex).
    pub fingerprint: String,
    /// Relative destination path computed by the OrganizerRule.
    pub dest_rel_path: String,
    /// Whether this file has already been backed up to ALL enabled targets.
    pub already_backed_up: bool,
}

/// Scan summary returned before or during sync.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardScanResult {
    pub card: CardVolume,
    pub total_files: usize,
    pub new_files: usize,
    pub skipped_files: usize,
    pub total_bytes: u64,
    pub new_bytes: u64,
    pub raw_count: usize,
    pub jpg_count: usize,
    pub video_count: usize,
    pub sidecar_count: usize,
    pub detected_cameras: Vec<String>,
    pub date_range: Option<(String, String)>,
    pub sample_files: Vec<MediaFile>,
}

/// Conflict policy when a destination file already exists.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    SkipDuplicate,
    Rename,
    Overwrite,
}

impl Default for ConflictPolicy {
    fn default() -> Self {
        ConflictPolicy::SkipDuplicate
    }
}

/// Auto-organization rule controlling folder layout & naming.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerRule {
    /// Preset id: "date_type", "date_camera_type", "year_month_date", "camera_date", "flat_date", "custom".
    pub preset_id: String,
    /// Directory template, e.g. "{year}/{date}/{type}".
    /// Supported tokens: {year}, {month}, {day}, {date}, {camera}, {type}, {card}, {ext}
    pub path_template: String,
    /// Custom folder labels per media kind.
    pub raw_folder: String,
    pub jpg_folder: String,
    pub video_folder: String,
    pub sidecar_folder: String,
    /// Keep sidecar files (.xmp/.xml/.srt) alongside their paired parent media file.
    pub colocate_sidecars: bool,
    /// Fallback name when EXIF camera model is missing.
    pub unknown_camera_label: String,
    /// Conflict handling policy.
    pub conflict_policy: ConflictPolicy,
    /// Perform SHA-256 integrity verification after copying (local / cloud_mount).
    pub verify_checksum: bool,
    /// Include file categories.
    pub include_raw: bool,
    pub include_jpg: bool,
    pub include_video: bool,
    pub include_sidecar: bool,
}

impl Default for OrganizerRule {
    fn default() -> Self {
        Self {
            preset_id: "date_type".to_string(),
            path_template: "{year}/{date}/{type}".to_string(),
            raw_folder: "RAW".to_string(),
            jpg_folder: "JPG".to_string(),
            video_folder: "VIDEO".to_string(),
            sidecar_folder: "SIDECAR".to_string(),
            colocate_sidecars: true,
            unknown_camera_label: "Camera".to_string(),
            conflict_policy: ConflictPolicy::SkipDuplicate,
            verify_checksum: false,
            include_raw: true,
            include_jpg: true,
            include_video: true,
            include_sidecar: true,
        }
    }
}

/// Storage backend configuration variants.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TargetConfig {
    /// Local directory or external SSD / portable hard drive / already-mounted NAS share.
    Local {
        #[serde(rename = "basePath")]
        base_path: String,
        /// Marks this target as a portable/removable storage drive (e.g. external SSD/HDD).
        /// Excluded from SD card auto-backup popups, displayed directly as a storage target when connected,
        /// and prioritized ahead of NAS/last-used targets when plugged in.
        #[serde(rename = "isRemovableDrive", default)]
        is_removable_drive: bool,
        /// Mount root of the portable volume (e.g. "/Volumes/MySSD" or "E:\\").
        #[serde(rename = "volumeMountRoot", default)]
        volume_mount_root: Option<String>,
        /// Volume label for resilient identification across re-plugs.
        #[serde(rename = "volumeName", default)]
        volume_name: Option<String>,
    },
    /// Third-party mounted cloud drive (CloudDrive2, Alist, Rclone, RaiDrive, OneDrive/iCloud).
    CloudMount {
        /// Provider preset: "clouddrive2", "alist", "rclone", "raidrive", "sync_folder", "custom".
        provider: String,
        /// Mounted root path to guard (e.g. "/Volumes/CloudDrive" or "Z:\\").
        #[serde(rename = "mountRoot")]
        mount_root: String,
        /// Subdirectory inside the mount root (e.g. "CameraBackup").
        #[serde(rename = "subPath")]
        sub_path: String,
        /// Verify mount_root is an active mount point before writing (prevents filling local disk).
        #[serde(rename = "verifyMountHealth")]
        verify_mount_health: bool,
        /// Write directly instead of `.cardvault.part` temp file + rename (some cloud mounts prefer direct write).
        #[serde(rename = "directWrite")]
        direct_write: bool,
    },
    /// Pure-Rust SMB2/SMB3 NAS share (飞牛 fnOS / 群晖 Synology / QNAP / TrueNAS / Windows).
    Smb {
        /// Vendor preset hint: "fnos", "synology", "qnap", "ugreen", "generic".
        vendor: String,
        host: String,
        port: u16,
        share: String,
        #[serde(rename = "subPath")]
        sub_path: String,
        username: String,
        password: String,
        /// Optional local mount path if the user ALSO mounted this share locally (for instant Finder/Explorer opening).
        #[serde(rename = "localMountHint")]
        local_mount_hint: Option<String>,
    },
    /// Pure-Rust FTP / FTPS (Explicit TLS) server.
    Ftp {
        host: String,
        port: u16,
        #[serde(rename = "basePath")]
        base_path: String,
        username: String,
        password: String,
        #[serde(rename = "useTls")]
        use_tls: bool,
        #[serde(rename = "passiveMode")]
        passive_mode: bool,
        #[serde(rename = "acceptInvalidCerts", default = "default_true")]
        accept_invalid_certs: bool,
    },
    /// Pure-Rust WebDAV (HTTP/HTTPS) — ideal for 飞牛 fnOS / 群晖 / Alist / 坚果云 / Nextcloud.
    WebDav {
        /// Full WebDAV endpoint URL, e.g. "https://nas.local:5006/dav/Photos"
        endpoint: String,
        #[serde(rename = "subPath")]
        sub_path: String,
        username: String,
        password: String,
        #[serde(rename = "acceptInvalidCerts")]
        accept_invalid_certs: bool,
    },
}

/// A configured backup storage target.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageTarget {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub config: TargetConfig,
    /// Last organized subfolder written during a sync (used by "一键打开目标文件夹").
    pub last_dest_subpath: Option<String>,
    pub last_sync_at: Option<String>,
    pub total_synced_files: u64,
    pub total_synced_bytes: u64,
}

/// Top-level persisted application configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    /// Automatically start syncing when a camera SD card is inserted.
    pub auto_sync_on_insert: bool,
    /// Countdown seconds before auto-sync starts (gives user time to adjust targets or cancel).
    pub auto_sync_delay_secs: u64,
    /// Also include non-camera removable USB drives in card list.
    pub detect_all_removable: bool,
    /// Target IDs selected during the most recent sync (pre-checked by default next time).
    #[serde(default)]
    pub last_used_target_ids: Vec<String>,
    /// User-registered custom/manual source folders (persisted across restarts).
    pub custom_sources: Vec<CustomSourceEntry>,
    /// Configured storage destinations.
    pub targets: Vec<StorageTarget>,
    /// Organization rules.
    pub organizer: OrganizerRule,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomSourceEntry {
    pub id: String,
    pub name: String,
    pub path: String,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            auto_sync_on_insert: true,
            auto_sync_delay_secs: 10,
            detect_all_removable: false,
            last_used_target_ids: Vec::new(),
            custom_sources: Vec::new(),
            targets: Vec::new(),
            organizer: OrganizerRule::default(),
        }
    }
}

/// Sync pipeline stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncStage {
    Idle,
    Scanning,
    Organizing,
    Transferring,
    Verifying,
    Completed,
    Cancelled,
    Failed,
}

/// Live progress snapshot emitted to the frontend via Tauri events.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProgress {
    pub task_id: String,
    pub card_id: String,
    pub card_name: String,
    pub stage: SyncStage,
    pub current_target_id: Option<String>,
    pub current_target_name: Option<String>,
    pub target_index: usize,
    pub target_count: usize,
    pub total_files: usize,
    pub completed_files: usize,
    pub skipped_files: usize,
    pub failed_files: usize,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub current_file_name: Option<String>,
    pub current_dest_path: Option<String>,
    pub current_file_bytes: u64,
    pub current_file_total_bytes: u64,
    pub speed_bytes_per_sec: f64,
    pub eta_secs: Option<u64>,
    pub last_created_folder: Option<String>,
    pub message: String,
}

/// Per-file outcome log entry emitted during sync.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTransferEvent {
    pub task_id: String,
    pub target_id: String,
    pub target_name: String,
    pub file_name: String,
    pub dest_rel_path: String,
    pub kind: MediaKind,
    pub size_bytes: u64,
    /// "transferred", "skipped", "failed"
    pub status: String,
    pub error: Option<String>,
    pub timestamp: String,
}

/// Completed or cancelled sync session record persisted in history.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncHistoryRecord {
    pub id: String,
    pub card_id: String,
    pub card_name: String,
    pub camera_brand: String,
    pub target_ids: Vec<String>,
    pub target_names: Vec<String>,
    pub started_at: String,
    pub finished_at: String,
    pub status: SyncStage,
    pub total_files: usize,
    pub transferred_files: usize,
    pub skipped_files: usize,
    pub failed_files: usize,
    pub transferred_bytes: u64,
    pub avg_speed_bytes_per_sec: f64,
    #[serde(default)]
    pub transfer_duration_secs: f64,
    pub primary_target_id: Option<String>,
    pub last_dest_subpath: Option<String>,
    pub errors: Vec<String>,
}

/// Result of testing a storage target connection.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
    pub details: Option<String>,
}

/// Result of one-click opening a destination folder.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTargetResult {
    pub opened: bool,
    pub display_location: String,
    pub method: String,
    pub message: String,
}

/// Single entry in the incremental backup ledger.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntry {
    pub fingerprint: String,
    pub size_bytes: u64,
    pub dest_rel_path: String,
    pub synced_at: String,
}

/// Persisted incremental ledger: target_id -> (fingerprint -> LedgerEntry).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LedgerData {
    pub entries: HashMap<String, HashMap<String, LedgerEntry>>,
}

/// Organizer template preview item for the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerPreviewItem {
    pub sample_name: String,
    pub kind: MediaKind,
    pub camera: String,
    pub captured_date: String,
    pub resolved_path: String,
}

/// Runtime platform metadata sent to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub os: String,
    pub arch: String,
    pub is_mobile: bool,
    pub app_version: String,
    pub data_dir: String,
}

/// A folder or SMB share returned by the visual remote directory browser.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDirEntry {
    pub name: String,
    /// Path relative to the server/mount root (for SMB: "Share" or "Share/sub/dir").
    pub path: String,
    pub is_share: bool,
    pub comment: Option<String>,
}

/// Response of browsing a storage target's remote/mounted directory tree.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBrowseResult {
    pub current_path: String,
    pub parent_path: Option<String>,
    pub entries: Vec<RemoteDirEntry>,
    pub latency_ms: u64,
    pub hint: Option<String>,
}

/// Detected mounted volume (external drive, CloudDrive2/Rclone/Alist mount, or mounted SMB share).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MountedVolumeInfo {
    pub name: String,
    pub path: String,
    pub file_system: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub likely_cloud_or_nas: bool,
    #[serde(default)]
    pub is_read_only: bool,
}

/// An attached physical external hard drive / SSD that is neither a camera SD card
/// nor yet registered as a storage target (e.g. a newly plugged-in Samsung T7 SSD).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalDriveInfo {
    pub id: String,
    pub name: String,
    pub mount_path: String,
    pub file_system: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub is_read_only: bool,
    pub read_only_reason: Option<String>,
    pub likely_cloud_or_nas: bool,
}

/// Live online/offline & space telemetry for a configured storage target.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetRuntimeStatus {
    pub target_id: String,
    pub is_removable_drive: bool,
    pub online: bool,
    pub mount_root: Option<String>,
    pub total_bytes: u64,
    pub available_bytes: u64,
    #[serde(default)]
    pub is_read_only: bool,
}

fn default_true() -> bool {
    true
}
