use crate::models::{
    CardVolume, CustomSourceEntry, StorageTarget, TargetConfig, TargetRuntimeStatus,
};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

/// Known camera folder signatures inside a card root.
const KNOWN_CAMERA_ROOTS: &[&str] = &[
    "DCIM",
    "PRIVATE/M4ROOT/CLIP",
    "PRIVATE/M4ROOT/SUB",
    "PRIVATE/AVCHD/BDMV/STREAM",
    "MP_ROOT",
    "Camera01",
    "MISC",
];

/// Identify camera brand and media roots from the directory layout of a volume.
pub fn inspect_camera_signature(root: &Path) -> (String, u8, Vec<String>) {
    let mut found_roots = Vec::new();
    let mut score: u8 = 0;
    let mut brand: Option<&'static str> = None;

    for rel in KNOWN_CAMERA_ROOTS {
        let candidate = root.join(rel);
        if candidate.is_dir() {
            found_roots.push((*rel).to_string());
            if *rel == "DCIM" {
                score = score.saturating_add(55);
            } else if rel.starts_with("PRIVATE/M4ROOT") {
                score = score.saturating_add(40);
                brand.get_or_insert("Sony α / XAVC");
            } else if rel.starts_with("PRIVATE/AVCHD") {
                score = score.saturating_add(30);
            } else if *rel == "Camera01" {
                score = score.saturating_add(30);
                brand.get_or_insert("Insta360");
            } else {
                score = score.saturating_add(15);
            }
        }
    }

    // Inspect DCIM subdirectories to identify camera brand accurately.
    let dcim_dir = root.join("DCIM");
    if dcim_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&dcim_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_uppercase();
                if name.contains("MSDCF") || name.contains("SONY") {
                    brand = Some("Sony α");
                    score = score.max(92);
                } else if name.contains("CANON") {
                    brand = Some("Canon EOS");
                    score = score.max(92);
                } else if name.contains("NIKON") || name.contains("NCZ_") || name.contains("NCFL") {
                    brand = Some("Nikon");
                    score = score.max(92);
                } else if name.contains("FUJI") {
                    brand = Some("Fujifilm X/GFX");
                    score = score.max(92);
                } else if name.contains("DJI_") || name.contains("100MEDIA") {
                    brand = Some("DJI");
                    score = score.max(88);
                } else if name.contains("GOPRO") {
                    brand = Some("GoPro");
                    score = score.max(90);
                } else if name.contains("LEICA") {
                    brand = Some("Leica");
                    score = score.max(92);
                } else if name.contains("RICOH") {
                    brand = Some("Ricoh GR");
                    score = score.max(92);
                } else if name.contains("PANA") {
                    brand = Some("Panasonic Lumix");
                    score = score.max(92);
                } else if name.contains("OLYMP") || name.contains("OMSYS") {
                    brand = Some("OM System / Olympus");
                    score = score.max(92);
                } else if name.contains("CAMERA01") {
                    brand = Some("Insta360");
                    score = score.max(88);
                } else if name.contains("APPLE") {
                    brand.get_or_insert("Apple / Mobile");
                    score = score.max(70);
                }
            }
        }
    }

    // Check Sony / Nikon / Canon marker files at root.
    if root.join("AVF_INFO").is_dir() || root.join("PRIVATE/SONY").is_dir() {
        brand = Some("Sony α");
        score = score.max(95);
    }
    if root.join("NIKON001.DSC").is_file() {
        brand = Some("Nikon");
        score = score.max(95);
    }

    let brand_label = brand
        .unwrap_or(if found_roots.is_empty() {
            "存储介质"
        } else {
            "通用相机卡"
        })
        .to_string();

    (brand_label, score.min(100), found_roots)
}

/// Stable deterministic card ID based on name + capacity + mount point.
pub fn compute_card_id(name: &str, total_bytes: u64, mount_path: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(name.as_bytes());
    hasher.update(b"|");
    hasher.update(total_bytes.to_le_bytes());
    hasher.update(b"|");
    hasher.update(mount_path.as_bytes());
    let digest = hex::encode(hasher.finalize());
    format!("card_{}", &digest[..12])
}

pub fn current_platform_name() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "android")]
    {
        "android"
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "android")))]
    {
        "linux"
    }
}

