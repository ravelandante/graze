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
    use super::new_audio_paths;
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
}
