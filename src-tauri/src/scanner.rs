use crate::metadata::extract_media_metadata;
use crate::models::{CardScanResult, CardVolume, MediaFile, MediaKind, OrganizerRule};
use crate::organizer::resolve_dest_path;
use crate::state::AppState;
use anyhow::{bail, Result};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use walkdir::WalkDir;

const PARTIAL_HASH_WINDOW: usize = 64 * 1024; // 64 KiB head + 64 KiB tail

const RAW_EXTS: &[&str] = &[
    "arw", "cr2", "cr3", "nef", "nrw", "raf", "orf", "rw2", "dng", "pef", "srw", "3fr", "iiq",
    "rwl", "gpr", "erf", "mos", "x3f",
];

const JPG_EXTS: &[&str] = &[
    "jpg", "jpeg", "heif", "heic", "hif", "tif", "tiff", "png", "webp",
];

const VIDEO_EXTS: &[&str] = &[
    "mp4", "mov", "mxf", "mts", "m2ts", "avi", "mkv", "insv", "crm", "braw", "r3d", "mpg", "mpeg",
];

const SIDECAR_EXTS: &[&str] = &["xmp", "xml", "srt", "lrf", "lrv", "thm", "pp3", "dop", "ctg"];

/// Classify a file extension into `MediaKind`, or `None` for non-media files.
pub fn classify_extension(ext_lower: &str) -> Option<MediaKind> {
    if RAW_EXTS.contains(&ext_lower) {
        Some(MediaKind::Raw)
    } else if JPG_EXTS.contains(&ext_lower) {
        Some(MediaKind::Jpg)
    } else if VIDEO_EXTS.contains(&ext_lower) {
        Some(MediaKind::Video)
    } else if SIDECAR_EXTS.contains(&ext_lower) {
        Some(MediaKind::Sidecar)
    } else {
        None
    }
}

fn should_skip_name(name: &str) -> bool {
    name.starts_with("._")
        || name == ".DS_Store"
        || name == "Thumbs.db"
        || name == ".Spotlight-V100"
        || name == ".Trashes"
        || name == ".fseventsd"
        || name == "System Volume Information"
        || name == "$RECYCLE.BIN"
}

/// Fast partial fingerprint: SHA-256(file_size || head_64KB || tail_64KB).
/// Runs in <1ms even for multi-GB 4K video clips.
pub fn compute_fast_fingerprint(path: &Path, file_size: u64) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    hasher.update(file_size.to_le_bytes());

    let mut buf = vec![0u8; PARTIAL_HASH_WINDOW];
    let head_read = file.read(&mut buf)?;
    hasher.update(&buf[..head_read]);

    if file_size > PARTIAL_HASH_WINDOW as u64 {
        let tail_offset = file_size.saturating_sub(PARTIAL_HASH_WINDOW as u64);
        file.seek(SeekFrom::Start(tail_offset))?;
        let tail_read = file.read(&mut buf)?;
        hasher.update(&buf[..tail_read]);
    }

    Ok(hex::encode(hasher.finalize())[..24].to_string())
}

/// Match sidecar basename to its parent media basename.
/// Handles standard pairs (`DSC0001.XMP` -> `DSC0001`) AND Sony video XML pairs (`C0001M01.XML` -> `C0001`).
fn sidecar_parent_stem(file_stem: &str) -> Vec<String> {
    let upper = file_stem.to_uppercase();
    let mut candidates = vec![upper.clone()];
    // Sony XAVC metadata pattern: C0001M01.XML -> C0001
    if upper.ends_with("M01") && upper.len() > 3 {
        candidates.push(upper[..upper.len() - 3].to_string());
    }
    candidates
}

fn include_kind(rule: &OrganizerRule, kind: MediaKind) -> bool {
    match kind {
        MediaKind::Raw => rule.include_raw,
        MediaKind::Jpg => rule.include_jpg,
        MediaKind::Video => rule.include_video,
        MediaKind::Sidecar => rule.include_sidecar,
    }
}