/// Infer the top-level external volume mount root for a given path, if it lies on a removable/external mount.
/// Examples:
/// - macOS: `/Volumes/SamsungT7/Photos/Backup` -> `Some("/Volumes/SamsungT7")`
/// - Windows: `E:\CameraBackup\2026` -> `Some("E:\\")`
/// - Linux: `/media/user/MySSD/Photos` -> `Some("/media/user/MySSD")`
pub fn infer_volume_mount_root(path: &Path) -> Option<PathBuf> {
    let s = path.to_string_lossy();

    #[cfg(target_os = "macos")]
    {
        if let Some(rest) = s.strip_prefix("/Volumes/") {
            let vol = rest.split('/').next().unwrap_or("").trim();
            if !vol.is_empty() && vol != "Macintosh HD" {
                return Some(PathBuf::from(format!("/Volumes/{vol}")));
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let bytes = s.as_bytes();
        if bytes.len() >= 2 && bytes[1] == b':' {
            let drive = s[..2].to_uppercase();
            if drive != "C:" {
                return Some(PathBuf::from(format!("{drive}\\")));
            }
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "android")))]
    {
        for prefix in ["/run/media/", "/media/", "/mnt/"] {
            if let Some(rest) = s.strip_prefix(prefix) {
                let mut parts = rest.split('/').filter(|p| !p.is_empty());
                if prefix == "/mnt/" {
                    if let Some(vol) = parts.next() {
                        return Some(PathBuf::from(format!("/mnt/{vol}")));
                    }
                } else if let (Some(user), Some(vol)) = (parts.next(), parts.next()) {
                    return Some(PathBuf::from(format!("{prefix}{user}/{vol}")));
                }
            }
        }
    }

    #[cfg(target_os = "android")]
    {
        if let Some(rest) = s.strip_prefix("/storage/") {
            let vol = rest.split('/').next().unwrap_or("").trim();
            if !vol.is_empty() && vol != "emulated" && vol != "self" {
                return Some(PathBuf::from(format!("/storage/{vol}")));
            }
        }
    }

    let _ = s;
    None
}

/// Normalize a path string for reliable prefix/equality comparisons across mounts.
fn canonical_or_clean(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// Collect all volume roots / base paths registered as Local or CloudMount storage targets.
/// Any mounted volume containing or matching one of these paths is a STORAGE DESTINATION,
/// never an SD card source to be auto-offloaded!
pub fn extract_target_excluded_paths(targets: &[StorageTarget]) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for target in targets {
        match &target.config {
            TargetConfig::Local {
                base_path,
                volume_mount_root,
                ..
            } => {
                if let Some(root) = volume_mount_root {
                    let trimmed = root.trim();
                    if !trimmed.is_empty() {
                        paths.push(canonical_or_clean(Path::new(trimmed)));
                    }
                }
                let trimmed_base = base_path.trim();
                if !trimmed_base.is_empty() {
                    let base = PathBuf::from(trimmed_base);
                    if let Some(inferred) = infer_volume_mount_root(&base) {
                        paths.push(canonical_or_clean(&inferred));
                    }
                    paths.push(canonical_or_clean(&base));
                }
            }
            TargetConfig::CloudMount { mount_root, .. } => {
                let trimmed = mount_root.trim();
                if !trimmed.is_empty() {
                    let p = PathBuf::from(trimmed);
                    if let Some(inferred) = infer_volume_mount_root(&p) {
                        paths.push(canonical_or_clean(&inferred));
                    }
                    paths.push(canonical_or_clean(&p));
                }
            }
            _ => {}
        }
    }
    paths
}

/// Check if a candidate external volume is already configured as a storage target.
pub fn is_volume_excluded_by_targets(mount_path: &Path, excluded_paths: &[PathBuf]) -> bool {
    if excluded_paths.is_empty() {
        return false;
    }
    let candidate = canonical_or_clean(mount_path);
    excluded_paths.iter().any(|target_path| {
        // Exact volume match OR target subfolder resides inside this mounted volume
        candidate == *target_path || target_path.starts_with(&candidate)
    })
}

