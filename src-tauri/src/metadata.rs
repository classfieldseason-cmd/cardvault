use chrono::{DateTime, Datelike, Local, NaiveDateTime, TimeZone, Utc};
use nom_exif::{ExifDateTime, ExifTag, Metadata, TrackInfoTag};
use std::path::Path;

#[derive(Debug, Clone)]
pub struct ExtractedMetadata {
    pub captured_at: String,
    pub year: String,
    pub month: String,
    pub day: String,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
}

/// Extract capture date and camera make/model from EXIF (JPEG/HEIF/RAW) or MP4/MOV video track.
/// Falls back gracefully to file modification time if metadata is absent or unreadable.
pub fn extract_media_metadata(path: &Path, fallback_mtime_secs: i64) -> ExtractedMetadata {
    let mut dt_opt: Option<NaiveDateTime> = None;
    let mut make_opt: Option<String> = None;
    let mut model_opt: Option<String> = None;

    if let Ok(meta) = nom_exif::read_metadata(path) {
        match meta {
            Metadata::Exif(exif) => {
                make_opt = exif
                    .get(ExifTag::Make)
                    .and_then(|v| v.as_str())
                    .map(clean_camera_string)
                    .filter(|s| !s.is_empty());

                model_opt = exif
                    .get(ExifTag::Model)
                    .and_then(|v| v.as_str())
                    .map(clean_camera_string)
                    .filter(|s| !s.is_empty());

                let dt_val = exif
                    .get(ExifTag::DateTimeOriginal)
                    .or_else(|| exif.get(ExifTag::CreateDate))
                    .or_else(|| exif.get(ExifTag::ModifyDate));

                if let Some(ev) = dt_val {
                    if let Some(edt) = ev.as_datetime() {
                        dt_opt = Some(exif_dt_to_naive(edt));
                    } else if let Some(s) = ev.as_str() {
                        dt_opt = parse_exif_date_str(s);
                    }
                }
            }
            Metadata::Track(track) => {
                make_opt = track
                    .get(TrackInfoTag::Make)
                    .and_then(|v| v.as_str())
                    .map(clean_camera_string)
                    .filter(|s| !s.is_empty());

                model_opt = track
                    .get(TrackInfoTag::Model)
                    .and_then(|v| v.as_str())
                    .map(clean_camera_string)
                    .filter(|s| !s.is_empty());

                if let Some(ev) = track.get(TrackInfoTag::CreateDate) {
                    if let Some(edt) = ev.as_datetime() {
                        dt_opt = Some(exif_dt_to_naive(edt));
                    } else if let Some(s) = ev.as_str() {
                        dt_opt = parse_exif_date_str(s);
                    }
                }
            }
        }
    }

    let naive = dt_opt.unwrap_or_else(|| {
        DateTime::<Utc>::from_timestamp(fallback_mtime_secs, 0)
            .map(|utc| utc.with_timezone(&Local).naive_local())
            .unwrap_or_else(|| Local::now().naive_local())
    });

    ExtractedMetadata {
        captured_at: naive.format("%Y-%m-%dT%H:%M:%S").to_string(),
        year: format!("{:04}", naive.year()),
        month: format!("{:02}", naive.month()),
        day: format!("{:02}", naive.day()),
        camera_make: make_opt,
        camera_model: model_opt,
    }
}

fn exif_dt_to_naive(edt: ExifDateTime) -> NaiveDateTime {
    match edt {
        ExifDateTime::Aware(dt) => dt.naive_local(),
        ExifDateTime::Naive(ndt) => ndt,
    }
}

fn parse_exif_date_str(raw: &str) -> Option<NaiveDateTime> {
    let trimmed = raw.trim().trim_end_matches('\0');
    for fmt in [
        "%Y:%m:%d %H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S",
    ] {
        if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            return Some(dt);
        }
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Local).naive_local());
    }
    None
}

fn clean_camera_string(raw: &str) -> String {
    raw.trim_matches(|c: char| c.is_whitespace() || c == '\0')
        .to_string()
}

pub fn unix_secs_to_iso(secs: i64) -> String {
    Local
        .timestamp_opt(secs, 0)
        .single()
        .map(|d| d.to_rfc3339())
        .unwrap_or_else(|| Local::now().to_rfc3339())
}