/// Scan a detected card volume and return the full organized `MediaFile` list.
pub async fn scan_card_files(
    card: &CardVolume,
    rule: &OrganizerRule,
    state: &AppState,
    enabled_target_ids: &[String],
) -> Result<Vec<MediaFile>> {
    let root = PathBuf::from(&card.mount_path);
    if !root.exists() {
        bail!("找不到存储卡路径：{}", card.mount_path);
    }

    // Decide which subdirectories to walk.
    let walk_roots: Vec<PathBuf> = if !card.media_roots.is_empty() {
        card.media_roots
            .iter()
            .map(|r| root.join(r))
            .filter(|p| p.exists())
            .collect()
    } else {
        vec![root.clone()]
    };

    let card_name = card.name.clone();
    let rule_clone = rule.clone();
    let root_clone = root.clone();

    // Perform filesystem walk, EXIF parsing & fast fingerprinting on a blocking thread pool.
    let mut media_files: Vec<MediaFile> = tokio::task::spawn_blocking(move || {
        let mut raw_entries: Vec<(PathBuf, MediaKind, String, String, u64, i64)> = Vec::new();

        for walk_root in walk_roots {
            let walker = WalkDir::new(&walk_root)
                .follow_links(false)
                .into_iter()
                .filter_entry(|e| {
                    let name = e.file_name().to_string_lossy();
                    !should_skip_name(&name)
                });

            for entry in walker.flatten() {
                if !entry.file_type().is_file() {
                    continue;
                }
                let path = entry.path().to_path_buf();
                let file_name = entry.file_name().to_string_lossy().to_string();
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                let Some(kind) = classify_extension(&ext) else {
                    continue;
                };
                if !include_kind(&rule_clone, kind) {
                    continue;
                }
                let Ok(meta) = fs::metadata(&path) else {
                    continue;
                };
                let size_bytes = meta.len();
                let mtime_secs = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);

                raw_entries.push((path, kind, file_name, ext.to_uppercase(), size_bytes, mtime_secs));
            }
        }

        // First pass: build non-sidecar media files and index parent metadata by (dir, uppercase_stem).
        let mut primary_index: HashMap<(PathBuf, String), (MediaKind, String, String, String, String, Option<String>, Option<String>)> =
            HashMap::new();
        let mut results: Vec<MediaFile> = Vec::with_capacity(raw_entries.len());
        let mut pending_sidecars = Vec::new();

        for (path, kind, file_name, ext_upper, size_bytes, mtime_secs) in raw_entries {
            if kind == MediaKind::Sidecar {
                pending_sidecars.push((path, file_name, ext_upper, size_bytes, mtime_secs));
                continue;
            }

            let extracted = extract_media_metadata(&path, mtime_secs);
            let fingerprint = compute_fast_fingerprint(&path, size_bytes)
                .unwrap_or_else(|_| format!("{file_name}_{size_bytes}_{mtime_secs}"));

            let rel_source_path = path
                .strip_prefix(&root_clone)
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|_| file_name.clone());

            let dest_rel_path = resolve_dest_path(
                &rule_clone,
                &extracted.year,
                &extracted.month,
                &extracted.day,
                extracted.camera_model.as_deref(),
                kind,
                &card_name,
                &file_name,
                &ext_upper,
            );

            if let (Some(parent_dir), Some(stem)) = (
                path.parent(),
                path.file_stem().and_then(|s| s.to_str()),
            ) {
                primary_index.entry((parent_dir.to_path_buf(), stem.to_uppercase())).or_insert((
                    kind,
                    extracted.captured_at.clone(),
                    extracted.year.clone(),
                    extracted.month.clone(),
                    extracted.day.clone(),
                    extracted.camera_make.clone(),
                    extracted.camera_model.clone(),
                ));
            }

            results.push(MediaFile {
                source_path: path.to_string_lossy().to_string(),
                rel_source_path,
                file_name,
                extension: ext_upper,
                kind,
                size_bytes,
                mtime_secs,
                captured_at: extracted.captured_at,
                capture_year: extracted.year,
                capture_month: extracted.month,
                capture_day: extracted.day,
                camera_make: extracted.camera_make,
                camera_model: extracted.camera_model,
                fingerprint,
                dest_rel_path,
                already_backed_up: false,
            });
        }

        // Second pass: resolve sidecars, inheriting parent media capture date/camera/folder when paired.
        for (path, file_name, ext_upper, size_bytes, mtime_secs) in pending_sidecars {
            let parent_dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            let matched_parent = sidecar_parent_stem(stem)
                .into_iter()
                .find_map(|cand| primary_index.get(&(parent_dir.clone(), cand)));

            let (effective_kind, captured_at, year, month, day, camera_make, camera_model) =
                if let Some((pk, cap, y, m, d, make, model)) = matched_parent {
                    let eff_kind = if rule_clone.colocate_sidecars {
                        *pk
                    } else {
                        MediaKind::Sidecar
                    };
                    (
                        eff_kind,
                        cap.clone(),
                        y.clone(),
                        m.clone(),
                        d.clone(),
                        make.clone(),
                        model.clone(),
                    )
                } else {
                    let fallback = extract_media_metadata(&path, mtime_secs);
                    (
                        MediaKind::Sidecar,
                        fallback.captured_at,
                        fallback.year,
                        fallback.month,
                        fallback.day,
                        fallback.camera_make,
                        fallback.camera_model,
                    )
                };

            let fingerprint = compute_fast_fingerprint(&path, size_bytes)
                .unwrap_or_else(|_| format!("{file_name}_{size_bytes}_{mtime_secs}"));

            let rel_source_path = path
                .strip_prefix(&root_clone)
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|_| file_name.clone());

            let dest_rel_path = resolve_dest_path(
                &rule_clone,
                &year,
                &month,
                &day,
                camera_model.as_deref(),
                effective_kind,
                &card_name,
                &file_name,
                &ext_upper,
            );

            results.push(MediaFile {
                source_path: path.to_string_lossy().to_string(),
                rel_source_path,
                file_name,
                extension: ext_upper,
                kind: MediaKind::Sidecar,
                size_bytes,
                mtime_secs,
                captured_at,
                capture_year: year,
                capture_month: month,
                capture_day: day,
                camera_make,
                camera_model,
                fingerprint,
                dest_rel_path,
                already_backed_up: false,
            });
        }

        // Deterministic sort by capture date then filename.
        results.sort_by(|a, b| {
            a.captured_at
                .cmp(&b.captured_at)
                .then(a.file_name.cmp(&b.file_name))
        });

        results
    })
    .await?;

    // Annotate incremental backup status against enabled targets in the ledger.
    if !enabled_target_ids.is_empty() {
        let ledger = state.ledger.read().await;
        for file in &mut media_files {
            file.already_backed_up = enabled_target_ids.iter().all(|tid| {
                ledger
                    .entries
                    .get(tid)
                    .and_then(|m| m.get(&file.fingerprint))
                    .is_some()
            });
        }
    }

    Ok(media_files)
}

