use crate::{
    database::library_pool,
    file_version,
    library::{check_folders, path_key, remove_created_folders},
    scan::{is_audio_file, is_library_path},
};
use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use tauri_plugin_sql::DbInstances;
use walkdir::WalkDir;

#[tauri::command]
pub fn validate_import_destination(template: String) -> Result<(), String> {
    dated_destination(&template).map(|_| ())
}

fn dated_destination(template: &str) -> Result<PathBuf, String> {
    destination_path(
        template,
        &chrono::Local::now().format("%Y-%m-%d").to_string(),
    )
}

#[tauri::command]
pub async fn import_recordings(
    instances: tauri::State<'_, DbInstances>,
    source: PathBuf,
    template: String,
) -> Result<Vec<PathBuf>, String> {
    let relative = dated_destination(&template)?;
    let pool = library_pool(&instances).await?;
    let (folder_id, root): (i64, String) =
        sqlx::query_as("SELECT id, path FROM library_folders WHERE is_default = 1")
            .fetch_optional(&pool)
            .await
            .map_err(|error| error.to_string())?
            .ok_or("Set a default library folder before importing.")?;
    let root = PathBuf::from(root);
    let known_paths: Vec<String> =
        sqlx::query_scalar("SELECT file_path FROM recordings WHERE library_folder_id = ?")
            .bind(folder_id)
            .fetch_all(&pool)
            .await
            .map_err(|error| error.to_string())?;
    let destination = path_key(&root.join(&relative));
    let reserved = known_paths
        .into_iter()
        .map(|path| path_key(Path::new(&path)))
        .filter_map(|path| {
            let path = Path::new(&path);
            if path.parent()? == Path::new(&destination) {
                Some(path.file_name()?.to_string_lossy().into_owned())
            } else {
                None
            }
        })
        .collect();
    tauri::async_runtime::spawn_blocking(move || {
        copy_recordings(&source, &root, &relative, &reserved)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn destination_path(template: &str, date: &str) -> Result<PathBuf, String> {
    let expanded = template
        .trim()
        .trim_end_matches('/')
        .replace("{date}", date);
    let mut path = PathBuf::new();
    for part in expanded.split('/') {
        if part.trim() != part
            || part.is_empty()
            || part.ends_with('.')
            || part.chars().any(|ch| {
                ch.is_control()
                    || matches!(
                        ch,
                        '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '{' | '}'
                    )
            })
        {
            return Err("Enter a folder path inside the default library folder. Use / between folders and {date} for today's date.".into());
        }
        path.push(part);
    }
    if !is_library_path(&path) {
        return Err("Choose a folder that Graze scans for recordings.".into());
    }
    Ok(path)
}

pub(crate) fn copy_recordings(
    source: &Path,
    root: &Path,
    relative: &Path,
    reserved: &HashSet<String>,
) -> Result<Vec<PathBuf>, String> {
    let source = source.canonicalize().map_err(|error| error.to_string())?;
    if !source.is_dir() {
        return Err("Choose a folder to import from.".into());
    }
    let resolved_root = root
        .canonicalize()
        .map_err(|error| format!("Could not open the default library folder. {error}"))?;
    let destination = resolved_root.join(relative);
    if Path::new(&path_key(&destination)).starts_with(path_key(&source)) {
        return Err("Choose a source folder that does not contain the import destination.".into());
    }

    let mut sources = Vec::new();
    for entry in WalkDir::new(&source).sort_by_file_name() {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry.file_type().is_file() && is_audio_file(entry.path()) {
            if entry.file_name().to_str().is_none() {
                return Err(format!(
                    "Graze could not read the filename of {}.",
                    entry.path().display()
                ));
            }
            sources.push(entry.into_path());
        }
    }
    if sources.is_empty() {
        return Ok(Vec::new());
    }

    let mut created = Vec::new();
    let copies = check_folders(&resolved_root, relative, Some(&mut created))
        .map_err(|error| error.to_string())
        .and_then(|()| copy_batch(&sources, &destination, reserved));
    match copies {
        Ok(copies) => Ok(copies
            .into_iter()
            .map(|name| root.join(relative).join(name))
            .collect()),
        Err(error) => {
            remove_created_folders(created);
            Err(error)
        }
    }
}

fn copy_batch(
    sources: &[PathBuf],
    destination: &Path,
    reserved: &HashSet<String>,
) -> Result<Vec<PathBuf>, String> {
    // Stage the whole batch before publishing any audio paths the scanner can see.
    let staging = tempfile::Builder::new()
        .prefix(".graze-import-")
        .tempdir_in(destination)
        .map_err(|error| error.to_string())?;
    let mut staged = Vec::new();
    for (index, source) in sources.iter().enumerate() {
        let path = staging.path().join(index.to_string());
        stage_copy(source, &path)
            .map_err(|error| format!("Could not copy {}. {error}", source.display()))?;
        staged.push(path);
    }

    let mut copied = Vec::new();
    for (source, staged) in sources.iter().zip(staged) {
        match publish_copy(source, staged, destination, reserved) {
            Ok(name) => copied.push(name),
            Err(error) => {
                let mut message = format!("Could not finish copying {}. {error}", source.display());
                for name in copied {
                    let output = destination.join(name);
                    if let Err(error) = fs::remove_file(&output) {
                        message
                            .push_str(&format!(" Could not remove {}. {error}", output.display()));
                    }
                }
                return Err(message);
            }
        }
    }
    Ok(copied)
}

fn stage_copy(source: &Path, path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(source)?;
    let version = file_version::from_metadata(&metadata)
        .ok_or_else(|| io::Error::other("The source is no longer a regular file."))?;
    if fs::copy(source, path)? != metadata.len()
        || file_version::for_path(source).as_ref() != Some(&version)
    {
        return Err(io::Error::other("The source changed during import."));
    }
    Ok(())
}

fn publish_copy(
    source: &Path,
    staged: PathBuf,
    destination: &Path,
    reserved: &HashSet<String>,
) -> io::Result<PathBuf> {
    let mut staged = tempfile::TempPath::try_from_path(staged)?;
    let original = PathBuf::from(source.file_name().unwrap());
    let mut name = if is_library_path(&original) {
        original
    } else {
        PathBuf::from(format!("_{}", original.display()))
    };
    let stem = name.file_stem().unwrap().to_str().unwrap().to_owned();
    let extension = source.extension().unwrap().to_str().unwrap();
    for suffix in 2.. {
        // A missing recording still owns its path in the catalogue.
        if !reserved.contains(&path_key(&name)) {
            match staged.persist_noclobber(destination.join(&name)) {
                Ok(()) => return Ok(name),
                Err(error) if error.error.kind() == ErrorKind::AlreadyExists => staged = error.path,
                Err(error) => return Err(error.error),
            }
        }
        name = PathBuf::from(format!("{stem} ({suffix}).{extension}"));
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_the_date_and_rejects_destinations_outside_scanned_folders() {
        let date = "2026-12-04";
        assert_eq!(
            destination_path("Ingest/{date}/", date).unwrap(),
            Path::new("Ingest").join(date),
        );
        for invalid in [
            "",
            "/",
            "/tmp",
            "C:/tmp",
            "../Audio",
            "Audio/../Other",
            "Originals/out",
            "Ingest/{year}",
        ] {
            assert!(destination_path(invalid, date).is_err(), "{invalid}");
        }
    }

    #[test]
    fn discards_staged_audio_when_a_later_copy_fails() {
        let source = tempfile::tempdir().unwrap();
        let destination = tempfile::tempdir().unwrap();
        let first = source.path().join("first.wav");
        let missing = source.path().join("gone.wav");
        fs::write(&first, b"source").unwrap();

        let error = copy_batch(
            &[first.clone(), missing],
            destination.path(),
            &HashSet::new(),
        )
        .unwrap_err();

        assert!(error.contains("gone.wav"));
        assert_eq!(fs::read_dir(destination.path()).unwrap().count(), 0);
        assert_eq!(fs::read(&first).unwrap(), b"source");
    }
}
