use crate::{library::path_key, scan::library_folder_is_online};
use sqlx::{Sqlite, Transaction};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

type Candidate = (String, i64, String, String, bool);

pub(crate) async fn relink_recordings(
    transaction: &mut Transaction<'_, Sqlite>,
    recordings: &[serde_json::Value],
    separator: &str,
) -> Result<HashSet<String>, sqlx::Error> {
    let candidates: Vec<Candidate> = sqlx::query_as(
        "WITH incoming AS (
             SELECT value ->> '$.filePath' AS path, value ->> '$.fileSizeBytes' AS size,
                    value ->> '$.durationSeconds' AS duration, value ->> '$.timeReference' AS time,
                    value ->> '$.audioHash' AS hash
             FROM json_each(?)
         )
         SELECT incoming.path, r.id, r.file_path, f.path, r.audio_hash IS NOT NULL
         FROM incoming
         JOIN recordings r ON r.file_size_bytes = incoming.size
           AND r.duration_seconds IS incoming.duration AND r.time_reference IS incoming.time
           AND (r.audio_hash IS NULL OR r.audio_hash = incoming.hash)
         JOIN library_folders f ON f.id = r.library_folder_id
         WHERE incoming.hash IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM recordings WHERE file_path = incoming.path)",
    )
    .bind(serde_json::json!(recordings).to_string())
    .fetch_all(&mut **transaction)
    .await?;
    if candidates.is_empty() {
        return Ok(HashSet::new());
    }
    // A destination event may arrive before the source event, especially between watches.
    let (matches, mut paths) =
        tauri::async_runtime::spawn_blocking(move || find_matches(candidates))
            .await
            .map_err(|error| sqlx::Error::Protocol(error.to_string()))?;
    for recording in recordings {
        let Some(path) = recording["filePath"].as_str() else {
            continue;
        };
        let Some((id, old_path)) = matches.get(path) else {
            continue;
        };
        let result = sqlx::query(
            "UPDATE recordings
             SET library_folder_id = folder.id, file_path = ?1, file_name = ?2,
                 file_version = ?3, audio_hash = ?4, presence = 'present',
                 original_file_size_bytes = CASE WHEN original_audio_hash IS NULL THEN file_size_bytes ELSE original_file_size_bytes END,
                 original_duration_seconds = CASE WHEN original_audio_hash IS NULL THEN duration_seconds ELSE original_duration_seconds END,
                 original_time_reference = CASE WHEN original_audio_hash IS NULL THEN time_reference ELSE original_time_reference END,
                 original_audio_hash = COALESCE(original_audio_hash, ?4),
                 peaks = NULL, peaks_version = NULL
             FROM library_folders AS folder
             WHERE recordings.id = ?5
               AND substr(?1, 1, length(folder.path) + 1) = folder.path || ?6",
        )
        .bind(path)
        .bind(recording["fileName"].as_str())
        .bind(recording["fileVersion"].as_str())
        .bind(recording["audioHash"].as_str())
        .bind(id)
        .bind(separator)
        .execute(&mut **transaction)
        .await?;
        if result.rows_affected() > 0 {
            paths.insert(path.to_owned());
            paths.insert(old_path.clone());
        }
    }
    Ok(paths)
}

type Matches = HashMap<String, (i64, String)>;

fn find_matches(mut candidates: Vec<Candidate>) -> (Matches, HashSet<String>) {
    let mut roots = HashMap::new();
    let mut absent = HashMap::new();
    let mut aliases = HashSet::new();
    candidates.retain(|(destination, id, source, root, _)| {
        let online = *roots
            .entry(root.clone())
            .or_insert_with(|| library_folder_is_online(Path::new(root)));
        if !online {
            return false;
        }
        if *absent.entry(*id).or_insert_with(|| file_is_missing(source))
            || renamed_spelling(source, destination)
        {
            return true;
        }
        if renamed_spelling(destination, source) {
            aliases.insert(destination.clone());
        }
        false
    });
    let confirmed: HashSet<_> = candidates
        .iter()
        .filter(|(_, _, _, _, has_hash)| *has_hash)
        .map(|(path, _, _, _, _)| path.as_str())
        .collect();
    let mut sources = HashMap::new();
    let mut destinations = HashMap::new();
    // Prefer a matching hash over a legacy row with just the three metadata fields.
    let eligible: Vec<_> = candidates
        .iter()
        .filter(|(path, _, _, _, has_hash)| *has_hash || !confirmed.contains(path.as_str()))
        .filter(|(path, _, _, _, _)| !aliases.contains(path))
        .collect();
    for (path, id, _, _, _) in &eligible {
        *sources.entry(*id).or_insert(0) += 1;
        *destinations.entry(path.as_str()).or_insert(0) += 1;
    }
    let matches = eligible
        .into_iter()
        .filter(|(path, id, _, _, _)| destinations[path.as_str()] == 1 && sources[id] == 1)
        .map(|(path, id, source, _, _)| (path.clone(), (*id, source.clone())))
        .collect();
    (matches, aliases)
}

fn file_is_missing(path: &str) -> bool {
    match fs::metadata(path) {
        Ok(metadata) => !metadata.is_file(),
        Err(error) => matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory),
    }
}

fn renamed_spelling(source: &str, destination: &str) -> bool {
    if source == destination || path_key(Path::new(source)) != path_key(Path::new(destination)) {
        return false;
    }
    // On case-insensitive volumes, stat still succeeds on the old name.
    let mut parent = PathBuf::new();
    for (old, new) in Path::new(source)
        .components()
        .zip(Path::new(destination).components())
    {
        if old != new {
            let Ok(entries) = fs::read_dir(parent) else {
                return false;
            };
            let mut found_new = false;
            for entry in entries {
                let Ok(entry) = entry else { return false };
                let name = entry.file_name();
                if name == old.as_os_str() {
                    return false;
                }
                found_new |= name == new.as_os_str();
            }
            return found_new;
        }
        parent.push(new);
    }
    false
}