/// Produce a compact UI scan summary for a card volume.
pub fn summarize_scan(card: CardVolume, files: &[MediaFile]) -> CardScanResult {
    let mut raw_count = 0usize;
    let mut jpg_count = 0usize;
    let mut video_count = 0usize;
    let mut sidecar_count = 0usize;
    let mut new_files = 0usize;
    let mut skipped_files = 0usize;
    let mut total_bytes = 0u64;
    let mut new_bytes = 0u64;
    let mut cameras = BTreeSet::new();
    let mut dates = BTreeSet::new();

    for f in files {
        match f.kind {
            MediaKind::Raw => raw_count += 1,
            MediaKind::Jpg => jpg_count += 1,
            MediaKind::Video => video_count += 1,
            MediaKind::Sidecar => sidecar_count += 1,
        }
        total_bytes += f.size_bytes;
        if f.already_backed_up {
            skipped_files += 1;
        } else {
            new_files += 1;
            new_bytes += f.size_bytes;
        }
        if let Some(model) = &f.camera_model {
            cameras.insert(model.clone());
        }
        dates.insert(format!("{}-{}-{}", f.capture_year, f.capture_month, f.capture_day));
    }

    let date_range = match (dates.first(), dates.last()) {
        (Some(first), Some(last)) => Some((first.clone(), last.clone())),
        _ => None,
    };

    let mut enriched_card = card;
    enriched_card.estimated_files = Some(files.len());
    enriched_card.estimated_bytes = Some(total_bytes);

    CardScanResult {
        card: enriched_card,
        total_files: files.len(),
        new_files,
        skipped_files,
        total_bytes,
        new_bytes,
        raw_count,
        jpg_count,
        video_count,
        sidecar_count,
        detected_cameras: cameras.into_iter().collect(),
        date_range,
        sample_files: files.iter().take(40).cloned().collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detector::inspect_camera_signature;
    use crate::models::LedgerEntry;
    use tempfile::tempdir;

    #[tokio::test]
    async fn scans_sony_card_pairs_sidecars_and_tracks_incremental_ledger() {
        let card_dir = tempdir().unwrap();
        let data_dir = tempdir().unwrap();

        let dcim = card_dir.path().join("DCIM/100MSDCF");
        let clip = card_dir.path().join("PRIVATE/M4ROOT/CLIP");
        fs::create_dir_all(&dcim).unwrap();
        fs::create_dir_all(&clip).unwrap();

        fs::write(dcim.join("DSC00001.ARW"), vec![1u8; 4096]).unwrap();
        fs::write(dcim.join("DSC00001.XMP"), b"<x:xmpmeta/>").unwrap();
        fs::write(dcim.join("._DSC00001.ARW"), b"appledouble").unwrap(); // must be ignored!
        fs::write(clip.join("C0001.MP4"), vec![2u8; 8192]).unwrap();
        fs::write(clip.join("C0001M01.XML"), b"<NonRealTimeMeta/>").unwrap();

        let (brand, confidence, roots) = inspect_camera_signature(card_dir.path());
        let card = CardVolume {
            id: "test_card".to_string(),
            name: "SONY_TEST".to_string(),
            mount_path: card_dir.path().to_string_lossy().to_string(),
            camera_brand: brand,
            confidence,
            is_removable: true,
            is_manual: false,
            total_bytes: 64_000_000_000,
            available_bytes: 32_000_000_000,
            file_system: "exFAT".to_string(),
            media_roots: roots,
            estimated_files: None,
            estimated_bytes: None,
            platform: "test".to_string(),
        };

        let state = AppState::load(data_dir.path().to_path_buf()).unwrap();
        let rule = OrganizerRule::default();
        let target_ids = vec!["tgt_nas".to_string()];

        let files = scan_card_files(&card, &rule, &state, &target_ids)
            .await
            .unwrap();

        // AppleDouble ._DSC00001.ARW must be skipped -> 4 real files total.
        assert_eq!(files.len(), 4);

        // Sony C0001M01.XML should be colocated into VIDEO/ alongside C0001.MP4.
        let xml = files.iter().find(|f| f.file_name == "C0001M01.XML").unwrap();
        assert!(xml.dest_rel_path.contains("/VIDEO/C0001M01.XML"));

        // DSC00001.XMP should be colocated into RAW/ alongside DSC00001.ARW.
        let xmp = files.iter().find(|f| f.file_name == "DSC00001.XMP").unwrap();
        assert!(xmp.dest_rel_path.contains("/RAW/DSC00001.XMP"));

        // Mark DSC00001.ARW as already backed up in the ledger and re-scan.
        let raw = files.iter().find(|f| f.file_name == "DSC00001.ARW").unwrap();
        state
            .record_synced_file(
                "tgt_nas",
                LedgerEntry {
                    fingerprint: raw.fingerprint.clone(),
                    size_bytes: raw.size_bytes,
                    dest_rel_path: raw.dest_rel_path.clone(),
                    synced_at: "2026-12-20T00:00:00Z".to_string(),
                },
            )
            .await;

        let rescan = scan_card_files(&card, &rule, &state, &target_ids)
            .await
            .unwrap();
        let summary = summarize_scan(card, &rescan);
        assert_eq!(summary.total_files, 4);
        assert_eq!(summary.skipped_files, 1);
        assert_eq!(summary.new_files, 3);
    }
}
