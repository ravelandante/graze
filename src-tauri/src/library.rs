use crate::database::library_pool;
use crate::scan::is_in_library;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Component, Path, PathBuf};
use tauri::Manager;
use tauri_plugin_sql::DbInstances;
use unicode_normalization::UnicodeNormalization;

pub(crate) fn path_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase().nfc().collect()
}

pub(crate) fn is_plain_folder(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    metadata.is_dir()
}

pub(crate) fn check_folders(
    root: &Path,
    relative: &Path,
    mut created: Option<&mut Vec<PathBuf>>,
) -> io::Result<()> {
    let mut folder = root.to_owned();
    for part in relative {
        folder.push(part);
        match fs::symlink_metadata(&folder) {
            Ok(entry) if is_plain_folder(&entry) => {}
            Ok(_) => {
                return Err(io::Error::other(format!(
                    "{} is not a regular folder.",
                    folder.display()
                )))
            }
            Err(error) if error.kind() == ErrorKind::NotFound && created.is_some() => {
                fs::create_dir(&folder)?;
                created.as_deref_mut().unwrap().push(folder.clone());
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

pub(crate) fn remove_created_folders(created: Vec<PathBuf>) {
    for folder in created.into_iter().rev() {
        let _ = fs::remove_dir(folder);
    }
}

// Created from Rust so the WebView does not need permission to create directories.
#[tauri::command]
pub async fn create_library_folder(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())
}

// The asset protocol scope follows the library folders rather than a fixed
// list of roots, so a library on any Windows drive plays while files outside
// every library stay unreachable. Paths come from the database, not the
// caller. Tauri's scope cannot revoke a path, so a removed folder stays
// allowed until the app restarts.
#[tauri::command]
pub async fn allow_library_folders(
    app: tauri::AppHandle,
    instances: tauri::State<'_, DbInstances>,
) -> Result<(), String> {
    let pool = library_pool(&instances).await?;
    let folders: Vec<String> = sqlx::query_scalar("SELECT path FROM library_folders")
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;
    let scope = app.asset_protocol_scope();
    for folder in folders {
        scope
            .allow_directory(&folder, true)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct TrashResult {
    path: String,
    // None when the file is gone, whether it moved now or was already missing.
    error: Option<String>,
}

fn trash_recording(path: &str, roots: &[String]) -> Result<(), String> {
    let file = Path::new(path);
    if file.components().any(|c| c == Component::ParentDir) || !is_in_library(file, roots) {
        return Err("The file is not in a library folder.".into());
    }
    let offline = roots
        .iter()
        .filter(|root| file.starts_with(root))
        .all(|root| !Path::new(root).is_dir());
    if offline {
        return Err("The library folder is offline.".into());
    }
    if !file.exists() {
        return Ok(());
    }
    move_to_trash(file).map_err(|e| e.to_string())
}

pub(crate) fn move_to_trash(path: &Path) -> Result<(), trash::Error> {
    trash_context().delete(path)
}

// Finder's AppleScript method needs automation permission and takes seconds
// per file, which is too slow when emptying a large Rejected view.
#[cfg(target_os = "macos")]
fn trash_context() -> trash::TrashContext {
    use trash::macos::{DeleteMethod, TrashContextExtMacos};
    let mut context = trash::TrashContext::default();
    context.set_delete_method(DeleteMethod::NsFileManager);
    context
}

#[cfg(not(target_os = "macos"))]
fn trash_context() -> trash::TrashContext {
    trash::TrashContext::default()
}

fn trash_all(paths: Vec<String>, roots: &[String]) -> Vec<TrashResult> {
    paths
        .into_iter()
        .map(|path| {
            let error = trash_recording(&path, roots).err();
            TrashResult { path, error }
        })
        .collect()
}

#[tauri::command]
pub async fn trash_recordings(
    paths: Vec<String>,
    roots: Vec<String>,
) -> Result<Vec<TrashResult>, String> {
    tauri::async_runtime::spawn_blocking(move || trash_all(paths, &roots))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn trashes_only_library_files() {
        let library = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let kept = outside.path().join("outside.wav");
        let rejected = library.path().join("rejected.wav");
        fs::write(&kept, []).unwrap();
        fs::write(&rejected, []).unwrap();
        let roots = [library.path().to_str().unwrap().to_owned()];
        let escape = format!("{}/../{}", roots[0], kept.display());
        let paths = [
            rejected.to_str().unwrap(),
            library.path().join("gone.wav").to_str().unwrap(),
            kept.to_str().unwrap(),
            &escape,
        ]
        .map(String::from);

        let errors: Vec<_> = trash_all(paths.to_vec(), &roots)
            .into_iter()
            .map(|r| r.error.is_some())
            .collect();

        assert_eq!(errors, [false, false, true, true]);
        assert!(!rejected.exists());
        assert!(kept.exists());
    }

    #[test]
    fn keeps_files_in_offline_folders() {
        let roots = ["/Volumes/Graze test card that is not mounted".to_owned()];
        let path = format!("{}/take.wav", roots[0]);
        let result = trash_all(vec![path], &roots);
        assert_eq!(
            result[0].error.as_deref(),
            Some("The library folder is offline.")
        );
    }
}