/// Check whether a configured Local/Portable target is currently mounted/online and report space stats.
pub fn compute_target_statuses(targets: &[StorageTarget]) -> Vec<TargetRuntimeStatus> {
    #[cfg(not(target_os = "android"))]
    let disks = sysinfo::Disks::new_with_refreshed_list();

    targets
        .iter()
        .map(|target| match &target.config {
            TargetConfig::Local {
                base_path,
                is_removable_drive,
                volume_mount_root,
                ..
            } => {
                let mount_root_path = volume_mount_root
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(PathBuf::from)
                    .or_else(|| infer_volume_mount_root(Path::new(base_path.trim())));

                let check_path = mount_root_path
                    .as_deref()
                    .unwrap_or_else(|| Path::new(base_path.trim()));

                let mut online = !check_path.as_os_str().is_empty() && check_path.is_dir();

                // Guard against empty macOS `/Volumes/<name>` disconnected mount stub on root device.
                #[cfg(unix)]
                if online && *is_removable_drive {
                    use std::os::unix::fs::MetadataExt;
                    if let (Ok(m), Ok(sys)) = (fs::metadata(check_path), fs::metadata("/")) {
                        let s = check_path.to_string_lossy();
                        if m.dev() == sys.dev()
                            && (s.starts_with("/Volumes/") || s.starts_with("/mnt/"))
                        {
                            let has_entries = fs::read_dir(check_path)
                                .map(|mut rd| rd.next().is_some())
                                .unwrap_or(false);
                            if !has_entries {
                                online = false;
                            }
                        }
                    }
                }

                #[allow(unused_mut)]
                let mut total_bytes = 0u64;
                #[allow(unused_mut)]
                let mut available_bytes = 0u64;

                #[cfg(not(target_os = "android"))]
                if online {
                    let canon_check = canonical_or_clean(check_path);
                    for disk in disks.list() {
                        let mp = canonical_or_clean(disk.mount_point());
                        if canon_check == mp || canon_check.starts_with(&mp) {
                            if mp.as_os_str().len() > 1 || total_bytes == 0 {
                                total_bytes = disk.total_space();
                                available_bytes = disk.available_space();
                            }
                        }
                    }
                }

                TargetRuntimeStatus {
                    target_id: target.id.clone(),
                    is_removable_drive: *is_removable_drive,
                    online,
                    mount_root: mount_root_path.map(|p| p.to_string_lossy().to_string()),
                    total_bytes,
                    available_bytes,
                }
            }
            TargetConfig::CloudMount { mount_root, .. } => {
                let p = Path::new(mount_root.trim());
                let online = !mount_root.trim().is_empty() && p.is_dir();
                TargetRuntimeStatus {
                    target_id: target.id.clone(),
                    is_removable_drive: false,
                    online,
                    mount_root: Some(mount_root.clone()),
                    total_bytes: 0,
                    available_bytes: 0,
                }
            }
            // Network targets (SMB / FTP / WebDAV) are treated as available on demand.
            _ => TargetRuntimeStatus {
                target_id: target.id.clone(),
                is_removable_drive: false,
                online: true,
                mount_root: None,
                total_bytes: 0,
                available_bytes: 0,
            },
        })
        .collect()
}

/// Detect all attached camera SD cards, removable volumes, and user-added custom sources,
/// excluding any volumes that have been registered as storage targets.
pub fn detect_cards(
    detect_all_removable: bool,
    custom_sources: &[CustomSourceEntry],
    targets: &[StorageTarget],
) -> Vec<CardVolume> {
    let excluded = extract_target_excluded_paths(targets);
    let mut cards = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();

    #[cfg(not(target_os = "android"))]
    {
        collect_desktop_volumes(detect_all_removable, &excluded, &mut cards, &mut seen_paths);
    }

    #[cfg(target_os = "android")]
    {
        collect_android_volumes(detect_all_removable, &excluded, &mut cards, &mut seen_paths);
    }

    // Append user-registered custom / manual source folders (also used for Android SAF / simulated cards).
    for src in custom_sources {
        let p = PathBuf::from(&src.path);
        if !p.exists() && !src.path.starts_with("content://") {
            continue;
        }
        if p.is_dir() && is_volume_excluded_by_targets(&p, &excluded) {
            continue;
        }
        let canonical = p
            .canonicalize()
            .map(|c| c.to_string_lossy().to_string())
            .unwrap_or_else(|_| src.path.clone());
        if seen_paths.contains(&canonical) {
            continue;
        }
        seen_paths.insert(canonical.clone());

        let (brand, mut confidence, roots) = if p.is_dir() {
            inspect_camera_signature(&p)
        } else {
            ("Android SAF 目录".to_string(), 80, vec![])
        };
        if confidence == 0 {
            confidence = 50;
        }

        cards.push(CardVolume {
            id: src.id.clone(),
            name: src.name.clone(),
            mount_path: src.path.clone(),
            camera_brand: brand,
            confidence,
            is_removable: false,
            is_manual: true,
            total_bytes: 0,
            available_bytes: 0,
            file_system: if src.path.starts_with("content://") {
                "Android SAF".to_string()
            } else {
                "Folder".to_string()
            },
            media_roots: roots,
            estimated_files: None,
            estimated_bytes: None,
            platform: current_platform_name().to_string(),
        });
    }

    // Sort highest camera confidence first, then removable first, then alphabetically.
    cards.sort_by(|a, b| {
        b.confidence
            .cmp(&a.confidence)
            .then(b.is_removable.cmp(&a.is_removable))
            .then(a.name.cmp(&b.name))
    });

    cards
}

