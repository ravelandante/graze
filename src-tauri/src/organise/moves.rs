use super::{available_path, path_key, RecordingName, Template, RECORDING_NAMES};
use crate::{
    catalogue::RECORDING_WRITE,
    database::library_pool,
    file_version,
    library::{check_folders, remove_created_folders},
    scan::is_library_path,
};
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io;
use std::path::{Component, Path, PathBuf};
use tauri_plugin_sql::DbInstances;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganiseMove {
    id: i64,
    from_path: String,
    to_path: String,
}

struct PlannedMove {
    change: OrganiseMove,
    root: String,
    version: String,
}

#[derive(Deserialize)]
pub struct OrganiseTarget {
    id: i64,
    previous: Option<EditableNameFields>,
}

#[derive(Deserialize)]
struct EditableNameFields {
    title: Option<String>,
    location: Option<String>,
    mic: Option<String>,
    region: Option<String>,
    country: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MoveIssue {
    path: String,
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    to_path: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganisePreview {
    moves: Vec<OrganiseMove>,
    issues: Vec<MoveIssue>,
}

#[derive(Default, Serialize)]
pub struct OrganiseResult {
    moved: Vec<OrganiseMove>,
    issues: Vec<MoveIssue>,
}

#[tauri::command]
pub async fn preview_organise_moves(
    instances: tauri::State<'_, DbInstances>,
    template: String,
) -> Result<OrganisePreview, String> {
    let pool = library_pool(&instances).await?;
    let (moves, issues) = plan_moves(&pool, template, None).await?;
    Ok(OrganisePreview {
        moves: moves.into_iter().map(|item| item.change).collect(),
        issues,
    })
}

#[tauri::command]
pub async fn apply_organise_moves(
    instances: tauri::State<'_, DbInstances>,
    template: String,
    moves: Vec<OrganiseMove>,
    peak_format_prefix: String,
) -> Result<OrganiseResult, String> {
    let pool = library_pool(&instances).await?;
    apply_moves(&pool, template, moves, &peak_format_prefix).await
}

#[tauri::command]
pub async fn automatically_organise_recordings(
    instances: tauri::State<'_, DbInstances>,
    template: String,
    targets: Vec<OrganiseTarget>,
    peak_format_prefix: String,
) -> Result<OrganiseResult, String> {
    let pool = library_pool(&instances).await?;
    organise_targets(&pool, template, targets, &peak_format_prefix).await
}

async fn organise_targets(
    pool: &SqlitePool,
    template: String,
    targets: Vec<OrganiseTarget>,
    peak_format_prefix: &str,
) -> Result<OrganiseResult, String> {
    let (planned, issues) = plan_moves(pool, template, Some(targets)).await?;
    Ok(apply_plan(pool, planned, peak_format_prefix, issues).await)
}

async fn plan_moves(
    pool: &SqlitePool,
    template: String,
    targets: Option<Vec<OrganiseTarget>>,
) -> Result<(Vec<PlannedMove>, Vec<MoveIssue>), String> {
    let targets = targets.map(|targets| {
        targets
            .into_iter()
            .map(|target| (target.id, target.previous))
            .collect::<HashMap<_, _>>()
    });
    let ids = targets
        .as_ref()
        .map(|targets| serde_json::json!(targets.keys().copied().collect::<Vec<_>>()).to_string());
    let rows = sqlx::query(&format!(
        "SELECT r.id, f.path AS root, r.file_path, r.file_version, r.status, r.presence,
                {RECORDING_NAMES}
         FROM recordings r JOIN library_folders f ON f.id = r.library_folder_id
         WHERE ?1 IS NULL OR r.library_folder_id IN (
             SELECT library_folder_id FROM recordings
             WHERE id IN (SELECT value FROM json_each(?1))
                 AND status = 'library' AND presence = 'present'
         )
         ORDER BY r.id",
    ))
    .bind(ids)
    .fetch_all(pool)
    .await
    .map_err(|error| error.to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        let template = Template::parse(&template)?;
        let mut files = HashMap::new();
        for row in &rows {
            let path = Path::new(row.get::<&str, _>("file_path"));
            files
                .entry(path_key(path))
                .and_modify(|owner| *owner = None)
                .or_insert(Some(row.get::<i64, _>("id")));
        }
        let mut folders = HashSet::new();
        let mut planned = Vec::new();
        let mut issues = Vec::new();
        for row in &rows {
            if row.get::<&str, _>("status") != "library"
                || row.get::<&str, _>("presence") != "present"
            {
                continue;
            }
            let root: &str = row.get("root");
            let from_path: &str = row.get("file_path");
            let id = row.get("id");
            let previous = if let Some(targets) = &targets {
                let Some(previous) = targets.get(&id) else {
                    continue;
                };
                previous.as_ref()
            } else {
                None
            };
            let recording = RecordingName::from_row(row);
            let relative = template.render(recording);
            if let Some(previous) = previous {
                let before = RecordingName {
                    title: previous.title.as_deref(),
                    location: previous.location.as_deref(),
                    mic: previous.mic.as_deref(),
                    region: previous.region.as_deref(),
                    country: previous.country.as_deref(),
                    ..recording
                };
                if template.render(before) == relative {
                    continue;
                }
            }
            let destination = Path::new(root).join(&relative);
            let plan = (|| {
                let from = Path::new(from_path);
                let root = Path::new(root);
                let source = relative_in_library(from, root)?;
                relative_in_library(&destination, root)?;
                if destination
                    .ancestors()
                    .skip(1)
                    .take_while(|parent| *parent != root)
                    .any(|parent| files.contains_key(&path_key(parent)))
                {
                    return Err("A recording already uses a destination folder name.".into());
                }
                let to_path = root.join(available_path(root, &relative, from, |candidate| {
                    let key = path_key(candidate);
                    files.get(&key).is_some_and(|owner| *owner != Some(id))
                        || folders.contains(&key)
                })?);
                let to_path = to_path
                    .into_os_string()
                    .into_string()
                    .map_err(|_| "The destination path is not valid text.".to_owned())?;
                if to_path == from_path {
                    return Ok(None);
                }
                let version = row
                    .get::<Option<String>, _>("file_version")
                    .ok_or("The recording is still being scanned.")?;
                check_folders(root, source.parent().unwrap(), None)
                    .map_err(|error| error.to_string())?;
                let metadata = fs::symlink_metadata(from).map_err(|error| error.to_string())?;
                if file_version::from_metadata(&metadata).as_deref() != Some(&version) {
                    return Err(
                        "The recording on disk has changed. Wait for Graze to scan it.".into(),
                    );
                }
                Ok(Some(PlannedMove {
                    change: OrganiseMove {
                        id,
                        from_path: from_path.to_owned(),
                        to_path,
                    },
                    root: root.to_string_lossy().into_owned(),
                    version,
                }))
            })();
            match plan {
                Ok(Some(item)) => {
                    let to = Path::new(&item.change.to_path);
                    files.insert(path_key(to), Some(id));
                    folders.extend(
                        to.ancestors()
                            .skip(1)
                            .take_while(|parent| *parent != Path::new(root))
                            .map(path_key),
                    );
                    planned.push(item);
                }
                Ok(None) => {}
                Err(error) => issues.push(MoveIssue {
                    path: from_path.to_owned(),
                    error,
                    to_path: None,
                }),
            }
        }
        Ok((planned, issues))
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn apply_moves(
    pool: &SqlitePool,
    template: String,
    reviewed: Vec<OrganiseMove>,
    peak_format_prefix: &str,
) -> Result<OrganiseResult, String> {
    let (planned, _) = plan_moves(pool, template, None).await?;
    if !planned.iter().map(|item| &item.change).eq(&reviewed) {
        return Err("The proposed moves changed. Review a fresh preview and try again.".into());
    }

    Ok(apply_plan(pool, planned, peak_format_prefix, Vec::new()).await)
}

async fn apply_plan(
    pool: &SqlitePool,
    planned: Vec<PlannedMove>,
    peak_format_prefix: &str,
    issues: Vec<MoveIssue>,
) -> OrganiseResult {
    let mut result = OrganiseResult {
        moved: Vec::new(),
        issues,
    };
    for item in planned {
        match move_recording(pool, &item, peak_format_prefix).await {
            Ok(()) => result.moved.push(item.change),
            Err(error) => result.issues.push(MoveIssue {
                path: item.change.from_path,
                error,
                to_path: Some(item.change.to_path),
            }),
        }
    }
    result
}

async fn move_recording(
    pool: &SqlitePool,
    item: &PlannedMove,
    peak_format_prefix: &str,
) -> Result<(), String> {
    let change = &item.change;
    let to = Path::new(&change.to_path);
    let file_name = to.file_name().unwrap().to_string_lossy();
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| error.to_string())?;
    // Lock and update the row before touching the file so constraints can reject the move first.
    let changed = sqlx::query(
        "UPDATE recordings SET file_path = ?1, file_name = ?2
         WHERE id = ?3 AND file_path = ?4 AND file_version = ?5
           AND status = 'library' AND presence = 'present'
           AND library_folder_id = (SELECT id FROM library_folders WHERE path = ?6)",
    )
    .bind(&change.to_path)
    .bind(file_name.as_ref())
    .bind(change.id)
    .bind(&change.from_path)
    .bind(&item.version)
    .bind(&item.root)
    .execute(&mut *tx)
    .await
    .map_err(|error| error.to_string())?
    .rows_affected();
    if changed != 1 {
        return Err("The recording changed after preview.".into());
    }

    let (from, to, root) = (
        PathBuf::from(&change.from_path),
        PathBuf::from(&change.to_path),
        PathBuf::from(&item.root),
    );
    let version = item.version.clone();
    let renamed =
        tauri::async_runtime::spawn_blocking(move || rename_recording(&root, &from, &to, &version))
            .await
            .map_err(|error| error.to_string())??;

    let save = async {
        sqlx::query(
            "UPDATE recordings SET file_version = ?1,
                 peaks_version = CASE WHEN peaks_version = ?2 || file_version
                                      THEN ?2 || ?1 ELSE NULL END
             WHERE id = ?3",
        )
        .bind(&renamed.version)
        .bind(peak_format_prefix)
        .bind(change.id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await
    }
    .await;
    tauri::async_runtime::spawn_blocking(move || match save {
        Ok(()) => {
            remove_empty_ancestors(&renamed.from, &renamed.root);
            Ok(())
        }
        Err(error) => {
            move_without_replace(&renamed.to, &renamed.from).map_err(|restore| {
                format!("Could not save the move: {error}. Could not restore the file from {}: {restore}", renamed.to.display())
            })?;
            remove_created_folders(renamed.created);
            Err(format!("Could not save the move. The file was restored. {error}"))
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn relative_in_library<'a>(path: &'a Path, root: &Path) -> Result<&'a Path, String> {
    let relative = path
        .strip_prefix(root)
        .map_err(|_| "The recording is outside its library folder.")?;
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        || !is_library_path(relative)
    {
        return Err("That path is reserved or outside the library folder.".into());
    }
    Ok(relative)
}

struct RenamedFile {
    root: PathBuf,
    from: PathBuf,
    to: PathBuf,
    created: Vec<PathBuf>,
    version: String,
}

fn rename_recording(
    root: &Path,
    from: &Path,
    to: &Path,
    version: &str,
) -> Result<RenamedFile, String> {
    let _write = RECORDING_WRITE.lock().map_err(|error| error.to_string())?;
    let source = relative_in_library(from, root)?;
    let destination = relative_in_library(to, root)?;
    let root = root.canonicalize().map_err(|error| error.to_string())?;
    let from = root.join(source);
    let to = root.join(destination);
    let mut created = Vec::new();
    let result = (|| {
        check_folders(&root, source.parent().unwrap(), None)?;
        let before = fs::symlink_metadata(&from)?;
        if file_version::from_metadata(&before).as_deref() != Some(version) {
            return Err(io::Error::other(
                "The recording on disk changed after preview.",
            ));
        }
        let file = File::open(&from)?;
        check_folders(&root, destination.parent().unwrap(), Some(&mut created))?;
        if file_version::for_path(&from).as_deref() != Some(version) {
            return Err(io::Error::other(
                "The recording on disk changed after preview.",
            ));
        }
        move_without_replace(&from, &to)?;
        Ok(file
            .metadata()
            .ok()
            .as_ref()
            .and_then(file_version::from_metadata)
            .unwrap_or_else(|| version.to_owned()))
    })();
    match result {
        Ok(version) => Ok(RenamedFile {
            root,
            from,
            to,
            created,
            version,
        }),
        Err(error) => {
            remove_created_folders(created);
            Err(error.to_string())
        }
    }
}

fn remove_empty_ancestors(from: &Path, root: &Path) {
    for folder in from
        .ancestors()
        .skip(1)
        .take_while(|folder| *folder != root)
    {
        if fs::remove_dir(folder).is_err() {
            break;
        }
    }
}

#[cfg(any(target_vendor = "apple", target_os = "linux"))]
fn move_without_replace(from: &Path, to: &Path) -> io::Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE).map_err(Into::into)
}

#[cfg(windows)]
fn move_without_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let encode = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let (from, to) = (encode(from), encode(to));
    // The wide strings stay alive and null-terminated for the call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(any(target_vendor = "apple", target_os = "linux", windows)))]
fn move_without_replace(from: &Path, to: &Path) -> io::Result<()> {
    fs::hard_link(from, to)?;
    if let Err(error) = fs::remove_file(from) {
        fs::remove_file(to)?;
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::migrate;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use tauri::async_runtime::block_on;

    const TEMPLATE: &str = "{location}/{title}";
    const PEAK_PREFIX: &str = "2:";

    async fn open_db(dir: &Path) -> SqlitePool {
        let path = dir.join("library.db");
        migrate(&path).await.unwrap();
        SqlitePoolOptions::new()
            .connect_with(SqliteConnectOptions::new().filename(path))
            .await
            .unwrap()
    }

    async fn add_folder(pool: &SqlitePool, root: &Path) -> i64 {
        fs::create_dir(root).unwrap();
        sqlx::query("INSERT INTO library_folders (path) VALUES (?)")
            .bind(root.to_str().unwrap())
            .execute(pool)
            .await
            .unwrap()
            .last_insert_rowid()
    }

    async fn add_recording(
        pool: &SqlitePool,
        folder: i64,
        path: &Path,
        status: &str,
        presence: &str,
        title: &str,
    ) -> i64 {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, title).unwrap();
        let version = file_version::for_path(path).unwrap();
        sqlx::query(
            "INSERT INTO recordings (library_folder_id, file_path, file_name, original_file_name,
                                     status, presence, title, location, file_version, peaks_version)
             VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, 'Nature', ?7, ?8)",
        )
        .bind(folder)
        .bind(path.to_str().unwrap())
        .bind(path.file_name().unwrap().to_str().unwrap())
        .bind(status)
        .bind(presence)
        .bind(title)
        .bind(&version)
        .bind(format!("{PEAK_PREFIX}{version}"))
        .execute(pool)
        .await
        .unwrap()
        .last_insert_rowid()
    }

    async fn preview(pool: &SqlitePool) -> Vec<OrganiseMove> {
        let (planned, issues) = plan_moves(pool, TEMPLATE.into(), None).await.unwrap();
        assert!(issues.is_empty(), "{issues:?}");
        planned.into_iter().map(|item| item.change).collect()
    }

    async fn paths(pool: &SqlitePool) -> Vec<String> {
        sqlx::query_scalar("SELECT file_path FROM recordings ORDER BY id")
            .fetch_all(pool)
            .await
            .unwrap()
    }

    #[test]
    fn automatically_moves_only_the_kept_or_edited_recordings_once() {
        block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let pool = open_db(dir.path()).await;
            let root = dir.path().join("library");
            let folder = add_folder(&pool, &root).await;
            let from = root.join("inbox.wav");
            let other = root.join("existing.wav");
            let id = add_recording(&pool, folder, &from, "inbox", "present", "Waves").await;
            add_recording(&pool, folder, &other, "library", "present", "Other").await;
            let kept = || vec![OrganiseTarget { id, previous: None }];

            let run = |targets| organise_targets(&pool, TEMPLATE.into(), targets, PEAK_PREFIX);
            assert!(run(kept()).await.unwrap().moved.is_empty());
            assert!(from.is_file());
            sqlx::query("UPDATE recordings SET status = 'library' WHERE id = ?")
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
            let result = run(kept()).await.unwrap();
            assert!(result.issues.is_empty(), "{:?}", result.issues);
            assert_eq!(result.moved.len(), 1);
            let kept_path = root.join("Nature").join("Waves.wav");
            assert!(kept_path.is_file());
            assert!(run(kept()).await.unwrap().moved.is_empty());

            sqlx::query("UPDATE recordings SET title = 'Surf' WHERE id = ?")
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
            let edit = || {
                vec![OrganiseTarget {
                    id,
                    previous: Some(EditableNameFields {
                        title: Some("Waves".into()),
                        location: Some("Nature".into()),
                        mic: None,
                        region: None,
                        country: None,
                    }),
                }]
            };
            let result = run(edit()).await.unwrap();
            assert_eq!(result.moved.len(), 1);
            assert!(!kept_path.exists());
            let edited_path = root.join("Nature").join("Surf.wav");
            assert!(edited_path.is_file());
            assert!(run(edit()).await.unwrap().moved.is_empty());
            assert!(other.is_file());
            assert_eq!(
                paths(&pool).await,
                [edited_path.to_str().unwrap(), other.to_str().unwrap()]
            );
        });
    }

