use crate::models::{OpenTargetResult, StorageTarget, TargetConfig};
use crate::organizer::normalize_rel_path;
use anyhow::Result;
use std::path::PathBuf;

/// Compute the target display URI/path and open it using the native platform shell / file manager.
pub fn open_target_destination(
    target: &StorageTarget,
    subpath: Option<&str>,
) -> Result<OpenTargetResult> {
    let sub = subpath
        .map(normalize_rel_path)
        .filter(|s| !s.is_empty())
        .or_else(|| target.last_dest_subpath.clone());

    match &target.config {
        TargetConfig::Local { base_path, .. } => {
            let mut full = PathBuf::from(base_path.trim());
            if let Some(s) = &sub {
                let candidate = full.join(s);
                if candidate.exists() {
                    full = candidate;
                }
            }
            let loc = full.to_string_lossy().to_string();
            open_local_path(&loc)
        }
        TargetConfig::CloudMount {
            mount_root,
            sub_path,
            ..
        } => {
            let mut full = PathBuf::from(mount_root.trim());
            let base_sub = normalize_rel_path(sub_path);
            if !base_sub.is_empty() {
                full = full.join(base_sub);
            }
            if let Some(s) = &sub {
                let candidate = full.join(s);
                if candidate.exists() {
                    full = candidate;
                }
            }
            let loc = full.to_string_lossy().to_string();
            open_local_path(&loc)
        }
        TargetConfig::Smb {
            host,
            share,
            sub_path,
            username,
            local_mount_hint,
            ..
        } => {
            // If user provided a local mount hint and it currently exists, open it directly!
            if let Some(hint) = local_mount_hint {
                let trimmed = hint.trim();
                if !trimmed.is_empty() {
                    let mut p = PathBuf::from(trimmed);
                    if let Some(s) = &sub {
                        let cand = p.join(s);
                        if cand.exists() {
                            p = cand;
                        }
                    }
                    if p.exists() {
                        return open_local_path(&p.to_string_lossy());
                    }
                }
            }

            let combined = join_remote_path(sub_path, sub.as_deref());

            #[cfg(target_os = "windows")]
            {
                let unc = if combined.is_empty() {
                    format!(r"\\{}\{}", host.trim(), share.trim())
                } else {
                    format!(
                        r"\\{}\{}\{}",
                        host.trim(),
                        share.trim(),
                        combined.replace('/', r"\")
                    )
                };
                return open_with_system(&unc, "Windows Explorer UNC");
            }

            #[cfg(target_os = "macos")]
            {
                let user_prefix = if username.trim().is_empty() {
                    String::new()
                } else {
                    format!("{}@", urlencoding::encode(username.trim()))
                };
                let encoded_path = encode_uri_segments(&combined);
                let uri = if encoded_path.is_empty() {
                    format!(
                        "smb://{}{}/{}",
                        user_prefix,
                        host.trim(),
                        urlencoding::encode(share.trim())
                    )
                } else {
                    format!(
                        "smb://{}{}/{}/{}",
                        user_prefix,
                        host.trim(),
                        urlencoding::encode(share.trim()),
                        encoded_path
                    )
                };
                return open_with_system(&uri, "macOS Finder SMB");
            }

            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            {
                let uri = if combined.is_empty() {
                    format!("smb://{}/{}", host.trim(), share.trim())
                } else {
                    format!("smb://{}/{}/{}", host.trim(), share.trim(), combined)
                };
                #[cfg(target_os = "android")]
                {
                    let _ = username;
                    return Ok(OpenTargetResult {
                        opened: false,
                        display_location: uri,
                        method: "Android SMB URI".to_string(),
                        message: "已生成 SMB 地址，请在安卓文件管理器（如系统文件 / CX 文件管理器 / 飞牛 App）中打开".to_string(),
                    });
                }
                #[cfg(not(target_os = "android"))]
                {
                    let _ = username;
                    return open_with_system(&uri, "xdg-open SMB");
                }
            }
        }
        TargetConfig::Ftp {
            host,
            port,
            base_path,
            use_tls,
            ..
        } => {
            let scheme = if *use_tls { "ftps" } else { "ftp" };
            let combined = join_remote_path(base_path, sub.as_deref());
            let uri = if combined.is_empty() {
                format!("{scheme}://{}:{port}/", host.trim())
            } else {
                format!("{scheme}://{}:{port}/{}/", host.trim(), combined)
            };
            open_remote_uri(&uri, "FTP URI")
        }
        TargetConfig::WebDav {
            endpoint, sub_path, ..
        } => {
            let combined = join_remote_path(sub_path, sub.as_deref());
            let base = endpoint.trim().trim_end_matches('/');
            let uri = if combined.is_empty() {
                format!("{base}/")
            } else {
                format!("{base}/{}/", encode_uri_segments(&combined))
            };
            open_remote_uri(&uri, "WebDAV URL")
        }
    }
}

fn join_remote_path(base: &str, extra: Option<&str>) -> String {
    let b = normalize_rel_path(base);
    let e = extra.map(normalize_rel_path).unwrap_or_default();
    match (b.is_empty(), e.is_empty()) {
        (true, true) => String::new(),
        (false, true) => b,
        (true, false) => e,
        (false, false) => format!("{b}/{e}"),
    }
}

fn encode_uri_segments(path: &str) -> String {
    if path.is_empty() {
        return String::new();
    }
    path.split('/')
        .map(|s| urlencoding::encode(s).into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

fn open_local_path(path: &str) -> Result<OpenTargetResult> {
    if !PathBuf::from(path).exists() {
        return Ok(OpenTargetResult {
            opened: false,
            display_location: path.to_string(),
            method: "local".to_string(),
            message: format!("目标文件夹暂不存在：{}", path),
        });
    }
    #[cfg(target_os = "android")]
    {
        return Ok(OpenTargetResult {
            opened: false,
            display_location: path.to_string(),
            method: "Android Local Path".to_string(),
            message: format!("目标路径：{}（请在安卓系统文件管理器中查看）", path),
        });
    }
    #[cfg(not(target_os = "android"))]
    open_with_system(path, "System File Manager")
}

fn open_remote_uri(uri: &str, method: &str) -> Result<OpenTargetResult> {
    #[cfg(target_os = "android")]
    {
        return Ok(OpenTargetResult {
            opened: false,
            display_location: uri.to_string(),
            method: method.to_string(),
            message: "已返回远程存储地址，请使用浏览器或 NAS / 文件管理 App 打开".to_string(),
        });
    }
    #[cfg(not(target_os = "android"))]
    open_with_system(uri, method)
}

#[cfg(not(target_os = "android"))]
fn open_with_system(target: &str, method: &str) -> Result<OpenTargetResult> {
    use std::process::Command;

    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(target).status();

    #[cfg(target_os = "windows")]
    let status = Command::new("explorer.exe").arg(target).status();

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let status = Command::new("xdg-open").arg(target).status();

    match status {
        Ok(s) if s.success() => Ok(OpenTargetResult {
            opened: true,
            display_location: target.to_string(),
            method: method.to_string(),
            message: format!("已打开目标位置：{}", target),
        }),
        Ok(s) => Ok(OpenTargetResult {
            opened: false,
            display_location: target.to_string(),
            method: method.to_string(),
            message: format!("调用系统打开命令返回状态 {:?}，路径：{}", s.code(), target),
        }),
        Err(err) => Ok(OpenTargetResult {
            opened: false,
            display_location: target.to_string(),
            method: method.to_string(),
            message: format!("无法启动系统文件管理器：{}", err),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_and_encodes_remote_paths() {
        assert_eq!(
            join_remote_path("/CameraBackup/", Some("2026/2026-12-20/RAW")),
            "CameraBackup/2026/2026-12-20/RAW"
        );
        assert_eq!(
            encode_uri_segments("摄影 原片/2026-12-20"),
            "%E6%91%84%E5%BD%B1%20%E5%8E%9F%E7%89%87/2026-12-20"
        );
    }
}
