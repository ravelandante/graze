use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection, Executor, SqliteConnection};
use std::path::Path;
use tauri::Manager;

// The redesign started a new file so the pre-redesign graze.db is never read or altered.
const DATABASE_FILE: &str = "library.db";
const SCHEMA_VERSION: i64 = 2;

#[tauri::command]
pub async fn prepare_database(app: tauri::AppHandle) -> Result<String, String> {
    let directory = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    migrate(&directory.join(DATABASE_FILE))
        .await
        .map_err(|e| e.to_string())?;
    Ok(format!("sqlite:{DATABASE_FILE}"))
}

async fn migrate(path: &Path) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut connection = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .connect()
        .await?;
    // Take the write lock before reading the version so another connection cannot migrate it first.
    let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut *transaction)
        .await?;

    match version {
        0 => create_schema(&mut transaction).await?,
        1 => {
            transaction
                .execute("ALTER TABLE recordings ADD COLUMN loudness_lufs REAL")
                .await?;
        }
        SCHEMA_VERSION => {}
        _ => return Err(format!("Unsupported library database version {version}").into()),
    }
    if version != SCHEMA_VERSION {
        sqlx::query(&format!("PRAGMA user_version = {SCHEMA_VERSION}"))
            .execute(&mut *transaction)
            .await?;
    }
    transaction.commit().await?;
    Ok(())
}

async fn create_schema(connection: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    connection
        .execute(
            "CREATE TABLE library_folders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            path TEXT UNIQUE NOT NULL,
            is_default INTEGER NOT NULL DEFAULT 0,
            added_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX library_folders_single_default
            ON library_folders (is_default) WHERE is_default = 1;
        CREATE TABLE recordings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            library_folder_id INTEGER NOT NULL REFERENCES library_folders(id) ON DELETE CASCADE,
            file_path TEXT UNIQUE NOT NULL,
            file_name TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'inbox'
                CHECK (status IN ('inbox', 'library', 'rejected')),
            presence TEXT NOT NULL DEFAULT 'present'
                CHECK (presence IN ('present', 'missing', 'offline')),
            title TEXT,
            notes TEXT,
            location TEXT,
            mic TEXT,
            perspective TEXT,
            artist TEXT,
            originator TEXT,
            originator_reference TEXT,
            time_reference INTEGER,
            bwf_description TEXT,
            recorded_at TEXT,
            duration_seconds REAL,
            sample_rate INTEGER,
            bit_depth INTEGER,
            channels INTEGER,
            format TEXT,
            file_size_bytes INTEGER,
            file_version TEXT,
            peaks TEXT,
            peaks_version TEXT,
            loudness_lufs REAL,
            imported_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX recordings_library_folder ON recordings (library_folder_id);
        CREATE TABLE collections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            description TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE recording_collections (
            recording_id INTEGER NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
            collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
            PRIMARY KEY (recording_id, collection_id)
        );
        CREATE TABLE tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE NOT NULL COLLATE NOCASE
        );
        CREATE TABLE recording_tags (
            recording_id INTEGER NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
            tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (recording_id, tag_id)
        );
        CREATE INDEX recording_tags_tag ON recording_tags (tag_id);
        CREATE TABLE settings (
            key TEXT PRIMARY KEY NOT NULL,
            value TEXT NOT NULL
        );",
        )
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::async_runtime::{block_on, spawn};

    async fn open(path: &Path) -> SqliteConnection {
        SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .connect()
            .await
            .unwrap()
    }

    async fn version(connection: &mut SqliteConnection) -> i64 {
        sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(connection)
            .await
            .unwrap()
    }

    #[test]
    fn initializes_a_fresh_database_with_concurrent_callers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            let tasks: Vec<_> = (0..4)
                .map(|_| {
                    let path = path.clone();
                    spawn(async move { migrate(&path).await.unwrap() })
                })
                .collect();
            for task in tasks {
                task.await.unwrap();
            }
            let mut connection = open(&path).await;
            assert_eq!(version(&mut connection).await, SCHEMA_VERSION);
            let tables: Vec<String> = sqlx::query_scalar(
                "SELECT name FROM sqlite_schema
                 WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .fetch_all(&mut connection)
            .await
            .unwrap();
            assert_eq!(
                tables,
                [
                    "collections",
                    "library_folders",
                    "recording_collections",
                    "recording_tags",
                    "recordings",
                    "settings",
                    "tags"
                ]
            );
        });
    }

    #[test]
    fn keeps_existing_rows_when_migrating_loudness() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let mut connection = open(&path).await;
            sqlx::raw_sql(
                "ALTER TABLE recordings DROP COLUMN loudness_lufs;
                 PRAGMA user_version = 1;
                 INSERT INTO library_folders (path) VALUES ('/library');
                 INSERT INTO recordings (library_folder_id, file_path, file_name)
                 VALUES (1, '/library/a.wav', 'a.wav');",
            )
            .execute(&mut connection)
            .await
            .unwrap();
            migrate(&path).await.unwrap();
            migrate(&path).await.unwrap();
            assert_eq!(version(&mut connection).await, SCHEMA_VERSION);
            let row: (String, String, Option<f64>) = sqlx::query_as(
                "SELECT status, presence, loudness_lufs
                 FROM recordings WHERE file_path = '/library/a.wav'",
            )
            .fetch_one(&mut connection)
            .await
            .unwrap();
            assert_eq!(row, ("inbox".into(), "present".into(), None));
        });
    }

    #[test]
    fn rejects_unknown_versions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            let mut connection = open(&path).await;
            connection
                .execute("PRAGMA user_version = 99")
                .await
                .unwrap();
            let error = migrate(&path).await.unwrap_err();
            assert!(error.to_string().contains("version 99"), "{error}");
        });
    }
}
