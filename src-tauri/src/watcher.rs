use crate::scan::{is_audio_file, library_folder_is_online};
use notify::event::ModifyKind;
use notify::{recommended_watcher, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tauri::Emitter;

#[derive(Serialize, Clone)]
struct FilePathsPayload {
    paths: Vec<String>,
}

type WatchRoots = HashMap<PathBuf, BTreeSet<PathBuf>>;

#[derive(Default)]
pub struct WatcherState {
    watcher: Mutex<Option<RecommendedWatcher>>,
    roots: Arc<Mutex<WatchRoots>>,
}

// Native backends can report a canonical path for a watch added through a symlink.
fn recording_paths(paths: BTreeSet<PathBuf>, roots: &WatchRoots) -> Vec<String> {
    let mut resolved = BTreeSet::new();
    for path in paths {
        for root in path.ancestors() {
            let Some(aliases) = roots.get(root) else {
                continue;
            };
            let suffix = path.strip_prefix(root).unwrap();
            for alias in aliases {
                let mapped = if suffix.as_os_str().is_empty() {
                    alias.clone()
                } else {
                    alias.join(suffix)
                };
                if let Ok(utf8) = mapped.into_os_string().into_string() {
                    resolved.insert(utf8);
                }
            }
        }
    }
    resolved.into_iter().collect()
}

fn extend_affected_paths(paths: &mut BTreeSet<PathBuf>, event: Event) {
    let may_affect_subtrees = matches!(
        event.kind,
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
    );
    if may_affect_subtrees || event.kind.is_modify() || event.kind == EventKind::Any {
        paths.extend(
            event
                .paths
                .into_iter()
                .filter(|path| may_affect_subtrees || is_audio_file(path)),
        );
    }
}

fn init_watcher_if_needed(
    guard: &mut Option<RecommendedWatcher>,
    app: &AppHandle,
    roots: Arc<Mutex<WatchRoots>>,
) -> Result<(), String> {
    if guard.is_some() {
        return Ok(());
    }

    let (send, receive) = mpsc::channel::<notify::Result<Event>>();
    let watcher = recommended_watcher(send).map_err(|e| e.to_string())?;
    let app = app.clone();
    std::thread::Builder::new()
        .name("library-watch-events".into())
        .spawn(move || {
            // A rename debouncer can discard the old path after a queued create event.
            // Batch raw path hints so reconciliation can still check that path.
            while let Ok(first) = receive.recv() {
                let deadline = Instant::now() + Duration::from_millis(500);
                let mut paths = BTreeSet::new();
                let mut next = Some(first);
                while let Some(event) = next {
                    match event {
                        Ok(event) => extend_affected_paths(&mut paths, event),
                        Err(error) => eprintln!("Watch error: {error:?}"),
                    }
                    next = deadline
                        .checked_duration_since(Instant::now())
                        .and_then(|remaining| receive.recv_timeout(remaining).ok());
                }
                let paths = match roots.lock() {
                    Ok(roots) => recording_paths(paths, &roots),
                    Err(_) => break,
                };
                if !paths.is_empty() {
                    let _ = app.emit("library:paths-changed", FilePathsPayload { paths });
                }
            }
        })
        .map_err(|e| e.to_string())?;
    *guard = Some(watcher);
    Ok(())
}

#[tauri::command]
pub async fn watch_paths(
    paths: Vec<String>,
    app: AppHandle,
    state: tauri::State<'_, WatcherState>,
) -> Result<(), String> {
    let mut guard = state.watcher.lock().map_err(|e| e.to_string())?;
    init_watcher_if_needed(&mut guard, &app, Arc::clone(&state.roots))?;
    let watcher = guard.as_mut().unwrap();
    let mut roots = state.roots.lock().map_err(|e| e.to_string())?;
    for path in paths {
        let alias = PathBuf::from(path);
        if !library_folder_is_online(&alias) {
            continue;
        }
        let root = match alias.canonicalize() {
            Ok(root) => root,
            Err(_) if !library_folder_is_online(&alias) => continue,
            Err(error) => return Err(error.to_string()),
        };
        if let Some(aliases) = roots.get_mut(&root) {
            aliases.insert(alias);
            continue;
        }
        if let Err(error) = watcher.watch(&root, RecursiveMode::Recursive) {
            if !library_folder_is_online(&alias) {
                continue;
            }
            return Err(error.to_string());
        }
        roots.insert(root, BTreeSet::from([alias]));
    }
    Ok(())
}

#[tauri::command]
pub async fn unwatch_folder(
    path: String,
    state: tauri::State<'_, WatcherState>,
) -> Result<(), String> {
    let mut guard = state.watcher.lock().map_err(|e| e.to_string())?;
    if let Some(watcher) = guard.as_mut() {
        let mut roots = state.roots.lock().map_err(|e| e.to_string())?;
        roots.retain(|root, aliases| {
            aliases.remove(Path::new(&path));
            if aliases.is_empty() {
                let _ = watcher.unwatch(root);
            }
            !aliases.is_empty()
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::extend_affected_paths;
    use notify::event::{AccessKind, ModifyKind, RenameMode};
    use notify::{Event, EventKind};
    use std::collections::BTreeSet;
    use std::path::PathBuf;

    #[test]
    fn includes_rename_endpoints_and_audio_changes() {
        let mut affected = BTreeSet::new();
        for (kind, paths) in [
            (
                EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
                &["from", "to"][..],
            ),
            (
                EventKind::Modify(ModifyKind::Name(RenameMode::From)),
                &["outside.wav"][..],
            ),
            (
                EventKind::Modify(ModifyKind::Any),
                &["edit.MP3", "notes.txt", "edit.MP3"][..],
            ),
            (EventKind::Access(AccessKind::Read), &["read.wav"][..]),
        ] {
            let event = paths
                .iter()
                .fold(Event::new(kind), |event, path| event.add_path(path.into()));
            extend_affected_paths(&mut affected, event);
        }
        assert_eq!(
            affected.into_iter().collect::<Vec<_>>(),
            ["edit.MP3", "from", "outside.wav", "to"].map(PathBuf::from)
        );
    }

    #[cfg(unix)]
    #[test]
    fn maps_native_paths_into_each_watched_alias() {
        use super::recording_paths;
        use std::collections::HashMap;

        let roots = HashMap::from([
            (
                PathBuf::from("/private/tmp/watch"),
                BTreeSet::from([PathBuf::from("/tmp/watch"), PathBuf::from("/other")]),
            ),
            (
                PathBuf::from("/private/tmp/watch/nested"),
                BTreeSet::from([PathBuf::from("/tmp/nested")]),
            ),
        ]);
        let paths = BTreeSet::from([
            PathBuf::from("/private/tmp/watch"),
            PathBuf::from("/private/tmp/watch/nested/recording.wav"),
            PathBuf::from("/private/tmp/watch-other/outside.wav"),
        ]);
        assert_eq!(
            recording_paths(paths, &roots),
            [
                "/other",
                "/other/nested/recording.wav",
                "/tmp/nested/recording.wav",
                "/tmp/watch",
                "/tmp/watch/nested/recording.wav"
            ]
        );
    }
}
