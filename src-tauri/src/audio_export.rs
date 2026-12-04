use std::io::ErrorKind;
use std::path::Path;
use tempfile::TempPath;

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportKind {
    Normalized,
    Trim,
}

#[tauri::command]
pub async fn finish_audio_export(
    file_path: String,
    token: String,
    kind: Option<ExportKind>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        finish_export(Path::new(&file_path), &token, kind).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn finish_export(
    source: &Path,
    token: &str,
    kind: Option<ExportKind>,
) -> std::io::Result<Option<String>> {
    let mut staged = staged_export(source, token)?;
    let suffix = match kind {
        None => return Ok(None),
        Some(ExportKind::Normalized) => "normalized",
        Some(ExportKind::Trim) => "trim",
    };
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let extension = source
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    for number in 1.. {
        let name = if number == 1 {
            format!("{stem}_{suffix}.{extension}")
        } else {
            format!("{stem}_{suffix}_{number}.{extension}")
        };
        let output = source.with_file_name(name);
        match staged.persist_noclobber(&output) {
            Ok(()) => return Ok(Some(output.to_string_lossy().into_owned())),
            Err(error) if error.error.kind() == ErrorKind::AlreadyExists => staged = error.path,
            Err(error) => return Err(error.error),
        }
    }
    unreachable!()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publishes_concurrent_exports_without_overwriting_files() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("take.WAV");
        std::fs::write(&source, b"source").unwrap();
        std::fs::write(directory.path().join("take_trim.WAV"), b"existing").unwrap();

        std::thread::scope(|scope| {
            let exports =
                [("a".repeat(32), b"left"), ("b".repeat(32), b"rght")].map(|(token, contents)| {
                    let source = &source;
                    scope.spawn(move || {
                        let staged = source.with_file_name(format!(".graze-export-{token}.tmp"));
                        std::fs::write(&staged, contents).unwrap();
                        let output = finish_export(source, &token, Some(ExportKind::Trim))
                            .unwrap()
                            .unwrap();
                        assert!(!staged.exists());
                        assert_eq!(std::fs::read(&output).unwrap(), contents);
                        output
                    })
                });
            let [left, right] = exports.map(|thread| thread.join().unwrap());
            assert_ne!(left, right);
        });

        assert_eq!(std::fs::read(&source).unwrap(), b"source");
        assert_eq!(
            std::fs::read(directory.path().join("take_trim.WAV")).unwrap(),
            b"existing"
        );
    }
}
