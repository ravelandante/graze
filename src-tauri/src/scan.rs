use crate::file_version;
use crate::metadata::{extract_metadata_sync, RecordingMeta};
use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::path::Path;
use walkdir::WalkDir;

pub(crate) const ORIGINAL_STAGING_PREFIX: &str = ".graze-original-";

pub(crate) fn library_folder_is_online(path: &Path) -> bool {
    std::fs::read_dir(path).is_ok()
}

#[tauri::command]
pub async fn offline_library_folders(paths: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .filter(|path| !library_folder_is_online(Path::new(path)))
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

pub fn is_audio_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("wav") | Some("mp3")
    )
}

// Recordings only come from library folders. Trims keep untrimmed originals in
// Originals at a folder root, and they must not reappear as new recordings.
pub(crate) fn is_in_library(path: &Path, roots: &[String]) -> bool {
    roots
        .iter()
        .any(|root| path.strip_prefix(root).is_ok_and(is_library_path))
}

pub(crate) fn is_library_path(relative: &Path) -> bool {
    relative
        .components()
        .next()
        .is_none_or(|first| !first.as_os_str().eq_ignore_ascii_case("Originals"))
        && !relative.components().any(|part| {
            part.as_os_str()
                .as_encoded_bytes()
                .starts_with(ORIGINAL_STAGING_PREFIX.as_bytes())
        })
}

