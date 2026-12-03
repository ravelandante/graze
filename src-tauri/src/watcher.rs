use crate::scan::is_audio_file;
use notify::event::ModifyKind;
use notify::{recommended_watcher, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::BTreeSet;
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tauri::Emitter;

#[derive(Serialize, Clone)]
struct FilePathsPayload {
    paths: Vec<String>,
}

pub struct WatcherState(pub Mutex<Option<RecommendedWatcher>>);

impl Default for WatcherState {
    fn default() -> Self {
        WatcherState(Mutex::new(None))
    }
}

fn extend_affected_paths(paths: &mut BTreeSet<String>, event: Event) {
    let may_affect_subtrees = matches!(
        event.kind,
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
    );
    if may_affect_subtrees || event.kind.is_modify() || event.kind == EventKind::Any {
        paths.extend(
            event
                .paths
                .into_iter()
                .filter(|path| may_affect_subtrees || is_audio_file(path))
                .filter_map(|path| path.into_os_string().into_string().ok()),
        );
    }
}

fn init_watcher_if_needed(
    guard: &mut Option<RecommendedWatcher>,
    app: &AppHandle,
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
                if !paths.is_empty() {
                    let _ = app.emit(
                        "library:paths-changed",
                        FilePathsPayload {
                            paths: paths.into_iter().collect(),
                        },
                    );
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
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    init_watcher_if_needed(&mut guard, &app)?;
    let watcher = guard.as_mut().unwrap();
    for path in &paths {
        let p = std::path::Path::new(path);
        if p.exists() {
            watcher
                .watch(p, RecursiveMode::Recursive)
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn unwatch_folder(
    path: String,
    state: tauri::State<'_, WatcherState>,
) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(watcher) = guard.as_mut() {
        let path = std::path::Path::new(&path);
        let _ = watcher.unwatch(path);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::extend_affected_paths;
    use notify::event::{AccessKind, ModifyKind, RenameMode};
    use notify::{Event, EventKind};
    use std::collections::BTreeSet;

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
            ["edit.MP3", "from", "outside.wav", "to"]
        );
    }
}
