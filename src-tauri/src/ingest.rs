use crate::{
    database::library_pool,
    file_version,
    library::{check_folders, path_key, remove_created_folders},
    metadata::extract_metadata_sync,
    scan::{is_audio_file, is_library_path},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub(crate) new_count: usize,
    pub(crate) skipped_count: usize,
    pub(crate) revision: String,
}

#[derive(Serialize)]
struct Fingerprint {
    size: i64,
    duration: Option<f64>,
    time_reference: Option<i64>,
    audio_hash: String,
}

struct ImportSource {
    path: PathBuf,
    version: String,
    fingerprint: Option<Fingerprint>,
}

pub(crate) struct ImportPlan {
    folder_id: i64,
    root: PathBuf,
    resolved_root: PathBuf,
    relative: PathBuf,
    files: Vec<ImportSource>,
    pub(crate) preview: ImportPreview,
}

#[tauri::command]
pub async fn preview_import(
    instances: tauri::State<'_, DbInstances>,
    source: PathBuf,
    template: String,
) -> Result<ImportPreview, String> {
    let pool = library_pool(&instances).await?;
    Ok(plan_import(&pool, source, dated_destination(&template)?)
        .await?
        .preview)
}

#[tauri::command]
pub async fn import_recordings(
    instances: tauri::State<'_, DbInstances>,
    source: PathBuf,
    template: String,
    revision: String,
) -> Result<Vec<PathBuf>, String> {
    let pool = library_pool(&instances).await?;
    apply_reviewed_import(&pool, source, dated_destination(&template)?, &revision).await
}

pub(crate) async fn apply_reviewed_import(
    pool: &SqlitePool,
    source: PathBuf,
    relative: PathBuf,
    revision: &str,
) -> Result<Vec<PathBuf>, String> {
    let plan = plan_import(pool, source, relative).await?;
    if plan.preview.revision != revision {
        return Err("The source or library changed. Refresh the preview before importing.".into());
    }
    apply_import(pool, plan).await
}

pub(crate) async fn plan_import(
    pool: &SqlitePool,
    source: PathBuf,
    relative: PathBuf,
) -> Result<ImportPlan, String> {
    let (folder_id, root): (i64, String) =
        sqlx::query_as("SELECT id, path FROM library_folders WHERE is_default = 1")
            .fetch_optional(pool)
            .await
            .map_err(|error| error.to_string())?
            .ok_or("Set a default library folder before importing.")?;
    let root = PathBuf::from(root);
    let (resolved_root, sources) = {
        let root = root.clone();
        let relative = relative.clone();
        tauri::async_runtime::spawn_blocking(move || scan_source(&source, &root, &relative))
            .await
            .map_err(|error| error.to_string())??
    };

    let skipped = duplicate_sources(pool, &sources).await?;
    let snapshot: Vec<_> = sources
        .iter()
        .enumerate()
        .map(|(index, file)| (&file.path, &file.version, skipped.contains(&index)))
        .collect();
    let revision = serde_json::to_vec(&(folder_id, &root, &resolved_root, &relative, snapshot))
        .map_err(|error| error.to_string())?;
    let files: Vec<_> = sources
        .into_iter()
        .enumerate()
        .filter_map(|(index, file)| (!skipped.contains(&index)).then_some(file))
        .collect();
    Ok(ImportPlan {
        folder_id,
        root,
        resolved_root,
        relative,
        preview: ImportPreview {
            new_count: files.len(),
            skipped_count: skipped.len(),
            revision: format!("{:x}", Sha256::digest(revision)),
        },
        files,
    })
}

async fn duplicate_sources(
    pool: &SqlitePool,
    sources: &[ImportSource],
) -> Result<HashSet<usize>, String> {
    let fingerprints: Vec<_> = sources
        .iter()
        .map(|file| file.fingerprint.as_ref())
        .collect();
    let json = serde_json::to_string(&fingerprints).map_err(|error| error.to_string())?;
    // Use the same four fields as relinking, including null-safe duration and time reference.
    let duplicates: Vec<i64> = sqlx::query_scalar(
        "WITH incoming AS (
             SELECT CAST(key AS INTEGER) AS position, value ->> '$.size' AS size,
                    value ->> '$.duration' AS duration, value ->> '$.time_reference' AS time,
                    value ->> '$.audio_hash' AS hash
             FROM json_each(?) WHERE type != 'null'
         ), ranked AS (
             SELECT *, row_number() OVER (PARTITION BY size, duration, time, hash ORDER BY position) AS occurrence
             FROM incoming
         )
         SELECT position FROM ranked i
         WHERE occurrence > 1
           OR EXISTS (
               SELECT 1 FROM recordings r WHERE r.file_size_bytes = i.size
                 AND r.duration_seconds IS i.duration AND r.time_reference IS i.time AND r.audio_hash = i.hash
           )
           OR EXISTS (
               SELECT 1 FROM recordings r WHERE r.original_file_size_bytes = i.size
                 AND r.original_duration_seconds IS i.duration AND r.original_time_reference IS i.time
                 AND r.original_audio_hash = i.hash
           )",
    )
    .bind(json)
    .fetch_all(pool)
    .await
    .map_err(|error| error.to_string())?;
    Ok(duplicates.into_iter().map(|index| index as usize).collect())
}