fn audio_paths<'a>(
    folders: &'a [String],
    roots: &'a [String],
) -> impl Iterator<Item = String> + 'a {
    folders
        .iter()
        .flat_map(move |folder| {
            WalkDir::new(folder)
                .follow_links(true)
                .into_iter()
                .filter_entry(move |entry| is_in_library(entry.path(), roots))
        })
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && is_audio_file(entry.path()))
        .filter_map(|entry| entry.into_path().into_os_string().into_string().ok())
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Presence {
    Present,
    Missing,
    Offline,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownRecording {
    file_version: Option<String>,
    presence: Presence,
    needs_recorded_at: bool,
    #[serde(default)]
    needs_audio_hash: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingHash {
    file_path: String,
    file_version: String,
    audio_hash: String,
}

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingChanges {
    recordings: Vec<RecordingMeta>,
    present_paths: Vec<String>,
    missing_paths: Vec<String>,
    offline_roots: Vec<String>,
    audio_hashes: Vec<RecordingHash>,
}

fn inspect_recordings(
    paths: Vec<String>,
    roots: &[String],
    known: HashMap<String, KnownRecording>,
) -> RecordingChanges {
    let scoped_roots: Vec<_> = roots
        .iter()
        .filter(|root| {
            paths
                .iter()
                .chain(known.keys())
                .any(|path| Path::new(path).starts_with(root))
        })
        .collect();
    let mut offline_roots: HashSet<&String> = scoped_roots
        .iter()
        .copied()
        .filter(|root| !library_folder_is_online(Path::new(root)))
        .collect();
    let online_roots: Vec<_> = scoped_roots
        .iter()
        .copied()
        .filter(|root| !offline_roots.contains(root))
        .cloned()
        .collect();
    let mut explicit = Vec::new();
    let mut folders = Vec::new();
    for path in paths {
        if !is_in_library(Path::new(&path), &online_roots) {
            continue;
        }
        if Path::new(&path).is_dir() {
            folders.push(path);
        } else if is_audio_file(Path::new(&path)) {
            explicit.push(path);
        }
    }
    let candidates = explicit
        .into_iter()
        .chain(audio_paths(&folders, &online_roots))
        .chain(known.keys().cloned());
    let mut seen = HashSet::new();
    let mut changes = RecordingChanges::default();
    for path in candidates {
        if !is_in_library(Path::new(&path), &online_roots) || !seen.insert(path.clone()) {
            continue;
        }
        let prior = known.get(&path);
        let metadata = match std::fs::metadata(&path) {
            Ok(metadata) if metadata.is_file() => Some(metadata),
            Ok(_) => None,
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                None
            }
            Err(_) => continue,
        };
        let Some(metadata) = metadata else {
            if prior.is_some_and(|row| row.presence != Presence::Missing) {
                changes.missing_paths.push(path);
            }
            continue;
        };

        let version = file_version::from_metadata(&metadata);
        let stored = prior.and_then(|row| row.file_version.as_ref());
        let needs_recorded_at =
            prior.is_some_and(|row| row.needs_recorded_at) && metadata.created().is_ok();
        let refresh_metadata = stored.is_none() || stored != version.as_ref() || needs_recorded_at;
        if refresh_metadata || prior.is_some_and(|row| row.needs_audio_hash) {
            if let Ok(recording) = extract_metadata_sync(&path) {
                if refresh_metadata || stored != Some(&recording.file_version) {
                    changes.recordings.push(recording);
                    continue;
                }
                if let Some(audio_hash) = recording.audio_hash {
                    changes.audio_hashes.push(RecordingHash {
                        file_path: path.clone(),
                        file_version: recording.file_version,
                        audio_hash,
                    });
                }
            }
        }
        if prior.is_some_and(|row| row.presence != Presence::Present) {
            changes.present_paths.push(path);
        }
    }
    // A disconnect during the walk can look like several independent file removals.
    offline_roots.extend(
        scoped_roots
            .into_iter()
            .filter(|root| !library_folder_is_online(Path::new(root))),
    );
    let still_online = |path: &str| {
        !offline_roots
            .iter()
            .any(|root| Path::new(path).starts_with(root))
    };
    changes
        .recordings
        .retain(|row| still_online(&row.file_path));
    changes.present_paths.retain(|path| still_online(path));
    changes.missing_paths.retain(|path| still_online(path));
    changes
        .audio_hashes
        .retain(|row| still_online(&row.file_path));
    changes.offline_roots = offline_roots.into_iter().cloned().collect();
    changes
}

#[tauri::command]
pub async fn scan_recordings(
    paths: Vec<String>,
    roots: Vec<String>,
    known: HashMap<String, KnownRecording>,
) -> Result<RecordingChanges, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_recordings(paths, &roots, known))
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
    use super::*;
    use std::fs;

    const WAV: &[u8] = b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\0\0";

    #[test]
    fn distinguishes_an_offline_root_from_missing_files() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("library");
        let detached = folder.path().join("detached");
        fs::create_dir(&root).unwrap();
        let present = root.join("present.wav");
        let missing = root.join("missing.wav");
        fs::write(&present, WAV).unwrap();
        let roots = vec![root.to_str().unwrap().to_owned()];
        let known = |presence| {
            [&present, &missing]
                .into_iter()
                .map(|path| {
                    (
                        path.to_str().unwrap().to_owned(),
                        KnownRecording {
                            file_version: None,
                            presence,
                            needs_recorded_at: false,
                            needs_audio_hash: false,
                        },
                    )
                })
                .collect()
        };

        fs::rename(&root, &detached).unwrap();
        let offline = inspect_recordings(
            vec![present.to_str().unwrap().to_owned()],
            &roots,
            known(Presence::Present),
        );
        assert_eq!(offline.offline_roots, roots);
        assert!(offline.missing_paths.is_empty());
        assert!(offline.recordings.is_empty());

        fs::rename(&detached, &root).unwrap();
        let mut returning = known(Presence::Offline);
        returning
            .get_mut(present.to_str().unwrap())
            .unwrap()
            .file_version = file_version::for_path(&present);
        let online = inspect_recordings(roots.clone(), &roots, returning);
        assert!(online.offline_roots.is_empty());
        assert_eq!(online.present_paths, [present.to_str().unwrap()]);
        assert_eq!(online.missing_paths, [missing.to_str().unwrap()]);
        assert!(online.recordings.is_empty());
    }

    #[test]
    fn scans_overlapping_roots_and_refreshes_only_changed_versions() {
        let folder = tempfile::tempdir().unwrap();
        let nested = folder.path().join("nested");
        fs::create_dir(&nested).unwrap();
        let known = nested.join("known.wav");
        let new = nested.join("new.wav");
        fs::write(&known, WAV).unwrap();
        fs::write(&new, WAV).unwrap();
        fs::write(nested.join("notes.txt"), []).unwrap();
        let folders = [folder.path(), nested.as_path(), folder.path()]
            .map(|path| path.to_str().unwrap().to_owned());
        let known_path = known.to_str().unwrap();
        let version = file_version::for_path(&known);

        let known_recording = || {
            HashMap::from([(
                known_path.to_owned(),
                KnownRecording {
                    file_version: version.clone(),
                    presence: Presence::Present,
                    needs_recorded_at: false,
                    needs_audio_hash: false,
                },
            )])
        };
        let roots = [folders[0].clone()];
        let first = inspect_recordings(folders.to_vec(), &roots, known_recording());
        assert_eq!(first.recordings.len(), 1);
        assert_eq!(first.recordings[0].file_path, new.to_str().unwrap());

        let mut replacement = WAV.to_vec();
        replacement[4] += 2;
        replacement[40] += 2;
        replacement.extend([42, 0]);
        fs::write(&known, replacement).unwrap();
        let changed = inspect_recordings(vec![], &roots, known_recording());
        assert_eq!(changed.recordings.len(), 1);
        assert_eq!(changed.recordings[0].file_path, known_path);
        assert_eq!(changed.recordings[0].file_size_bytes, Some(48));
        assert_ne!(Some(&changed.recordings[0].file_version), version.as_ref());
    }

    #[test]
    fn backfills_creation_time_for_unchanged_recordings_without_a_date() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("take.wav");
        fs::write(&path, WAV).unwrap();
        let Ok(created) = fs::metadata(&path).unwrap().created() else {
            return;
        };
        let version = file_version::for_path(&path);

        let changes = inspect_recordings(
            vec![],
            &[folder.path().to_str().unwrap().to_owned()],
            HashMap::from([(
                path.to_str().unwrap().to_owned(),
                KnownRecording {
                    file_version: version.clone(),
                    presence: Presence::Present,
                    needs_recorded_at: true,
                    needs_audio_hash: false,
                },
            )]),
        );

        let [recording] = changes.recordings.as_slice() else {
            panic!("Expected the unchanged recording to get a date");
        };
        let recorded_at =
            chrono::DateTime::parse_from_rfc3339(recording.recorded_at.as_deref().unwrap())
                .unwrap();
        assert_eq!(
            recorded_at.timestamp(),
            chrono::DateTime::<chrono::Utc>::from(created).timestamp()
        );
        assert_eq!(Some(&recording.file_version), version.as_ref());
    }

    #[test]
    fn reconciles_both_sides_of_a_subtree_move_from_disk() {
        let folder = tempfile::tempdir().unwrap();
        let old = folder.path().join("old");
        let new = folder.path().join("new");
        fs::create_dir_all(old.join("nested")).unwrap();
        let source = old.join("nested").join("audio.wav");
        fs::write(&source, WAV).unwrap();
        fs::rename(&old, &new).unwrap();
        let destination = new.join("nested").join("audio.wav");
        let changes = inspect_recordings(
            [&old, &new, &destination]
                .map(|path| path.to_str().unwrap().to_owned())
                .to_vec(),
            &[folder.path().to_str().unwrap().to_owned()],
            HashMap::from([(
                source.to_str().unwrap().to_owned(),
                KnownRecording {
                    file_version: None,
                    presence: Presence::Present,
                    needs_recorded_at: false,
                    needs_audio_hash: false,
                },
            )]),
        );

        assert_eq!(changes.missing_paths, [source.to_str().unwrap()]);
        assert_eq!(changes.recordings.len(), 1);
        assert_eq!(
            changes.recordings[0].file_path,
            destination.to_str().unwrap()
        );
    }

    #[test]
    fn skips_originals_at_a_library_root_only() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().to_str().unwrap().to_owned();
        for path in [
            "take.wav",
            "Originals/take.wav",
            "originals/nested/take.wav",
            "2026/.graze-original-staging/take.wav",
            "2026/Originals/kept.wav",
            "2026/12/deep.wav",
        ] {
            let path = folder.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, WAV).unwrap();
        }
        let originals = folder.path().join("Originals").join("take.wav");
        let changes = inspect_recordings(
            vec![root.clone(), originals.to_str().unwrap().to_owned()],
            &[root],
            HashMap::from([(
                originals.to_str().unwrap().to_owned(),
                KnownRecording {
                    file_version: None,
                    presence: Presence::Present,
                    needs_recorded_at: false,
                    needs_audio_hash: false,
                },
            )]),
        );

        let mut found: Vec<_> = changes
            .recordings
            .iter()
            .map(|recording| {
                Path::new(&recording.file_path)
                    .strip_prefix(folder.path())
                    .unwrap()
                    .to_owned()
            })
            .collect();
        found.sort();
        assert_eq!(
            found,
            ["2026/12/deep.wav", "2026/Originals/kept.wav", "take.wav"].map(Path::new)
        );
    }

    #[test]
    fn ignores_paths_outside_every_library_folder() {
        let folder = tempfile::tempdir().unwrap();
        let library = folder.path().join("Library");
        let outside = folder.path().join("Library copy");
        fs::create_dir_all(&library).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(library.join("inside.wav"), WAV).unwrap();
        fs::write(outside.join("outside.wav"), WAV).unwrap();
        let changes = inspect_recordings(
            [folder.path(), &outside, &outside.join("outside.wav")]
                .map(|path| path.to_str().unwrap().to_owned())
                .to_vec(),
            &[library.to_str().unwrap().to_owned()],
            HashMap::new(),
        );
        assert!(changes.recordings.is_empty());
    }
}