#[cfg(not(target_os = "android"))]
fn collect_desktop_volumes(
    detect_all_removable: bool,
    excluded_targets: &[PathBuf],
    cards: &mut Vec<CardVolume>,
    seen_paths: &mut HashSet<String>,
) {
    use sysinfo::Disks;

    let disks = Disks::new_with_refreshed_list();
    for disk in disks.list() {
        let mount_path = disk.mount_point().to_path_buf();
        let mount_str = mount_path.to_string_lossy().to_string();

        if is_system_mount(&mount_str) {
            continue;
        }

        let is_removable = disk.is_removable() || looks_like_external_mount(&mount_str);
        if !is_removable {
            continue;
        }

        // Skip any volume already configured as a storage destination (e.g. portable SSD/HDD).
        if is_volume_excluded_by_targets(&mount_path, excluded_targets) {
            continue;
        }

        let (camera_brand, confidence, media_roots) = inspect_camera_signature(&mount_path);
        if confidence < 30 && !detect_all_removable {
            continue;
        }

        let canonical = mount_path
            .canonicalize()
            .map(|c| c.to_string_lossy().to_string())
            .unwrap_or_else(|_| mount_str.clone());
        if !seen_paths.insert(canonical) {
            continue;
        }

        let raw_name = disk.name().to_string_lossy().trim().to_string();
        let name = if raw_name.is_empty() {
            mount_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| mount_str.clone())
        } else {
            raw_name
        };

        let total_bytes = disk.total_space();
        let available_bytes = disk.available_space();
        let fs_name = disk.file_system().to_string_lossy().to_string();

        cards.push(CardVolume {
            id: compute_card_id(&name, total_bytes, &mount_str),
            name,
            mount_path: mount_str,
            camera_brand,
            confidence: if confidence == 0 { 25 } else { confidence },
            is_removable: true,
            is_manual: false,
            total_bytes,
            available_bytes,
            file_system: fs_name,
            media_roots,
            estimated_files: None,
            estimated_bytes: None,
            platform: current_platform_name().to_string(),
        });
    }

    // Extra macOS sweep of /Volumes in case a card reader volume wasn't reported by sysinfo yet.
    #[cfg(target_os = "macos")]
    {
        if let Ok(entries) = fs::read_dir("/Volumes") {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                if let Ok(target) = fs::read_link(&path) {
                    if target == Path::new("/") {
                        continue;
                    }
                }
                let mount_str = path.to_string_lossy().to_string();
                if is_system_mount(&mount_str) {
                    continue;
                }
                if is_volume_excluded_by_targets(&path, excluded_targets) {
                    continue;
                }
                let canonical = path
                    .canonicalize()
                    .map(|c| c.to_string_lossy().to_string())
                    .unwrap_or_else(|_| mount_str.clone());
                if seen_paths.contains(&canonical) {
                    continue;
                }
                let (camera_brand, confidence, media_roots) = inspect_camera_signature(&path);
                if confidence < 30 && !detect_all_removable {
                    continue;
                }
                seen_paths.insert(canonical);
                let name = path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "SD Card".to_string());
                cards.push(CardVolume {
                    id: compute_card_id(&name, 0, &mount_str),
                    name,
                    mount_path: mount_str,
                    camera_brand,
                    confidence: if confidence == 0 { 25 } else { confidence },
                    is_removable: true,
                    is_manual: false,
                    total_bytes: 0,
                    available_bytes: 0,
                    file_system: "External".to_string(),
                    media_roots,
                    estimated_files: None,
                    estimated_bytes: None,
                    platform: "macos".to_string(),
                });
            }
        }
    }
}