async fn apply_import(pool: &SqlitePool, plan: ImportPlan) -> Result<Vec<PathBuf>, String> {
    let ImportPlan {
        folder_id,
        root,
        resolved_root,
        relative,
        files,
        ..
    } = plan;
    if files.is_empty() {
        return Ok(Vec::new());
    }
    let known_paths: Vec<String> =
        sqlx::query_scalar("SELECT file_path FROM recordings WHERE library_folder_id = ?")
            .bind(folder_id)
            .fetch_all(pool)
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
        if root.canonicalize().ok().as_ref() != Some(&resolved_root) {
            return Err("The default library folder changed during import.".into());
        }
        copy_recordings(&files, &root, &resolved_root, &relative, &reserved)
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

fn scan_source(
    source: &Path,
    root: &Path,
    relative: &Path,
) -> Result<(PathBuf, Vec<ImportSource>), String> {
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
    check_folders(&resolved_root, relative, None)
        .or_else(|error| {
            if error.kind() == ErrorKind::NotFound {
                Ok(())
            } else {
                Err(error)
            }
        })
        .map_err(|error| error.to_string())?;

    let mut sources = Vec::new();
    for entry in WalkDir::new(&source).sort_by_file_name() {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry.file_type().is_file() && is_audio_file(entry.path()) {
            sources.push(inspect_source(entry.into_path())?);
        }
    }
    Ok((resolved_root, sources))
}

fn inspect_source(path: PathBuf) -> Result<ImportSource, String> {
    let file_path = path
        .to_str()
        .ok_or_else(|| format!("Graze could not read the path of {}.", path.display()))?;
    let version = file_version::for_path(&path)
        .ok_or_else(|| format!("Could not read {}.", path.display()))?;
    let fingerprint = extract_metadata_sync(file_path).ok().and_then(|metadata| {
        Some(Fingerprint {
            size: metadata.file_size_bytes?,
            duration: metadata.duration_seconds,
            time_reference: metadata.time_reference,
            audio_hash: metadata.audio_hash?,
        })
    });
    if file_version::for_path(&path).as_ref() != Some(&version) {
        return Err(format!(
            "{} changed while preparing the import.",
            path.display()
        ));
    }
    Ok(ImportSource {
        path,
        version,
        fingerprint,
    })
}

fn copy_recordings(
    sources: &[ImportSource],
    root: &Path,
    resolved_root: &Path,
    relative: &Path,
    reserved: &HashSet<String>,
) -> Result<Vec<PathBuf>, String> {
    let destination = resolved_root.join(relative);
    let mut created = Vec::new();
    let copies = check_folders(resolved_root, relative, Some(&mut created))
        .map_err(|error| error.to_string())
        .and_then(|()| copy_batch(sources, &destination, reserved));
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
    sources: &[ImportSource],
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
            .map_err(|error| format!("Could not copy {}. {error}", source.path.display()))?;
        staged.push(path);
    }

    let mut copied = Vec::new();
    for (source, staged) in sources.iter().zip(staged) {
        match publish_copy(&source.path, staged, destination, reserved) {
            Ok(name) => copied.push(name),
            Err(error) => {
                let mut message = format!(
                    "Could not finish copying {}. {error}",
                    source.path.display()
                );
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

fn stage_copy(source: &ImportSource, path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(&source.path)?;
    if file_version::from_metadata(&metadata).as_ref() != Some(&source.version)
        || fs::copy(&source.path, path)? != metadata.len()
        || file_version::for_path(&source.path).as_ref() != Some(&source.version)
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
            &[
                inspect_source(first.clone()).unwrap(),
                ImportSource {
                    path: missing,
                    version: String::new(),
                    fingerprint: None,
                },
            ],
            destination.path(),
            &HashSet::new(),
        )
        .unwrap_err();

        assert!(error.contains("gone.wav"));
        assert_eq!(fs::read_dir(destination.path()).unwrap().count(), 0);
        assert_eq!(fs::read(&first).unwrap(), b"source");
    }
}
