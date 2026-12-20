use crate::models::{MediaKind, OrganizerPreviewItem, OrganizerRule};

/// Sanitize a single path segment so it is safe on macOS, Windows, Linux, SMB, FTP, and WebDAV.
pub fn sanitize_segment(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "Unknown".to_string();
    }
    let mut out = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        match ch {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => out.push('_'),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    // Collapse repeated spaces/underscores and strip trailing dots/spaces (Windows SMB rule).
    let collapsed = out
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("_")
        .trim_matches(|c| c == '.' || c == '_' || c == ' ')
        .to_string();
    if collapsed.is_empty() || collapsed == "." || collapsed == ".." {
        "Unknown".to_string()
    } else {
        collapsed
    }
}

/// Normalize a relative path to forward slashes with no leading slash or `..` segments.
pub fn normalize_rel_path(path: &str) -> String {
    path.replace('\\', "/")
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
        .map(sanitize_segment)
        .collect::<Vec<_>>()
        .join("/")
}

/// Folder name for a media category according to the organizer rule.
pub fn folder_for_kind(rule: &OrganizerRule, kind: MediaKind) -> String {
    let raw = match kind {
        MediaKind::Raw => &rule.raw_folder,
        MediaKind::Jpg => &rule.jpg_folder,
        MediaKind::Video => &rule.video_folder,
        MediaKind::Sidecar => &rule.sidecar_folder,
    };
    if raw.trim().is_empty() {
        kind.default_folder_name().to_string()
    } else {
        sanitize_segment(raw)
    }
}

/// Resolve the relative destination directory (without filename) for a media file.
pub fn resolve_dest_dir(
    rule: &OrganizerRule,
    year: &str,
    month: &str,
    day: &str,
    camera_model: Option<&str>,
    kind: MediaKind,
    card_name: &str,
    extension: &str,
) -> String {
    let date = format!("{year}-{month}-{day}");
    let camera = camera_model
        .map(sanitize_segment)
        .filter(|s| !s.is_empty() && s != "Unknown")
        .unwrap_or_else(|| sanitize_segment(&rule.unknown_camera_label));
    let type_folder = folder_for_kind(rule, kind);
    let card = sanitize_segment(card_name);
    let ext = sanitize_segment(&extension.to_uppercase());

    let template = if rule.path_template.trim().is_empty() {
        "{year}/{date}/{type}"
    } else {
        rule.path_template.as_str()
    };

    let replaced = template
        .replace("{year}", year)
        .replace("{month}", month)
        .replace("{day}", day)
        .replace("{date}", &date)
        .replace("{camera}", &camera)
        .replace("{type}", &type_folder)
        .replace("{card}", &card)
        .replace("{ext}", &ext);

    normalize_rel_path(&replaced)
}

/// Resolve full relative destination path including sanitized filename.
pub fn resolve_dest_path(
    rule: &OrganizerRule,
    year: &str,
    month: &str,
    day: &str,
    camera_model: Option<&str>,
    kind: MediaKind,
    card_name: &str,
    file_name: &str,
    extension: &str,
) -> String {
    let dir = resolve_dest_dir(rule, year, month, day, camera_model, kind, card_name, extension);
    let safe_name = sanitize_segment(file_name);
    if dir.is_empty() {
        safe_name
    } else {
        format!("{dir}/{safe_name}")
    }
}

/// Generate a collision-free filename by inserting `_1`, `_2`, etc. before extension.
pub fn suffixed_rel_path(rel_path: &str, index: usize) -> String {
    let normalized = rel_path.replace('\\', "/");
    let (dir, name) = match normalized.rsplit_once('/') {
        Some((d, n)) => (Some(d), n),
        None => (None, normalized.as_str()),
    };
    let renamed = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => format!("{stem}_{index}.{ext}"),
        _ => format!("{name}_{index}"),
    };
    match dir {
        Some(d) => format!("{d}/{renamed}"),
        None => renamed,
    }
}

/// Return representative preview rows so the user can inspect how a template organizes files.
pub fn preview_organizer_rule(rule: &OrganizerRule, card_name: &str) -> Vec<OrganizerPreviewItem> {
    let samples = vec![
        ("DSC04821.ARW", "ARW", MediaKind::Raw, Some("ILCE-7M4"), "2026", "12", "20"),
        ("DSC04821.JPG", "JPG", MediaKind::Jpg, Some("ILCE-7M4"), "2026", "12", "20"),
        ("C0018.MP4", "MP4", MediaKind::Video, Some("ILCE-7M4"), "2026", "12", "20"),
        ("C0018M01.XML", "XML", MediaKind::Sidecar, Some("ILCE-7M4"), "2026", "12", "20"),
        ("DJI_0392.DNG", "DNG", MediaKind::Raw, Some("FC8482"), "2026", "12", "20"),
    ];

    samples
        .into_iter()
        .map(|(name, ext, kind, cam, y, m, d)| {
            let effective_kind = if kind == MediaKind::Sidecar && rule.colocate_sidecars {
                MediaKind::Video
            } else {
                kind
            };
            let resolved_path =
                resolve_dest_path(rule, y, m, d, cam, effective_kind, card_name, name, ext);
            OrganizerPreviewItem {
                sample_name: name.to_string(),
                kind,
                camera: cam.unwrap_or(&rule.unknown_camera_label).to_string(),
                captured_date: format!("{y}-{m}-{d}"),
                resolved_path,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_default_date_type_template() {
        let rule = OrganizerRule::default();
        let path = resolve_dest_path(
            &rule,
            "2026",
            "12",
            "20",
            Some("ILCE-7M4"),
            MediaKind::Raw,
            "SONY_SD",
            "DSC01234.ARW",
            "ARW",
        );
        assert_eq!(path, "2026/2026-12-20/RAW/DSC01234.ARW");
    }

    #[test]
    fn sanitizes_camera_and_prevents_traversal() {
        let mut rule = OrganizerRule::default();
        rule.path_template = "../{year}/{camera}/{type}".to_string();
        let path = resolve_dest_path(
            &rule,
            "2026",
            "08",
            "05",
            Some("Canon EOS R5: Mark II/Pro"),
            MediaKind::Jpg,
            "CARD",
            "IMG_0001.JPG",
            "JPG",
        );
        assert_eq!(path, "2026/Canon_EOS_R5__Mark_II_Pro/JPG/IMG_0001.JPG");
    }

    #[test]
    fn suffixes_filenames_cleanly() {
        assert_eq!(
            suffixed_rel_path("2026/2026-12-20/RAW/DSC0001.ARW", 2),
            "2026/2026-12-20/RAW/DSC0001_2.ARW"
        );
    }
}