    #[test]
    fn moves_a_recording_when_its_location_pin_changes_country() {
        block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let pool = open_db(dir.path()).await;
            let root = dir.path().join("library");
            let folder = add_folder(&pool, &root).await;
            let from = root.join("Nature").join("Waves.wav");
            let id = add_recording(&pool, folder, &from, "library", "present", "Waves").await;
            sqlx::query(
                "INSERT INTO locations (name, latitude, longitude, region, country, continent)
                 VALUES ('Nature', 52.3, 0.29, 'England', 'United Kingdom', 'Europe')",
            )
            .execute(&pool)
            .await
            .unwrap();
            let target = |country: Option<&str>| {
                vec![OrganiseTarget {
                    id,
                    previous: Some(EditableNameFields {
                        title: Some("Waves".into()),
                        location: Some("Nature".into()),
                        mic: None,
                        region: country.map(|_| "England".into()),
                        country: country.map(String::from),
                    }),
                }]
            };
            let run =
                |targets| organise_targets(&pool, "{country}/{title}".into(), targets, PEAK_PREFIX);
            assert!(run(target(Some("United Kingdom")))
                .await
                .unwrap()
                .moved
                .is_empty());
            let result = run(target(None)).await.unwrap();
            assert!(result.issues.is_empty(), "{:?}", result.issues);
            assert_eq!(result.moved.len(), 1);
            assert!(root.join("United Kingdom").join("Waves.wav").is_file());
        });
    }

    #[test]
    fn changing_an_unused_field_leaves_an_unorganised_file_in_place() {
        block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let pool = open_db(dir.path()).await;
            let root = dir.path().join("library");
            let folder = add_folder(&pool, &root).await;
            let from = root.join("unorganised.wav");
            let id = add_recording(&pool, folder, &from, "library", "present", "Waves").await;
            sqlx::query("UPDATE recordings SET mic = 'XY' WHERE id = ?")
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
            let targets = vec![OrganiseTarget {
                id,
                previous: Some(EditableNameFields {
                    title: Some("Waves".into()),
                    location: Some("Nature".into()),
                    mic: None,
                    region: None,
                    country: None,
                }),
            }];
            let result = organise_targets(&pool, TEMPLATE.into(), targets, PEAK_PREFIX)
                .await
                .unwrap();
            assert!(result.issues.is_empty(), "{:?}", result.issues);
            assert!(result.moved.is_empty());
            assert!(from.is_file());
            assert!(!root.join("Nature").exists());
        });
    }

    #[test]
    fn applies_reviewed_paths_with_collisions_inside_each_library_folder() {
        block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let pool = open_db(dir.path()).await;
            let root = dir.path().join("first");
            let other_root = dir.path().join("second");
            let folder = add_folder(&pool, &root).await;
            let other_folder = add_folder(&pool, &other_root).await;

            let one = root.join("old").join("empty").join("one.wav");
            let two = root.join("incoming").join("two.wav");
            let three = other_root.join("three.wav");
            let inbox = root.join("incoming").join("inbox.wav");
            let rejected = root.join("rejected.wav");
            let missing = root.join("missing.wav");
            let offline = root.join("offline.wav");
            let first_id = add_recording(&pool, folder, &one, "library", "present", "Waves").await;
            let second_id = add_recording(&pool, folder, &two, "library", "present", "Waves").await;
            let third_id =
                add_recording(&pool, other_folder, &three, "library", "present", "Waves").await;
            add_recording(&pool, folder, &inbox, "inbox", "present", "Inbox").await;
            add_recording(&pool, folder, &rejected, "rejected", "present", "Rejected").await;
            add_recording(&pool, folder, &missing, "library", "missing", "Missing").await;
            add_recording(&pool, folder, &offline, "library", "offline", "Offline").await;
            sqlx::query("INSERT INTO collections (name) VALUES ('Keep'); INSERT INTO recording_collections VALUES (1, 1);")
                .execute(&pool).await.unwrap();

            let reviewed = preview(&pool).await;
            let expected = [
                (first_id, root.join("Nature").join("Waves.wav")),
                (second_id, root.join("Nature").join("Waves (2).wav")),
                (third_id, other_root.join("Nature").join("Waves.wav")),
            ];
            assert_eq!(
                reviewed
                    .iter()
                    .map(|item| (item.id, PathBuf::from(&item.to_path)))
                    .collect::<Vec<_>>(),
                expected,
            );

            let result = apply_moves(&pool, TEMPLATE.into(), reviewed.clone(), PEAK_PREFIX)
                .await
                .unwrap();
            assert!(result.issues.is_empty(), "{:?}", result.issues);
            assert_eq!(result.moved, reviewed);
            let rows = paths(&pool).await;
            for ((_, to), path) in expected.iter().zip(&rows) {
                assert_eq!(Path::new(path), to);
                assert_eq!(fs::read(to).unwrap(), b"Waves");
            }
            for (path, original) in rows[3..].iter().zip([inbox, rejected, missing, offline]) {
                assert_eq!(Path::new(path), original);
                assert!(original.is_file());
            }
            assert!(!root.join("old").exists());
            assert!(!two.exists());
            assert!(!three.exists());
            let (version, peak_version, original, collection): (String, String, String, i64) =
                sqlx::query_as(
                    "SELECT file_version, peaks_version, original_file_name, collection_id
                     FROM recordings JOIN recording_collections ON id = recording_id
                     WHERE id = ?",
                )
                .bind(first_id)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(
                Some(version.clone()),
                file_version::for_path(&expected[0].1)
            );
            assert_eq!(peak_version, format!("{PEAK_PREFIX}{version}"));
            assert_eq!(original, "one.wav");
            assert_eq!(collection, 1);
            assert!(preview(&pool).await.is_empty());
        });
    }

    #[test]
    fn rejects_a_stale_preview_when_a_destination_is_taken() {
        block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let pool = open_db(dir.path()).await;
            let root = dir.path().join("library");
            let folder = add_folder(&pool, &root).await;
            let from = root.join("one.wav");
            add_recording(&pool, folder, &from, "library", "present", "Waves").await;
            let reviewed = preview(&pool).await;
            let to = Path::new(&reviewed[0].to_path);
            fs::create_dir(to.parent().unwrap()).unwrap();
            fs::write(to, b"Other recording").unwrap();

            let error = apply_moves(&pool, TEMPLATE.into(), reviewed.clone(), PEAK_PREFIX)
                .await
                .err()
                .unwrap();
            assert!(error.contains("proposed moves changed"), "{error}");
            assert_eq!(fs::read(to).unwrap(), b"Other recording");
            assert_eq!(fs::read(&from).unwrap(), b"Waves");
            assert_eq!(paths(&pool).await, [reviewed[0].from_path.clone()]);
        });
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn changes_a_files_capitalisation_without_adding_a_collision_suffix() {
        block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let pool = open_db(dir.path()).await;
            let root = dir.path().join("library");
            let folder = add_folder(&pool, &root).await;
            let from = root.join("Nature").join("Waves.wav");
            add_recording(&pool, folder, &from, "library", "present", "waves").await;
            let reviewed = preview(&pool).await;
            let to = root.join("Nature").join("waves.wav");
            assert_eq!(Path::new(&reviewed[0].to_path), to);
            let result = apply_moves(&pool, TEMPLATE.into(), reviewed.clone(), PEAK_PREFIX)
                .await
                .unwrap();
            assert_eq!(result.moved, reviewed);
            let names: Vec<_> = fs::read_dir(to.parent().unwrap())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            assert_eq!(names, ["waves.wav"]);
        });
    }

    #[test]
    fn never_replaces_a_file_that_appears_at_the_destination() {
        let dir = tempfile::tempdir().unwrap();
        let from = dir.path().join("one.wav");
        let to = dir.path().join("two.wav");
        fs::write(&from, b"source").unwrap();
        fs::write(&to, b"existing destination").unwrap();
        let version = file_version::for_path(&from).unwrap();
        assert!(rename_recording(dir.path(), &from, &to, &version).is_err());
        assert_eq!(fs::read(&from).unwrap(), b"source");
        assert_eq!(fs::read(&to).unwrap(), b"existing destination");
    }

    #[test]
    fn keeps_each_row_with_its_file_when_a_database_write_fails_midway() {
        block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let pool = open_db(dir.path()).await;
            let root = dir.path().join("library");
            let folder = add_folder(&pool, &root).await;
            let one = root.join("old").join("one.wav");
            let two = root.join("old").join("two.wav");
            let three = root.join("old").join("three.wav");
            add_recording(&pool, folder, &one, "library", "present", "One").await;
            add_recording(&pool, folder, &two, "library", "present", "Two").await;
            add_recording(&pool, folder, &three, "library", "present", "Three").await;
            sqlx::query("UPDATE recordings SET location = title")
                .execute(&pool)
                .await
                .unwrap();
            let reviewed = preview(&pool).await;
            sqlx::query(
                "CREATE TRIGGER fail_move BEFORE UPDATE OF file_version ON recordings
                 WHEN OLD.title = 'Two' BEGIN SELECT RAISE(ABORT, 'test write failure'); END",
            )
            .execute(&pool)
            .await
            .unwrap();

            let result = apply_moves(&pool, TEMPLATE.into(), reviewed.clone(), PEAK_PREFIX)
                .await
                .unwrap();
            assert_eq!(result.moved, [reviewed[0].clone(), reviewed[2].clone()]);
            assert_eq!(result.issues.len(), 1);
            assert_eq!(result.issues[0].path, reviewed[1].from_path);
            assert!(result.issues[0].error.contains("file was restored"));
            assert_eq!(fs::read(&two).unwrap(), b"Two");
            assert!(!root.join("Two").exists());
            assert!(!one.exists());
            assert!(!three.exists());
            assert_eq!(
                paths(&pool).await,
                [
                    reviewed[0].to_path.clone(),
                    reviewed[1].from_path.clone(),
                    reviewed[2].to_path.clone(),
                ]
            );
        });
    }

    #[cfg(unix)]
    #[test]
    fn rejects_recordings_and_destinations_through_symlinks() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("library");
        let outside = dir.path().join("outside");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&outside).unwrap();
        symlink(&outside, root.join("linked")).unwrap();
        let original = outside.join("take.wav");
        fs::write(&original, b"outside").unwrap();
        let version = file_version::for_path(&original).unwrap();
        assert!(rename_recording(
            &root,
            &root.join("linked").join("take.wav"),
            &root.join("take.wav"),
            &version
        )
        .is_err());

        let source = root.join("valid.wav");
        fs::write(&source, b"inside").unwrap();
        let version = file_version::for_path(&source).unwrap();
        assert!(rename_recording(
            &root,
            &source,
            &root.join("linked").join("new.wav"),
            &version
        )
        .is_err());
        assert_eq!(fs::read(&source).unwrap(), b"inside");
        assert_eq!(fs::read(&original).unwrap(), b"outside");
        assert!(!outside.join("new.wav").exists());
    }
}
