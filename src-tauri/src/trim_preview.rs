use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, Resource, Webview};
use tauri_plugin_shell::ShellExt;

use crate::file_version;

struct PreviewFile {
    _file: tempfile::TempPath,
}

impl Resource for PreviewFile {}

#[derive(Serialize)]
pub struct TrimPreview {
    path: PathBuf,
    bytes: u64,
    rid: tauri::ResourceId,
}

fn preview_args(start: f64, duration: f64) -> [String; 3] {
    let fade = 0.01_f64.min(duration / 2.0);
    [
        format!("{start:.9}"),
        format!("{duration:.9}"),
        format!(
            "afade=t=in:d={fade:.9},afade=t=out:st={:.9}:d={fade:.9}",
            duration - fade
        ),
    ]
}

#[tauri::command]
pub async fn prepare_trim_preview(
    app: AppHandle,
    webview: Webview,
    file_path: PathBuf,
    start: f64,
    end: f64,
) -> Result<TrimPreview, String> {
    if !start.is_finite() || !end.is_finite() || start < 0.0 || end <= start {
        return Err("Invalid preview range".into());
    }
    let version = file_version::for_path(&file_path).ok_or("Recording is unavailable")?;
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?
        .join("trim-previews");
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let preview = tempfile::Builder::new()
        // The asset protocol's wildcard scopes exclude dotfiles on Unix.
        .prefix("preview-")
        .suffix(".wav")
        .tempfile_in(&dir)
        .map_err(|error| error.to_string())?
        .into_temp_path();

    let [offset, duration, filter] = preview_args(start, end - start);
    let preview_path: &Path = preview.as_ref();
    let output = app
        .shell()
        .command("ffmpeg")
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-ss"])
        .arg(offset)
        .arg("-i")
        .arg(file_path.as_os_str())
        .arg("-t")
        .arg(duration)
        .args(["-map", "0:a:0", "-map_metadata", "-1", "-af"])
        .arg(filter)
        .args(["-c:a", "pcm_s16le", "-f", "wav", "-y"])
        .arg(preview_path.as_os_str())
        .output()
        .await
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    if file_version::for_path(&file_path).as_deref() != Some(&version) {
        return Err("Recording changed while preparing the preview".into());
    }
    let bytes = std::fs::metadata(preview_path)
        .map_err(|error| error.to_string())?
        .len();
    let path = preview_path.to_path_buf();
    let rid = webview
        .resources_table()
        .add(PreviewFile { _file: preview });
    Ok(TrimPreview { path, bytes, rid })
}
