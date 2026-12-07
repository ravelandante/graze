use std::io::ErrorKind;
use std::path::Path;
use tempfile::TempPath;

/// Removes a staged export that will not be committed.
#[tauri::command]
pub async fn discard_audio_export(file_path: String, token: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // The encoder may have failed before creating the file, so a missing one is fine.
        staged_export(Path::new(&file_path), &token).map(drop)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

pub(crate) fn staged_export(source: &Path, token: &str) -> std::io::Result<TempPath> {
    if !crate::scan::is_audio_file(source)
        || token.len() != 32
        || !token.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(std::io::Error::new(
            ErrorKind::InvalidInput,
            "Invalid export path",
        ));
    }

    let staged = source.with_file_name(format!(".graze-export-{token}.tmp"));
    TempPath::try_from_path(staged)
}
