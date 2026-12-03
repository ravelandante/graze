use crate::metadata::{extract_metadata_sync, RecordingMeta};
use std::collections::HashSet;
use std::path::Path;
use walkdir::WalkDir;

pub fn is_audio_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("wav") | Some("mp3")
    )
}

fn new_audio_paths(
    folders: &[String],
    known_paths: Vec<String>,
) -> impl Iterator<Item = String> + '_ {
    let mut seen: HashSet<_> = known_paths.into_iter().collect();
    folders
        .iter()
        .flat_map(|folder| WalkDir::new(folder).follow_links(true))
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file() && is_audio_file(e.path()))
        .filter_map(move |entry| {
            let path = entry.path().to_str()?;
            if seen.contains(path) {
                return None;
            }
            let path = path.to_owned();
            seen.insert(path.clone());
            Some(path)
        })
}

#[tauri::command]
pub async fn scan_folder(path: String) -> Result<Vec<RecordingMeta>, String> {
    scan_folders(vec![path], Vec::new()).await
}

#[tauri::command]
pub async fn scan_folders(
    paths: Vec<String>,
    known_paths: Vec<String>,
) -> Result<Vec<RecordingMeta>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(new_audio_paths(&paths, known_paths)
            .filter_map(|path| extract_metadata_sync(&path).ok())
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchChanges {
    recordings: Vec<RecordingMeta>,
    present_paths: Vec<String>,
    missing_paths: Vec<String>,
}

fn inspect_watch_paths(paths: Vec<String>, known_paths: Vec<String>) -> WatchChanges {
    use std::io::ErrorKind;

    let mut candidates: HashSet<_> = paths.iter().cloned().collect();
    let subtrees: Vec<_> = paths
        .into_iter()
        .filter(|path| Path::new(path).is_dir())
        .collect();
    candidates.extend(new_audio_paths(&subtrees, Vec::new()));
    candidates.extend(known_paths.iter().cloned());
    let known_paths: HashSet<_> = known_paths.into_iter().collect();

    let mut changes = WatchChanges::default();
    for path in candidates {
        if !is_audio_file(Path::new(&path)) {
            continue;
        }
        let present = match std::fs::metadata(&path) {
            Ok(metadata) => metadata.is_file(),
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                false
            }
            Err(_) => continue,
        };
        if present {
            if known_paths.contains(&path) {
                changes.present_paths.push(path);
            } else if let Ok(recording) = extract_metadata_sync(&path) {
                changes.present_paths.push(path);
                changes.recordings.push(recording);
            }
        } else if known_paths.contains(&path) {
            changes.missing_paths.push(path);
        }
    }
    changes
}

#[tauri::command]
pub async fn reconcile_watch_paths(
    paths: Vec<String>,
    known_paths: Vec<String>,
) -> Result<WatchChanges, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_watch_paths(paths, known_paths))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn file_versions(paths: Vec<String>) -> Result<Vec<Option<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(paths
            .iter()
            .map(|path| crate::file_version::for_path(Path::new(path)))
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::{inspect_watch_paths, new_audio_paths};
    use std::fs;

    #[test]
    fn startup_candidates_skip_known_paths_and_overlaps() {
        let folder = tempfile::tempdir().unwrap();
        let nested = folder.path().join("nested");
        fs::create_dir(&nested).unwrap();
        let known = nested.join("known.wav");
        let new = nested.join("new.MP3");
        fs::write(&known, []).unwrap();
        fs::write(&new, []).unwrap();
        fs::write(nested.join("notes.txt"), []).unwrap();
        let folders = [folder.path(), nested.as_path(), folder.path()]
            .map(|path| path.to_str().unwrap().to_owned());

        let candidates: Vec<_> =
            new_audio_paths(&folders, vec![known.to_str().unwrap().to_owned()]).collect();

        assert_eq!(candidates, [new.to_str().unwrap()]);
    }

    #[test]
    fn reconciles_both_sides_of_a_subtree_move_from_disk() {
        let folder = tempfile::tempdir().unwrap();
        let old = folder.path().join("old");
        let new = folder.path().join("new");
        fs::create_dir_all(old.join("nested")).unwrap();
        let source = old.join("nested/audio.wav");
        let wav = b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\0\0";
        fs::write(&source, wav).unwrap();
        fs::rename(&old, &new).unwrap();
        let destination = new.join("nested/audio.wav");
        let changes = inspect_watch_paths(
            [&old, &new, &destination]
                .map(|path| path.to_str().unwrap().to_owned())
                .to_vec(),
            vec![source.to_str().unwrap().to_owned()],
        );

        assert_eq!(changes.missing_paths, [source.to_str().unwrap()]);
        assert_eq!(changes.present_paths, [destination.to_str().unwrap()]);
        assert_eq!(changes.recordings.len(), 1);
        assert_eq!(
            changes.recordings[0].file_path,
            destination.to_str().unwrap()
        );
    }
}