#[cfg(target_os = "android")]
fn collect_android_volumes(
    detect_all_removable: bool,
    excluded_targets: &[PathBuf],
    cards: &mut Vec<CardVolume>,
    seen_paths: &mut HashSet<String>,
) {
    let storage_root = Path::new("/storage");
    if let Ok(entries) = fs::read_dir(storage_root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name == "emulated" || name == "self" || name.starts_with('.') {
                continue;
            }
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            if is_volume_excluded_by_targets(&path, excluded_targets) {
                continue;
            }
            let mount_str = path.to_string_lossy().to_string();
            if !seen_paths.insert(mount_str.clone()) {
                continue;
            }
            let (camera_brand, confidence, media_roots) = inspect_camera_signature(&path);
            if confidence < 30 && !detect_all_removable && fs::read_dir(&path).is_err() {
                continue;
            }
            cards.push(CardVolume {
                id: compute_card_id(&name, 0, &mount_str),
                name: format!("SD/OTG ({name})"),
                mount_path: mount_str,
                camera_brand,
                confidence: if confidence == 0 { 40 } else { confidence },
                is_removable: true,
                is_manual: false,
                total_bytes: 0,
                available_bytes: 0,
                file_system: "exFAT/FAT32".to_string(),
                media_roots,
                estimated_files: None,
                estimated_bytes: None,
                platform: "android".to_string(),
            });
        }
    }
}

#[cfg(not(target_os = "android"))]
fn is_system_mount(mount: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        mount == "/"
            || mount.starts_with("/System")
            || mount.starts_with("/private")
            || mount.starts_with("/dev")
            || mount.contains("Time Machine")
            || mount.contains("com.apple.")
            || mount.ends_with("/Macintosh HD")
            || mount.ends_with("/Recovery")
            || mount.ends_with("/Preboot")
            || mount.ends_with("/VM")
    }
    #[cfg(target_os = "windows")]
    {
        let upper = mount.to_uppercase();
        upper == "C:\\" || upper == "C:"
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        mount == "/"
            || mount.starts_with("/boot")
            || mount.starts_with("/proc")
            || mount.starts_with("/sys")
            || mount.starts_with("/dev")
            || mount.starts_with("/snap")
            || mount.starts_with("/var")
    }
}

#[cfg(not(target_os = "android"))]
fn looks_like_external_mount(mount: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        mount.starts_with("/Volumes/")
    }
    #[cfg(target_os = "windows")]
    {
        let upper = mount.to_uppercase();
        upper.len() >= 2 && upper.as_bytes()[1] == b':' && !upper.starts_with("C:")
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        mount.starts_with("/media/") || mount.starts_with("/run/media/") || mount.starts_with("/mnt/")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn recognizes_sony_sd_card_structure() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("DCIM/100MSDCF")).unwrap();
        fs::create_dir_all(dir.path().join("PRIVATE/M4ROOT/CLIP")).unwrap();

        let (brand, score, roots) = inspect_camera_signature(dir.path());
        assert!(brand.contains("Sony"));
        assert!(score >= 90);
        assert!(roots.contains(&"DCIM".to_string()));
        assert!(roots.contains(&"PRIVATE/M4ROOT/CLIP".to_string()));
    }

    #[test]
    fn recognizes_fujifilm_sd_card() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("DCIM/101_FUJI")).unwrap();
        let (brand, score, _) = inspect_camera_signature(dir.path());
        assert!(brand.contains("Fujifilm"));
        assert!(score >= 90);
    }

    #[test]
    fn excludes_registered_portable_drive_and_restores_when_unset() {
        let ssd_root = tempdir().unwrap();
        let backup_sub = ssd_root.path().join("CameraBackup");
        fs::create_dir_all(&backup_sub).unwrap();

        let target = StorageTarget {
            id: "tgt_ssd".to_string(),
            name: "Samsung T7".to_string(),
            enabled: true,
            config: TargetConfig::Local {
                base_path: backup_sub.to_string_lossy().to_string(),
                is_removable_drive: true,
                volume_mount_root: Some(ssd_root.path().to_string_lossy().to_string()),
                volume_name: Some("SamsungT7".to_string()),
            },
            last_dest_subpath: None,
            last_sync_at: None,
            total_synced_files: 0,
            total_synced_bytes: 0,
        };

        let excluded = extract_target_excluded_paths(&[target]);
        assert!(is_volume_excluded_by_targets(ssd_root.path(), &excluded));

        // Once cancelled/removed from targets, the drive is no longer excluded!
        let empty_excluded = extract_target_excluded_paths(&[]);
        assert!(!is_volume_excluded_by_targets(ssd_root.path(), &empty_excluded));
    }
}
