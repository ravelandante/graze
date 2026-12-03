use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection, Executor, SqliteConnection};
use std::path::Path;
use tauri::Manager;

const DATABASE_FILE: &str = "graze.db";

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
        0..=4 => {
            if version == 0 {
                migrate_v1(&mut transaction).await?;
            }
            if version < 2 {
                sqlx::query("ALTER TABLE recordings ADD COLUMN peaks_version TEXT")
                    .execute(&mut *transaction)
                    .await?;
            }
            if version < 3 {
                sqlx::query("ALTER TABLE recordings ADD COLUMN file_version TEXT")
                    .execute(&mut *transaction)
                    .await?;
            }
            if version < 4 {
                // MP3 rows imported before probe tags were read need a metadata refresh.
                sqlx::query(
                    "UPDATE recordings SET file_version = NULL
                     WHERE file_version IS NOT NULL
                       AND lower(substr(file_path, -4)) = '.mp3'",
                )
                .execute(&mut *transaction)
                .await?;
                sqlx::query("PRAGMA user_version = 4")
                    .execute(&mut *transaction)
                    .await?;
            }
        }
        _ => return Err(format!("Unsupported library database version {version}").into()),
    }
    transaction.commit().await?;
    Ok(())
}

async fn migrate_v1(connection: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    connection
        .execute(
            "CREATE TABLE IF NOT EXISTS recordings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            file_path TEXT UNIQUE NOT NULL,
            file_name TEXT NOT NULL,
            title TEXT,
            artist TEXT,
            comment TEXT,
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
            peaks TEXT,
            status TEXT NOT NULL DEFAULT 'present',
            imported_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS watched_folders (
            path TEXT PRIMARY KEY NOT NULL
        );
        CREATE TABLE IF NOT EXISTS collections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            description TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS recording_collections (
            recording_id INTEGER NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
            collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
            PRIMARY KEY (recording_id, collection_id)
        );
        CREATE TABLE IF NOT EXISTS recording_edits (
            recording_id INTEGER PRIMARY KEY
                REFERENCES recordings(id) ON DELETE CASCADE,
            trim_start REAL,
            trim_end REAL
        );",
        )
        .await?;

    // Unversioned libraries can already have either column from earlier releases.
    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('recordings')")
            .fetch_all(&mut *connection)
            .await?;
    if !columns.iter().any(|name| name == "peaks") {
        sqlx::query("ALTER TABLE recordings ADD COLUMN peaks TEXT")
            .execute(&mut *connection)
            .await?;
    }
    if !columns.iter().any(|name| name == "status") {
        sqlx::query("ALTER TABLE recordings ADD COLUMN status TEXT NOT NULL DEFAULT 'present'")
            .execute(&mut *connection)
            .await?;
        if columns.iter().any(|name| name == "missing") {
            sqlx::query("UPDATE recordings SET status = 'missing' WHERE missing = 1")
                .execute(&mut *connection)
                .await?;
        }
    }

    // Earlier releases created this search index but never populated or queried it.
    sqlx::query("DROP TABLE IF EXISTS recordings_fts")
        .execute(connection)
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

    async fn migrate_in_parallel(path: &Path) {
        let tasks: Vec<_> = (0..4)
            .map(|_| {
                let path = path.to_owned();
                spawn(async move {
                    migrate(&path).await.unwrap();
                    let mut connection = open(&path).await;
                    sqlx::query("SELECT id FROM collections")
                        .fetch_all(&mut connection)
                        .await
                        .unwrap();
                    assert_eq!(version(&mut connection).await, 4);
                })
            })
            .collect();
        for task in tasks {
            task.await.unwrap();
        }
    }

    #[test]
    fn upgrades_version_one_peaks_as_unverified() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(DATABASE_FILE);
        block_on(async {
            let mut original = open(&path).await;
            migrate_v1(&mut original).await.unwrap();
            original.execute("PRAGMA user_version = 1").await.unwrap();
            original.execute("INSERT INTO recordings (file_name, file_path, peaks) VALUES ('a.wav', '/a.wav', '[[0.5]]')")
                .await.unwrap();
            original.close().await.unwrap();

            migrate_in_parallel(&path).await;
            let mut migrated = open(&path).await;
            let peaks: (String, Option<String>) =
                sqlx::query_as("SELECT peaks, peaks_version FROM recordings WHERE id = 1")
                    .fetch_one(&mut migrated)
                    .await
                    .unwrap();
            assert_eq!(peaks, ("[[0.5]]".into(), None));
        });
    }

    #[test]
    fn marks_existing_mp3_metadata_for_one_refresh() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(DATABASE_FILE);
        block_on(async {
            let mut original = open(&path).await;
            migrate_v1(&mut original).await.unwrap();
            sqlx::raw_sql(
                "ALTER TABLE recordings ADD COLUMN peaks_version TEXT;
                 ALTER TABLE recordings ADD COLUMN file_version TEXT;
                 PRAGMA user_version = 3;
                 INSERT INTO recordings
                    (id, file_path, file_name, format, file_version, peaks, peaks_version)
                 VALUES
                    (1, '/tagged.MP3', 'tagged.MP3', NULL, 'mp3-v', '[[0.5]]', 'mp3-v'),
                    (2, '/tagged.wav', 'tagged.wav', 'wav', 'wav-v', '[[0.5]]', 'wav-v');",
            )
            .execute(&mut original)
            .await
            .unwrap();
            original.close().await.unwrap();

            migrate_in_parallel(&path).await;
            let mut connection = open(&path).await;
            let versions: Vec<(Option<String>, String)> =
                sqlx::query_as("SELECT file_version, peaks_version FROM recordings ORDER BY id")
                    .fetch_all(&mut connection)
                    .await
                    .unwrap();
            assert_eq!(
                versions,
                [
                    (None, "mp3-v".into()),
                    (Some("wav-v".into()), "wav-v".into())
                ]
            );

            sqlx::query("UPDATE recordings SET file_version = 'mp3-v' WHERE id = 1")
                .execute(&mut connection)
                .await
                .unwrap();
            migrate(&path).await.unwrap();
            let version: String =
                sqlx::query_scalar("SELECT file_version FROM recordings WHERE id = 1")
                    .fetch_one(&mut connection)
                    .await
                    .unwrap();
            assert_eq!(version, "mp3-v");
        });
    }

    const LEGACY_RECORDINGS: &str = "CREATE TABLE recordings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path TEXT UNIQUE NOT NULL,
        file_name TEXT NOT NULL,
        title TEXT,
        notes TEXT,
        missing INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO recordings (id, file_path, file_name, title, notes, missing) VALUES
        (4, '/test/a.wav', 'a.wav', 'Field take', 'Keep this note', 1),
        (5, '/test/b.wav', 'b.wav', 'Second take', NULL, 0);";

    #[test]
    fn initializes_a_fresh_database_with_concurrent_callers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(migrate_in_parallel(&path));
    }

    #[test]
    fn upgrades_unversioned_libraries_and_preserves_existing_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            let mut original = open(&path).await;
            sqlx::raw_sql(LEGACY_RECORDINGS)
                .execute(&mut original)
                .await
                .unwrap();
            sqlx::raw_sql(
                "CREATE TABLE collections (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
                 CREATE TABLE recording_collections (
                    recording_id INTEGER REFERENCES recordings(id),
                    collection_id INTEGER REFERENCES collections(id)
                 );
                 CREATE TABLE recording_edits (
                    recording_id INTEGER PRIMARY KEY REFERENCES recordings(id),
                    trim_start REAL, trim_end REAL
                 );
                 INSERT INTO collections VALUES (2, 'Field work');
                 INSERT INTO recording_collections VALUES (4, 2);
                 INSERT INTO recording_edits VALUES (4, 1.5, 2.5);
                 ALTER TABLE recordings ADD COLUMN peaks TEXT;
                 UPDATE recordings SET peaks = '[[0.5]]' WHERE id = 4;
                 CREATE VIRTUAL TABLE recordings_fts USING fts5(title);",
            )
            .execute(&mut original)
            .await
            .unwrap();
            original.close().await.unwrap();

            migrate_in_parallel(&path).await;
            let mut migrated = open(&path).await;
            let recording: (String, String, String, String, String, f64, f64) = sqlx::query_as(
                "SELECT r.title, r.notes, r.status, r.peaks, c.name, e.trim_start, e.trim_end
                 FROM recordings r
                 JOIN recording_collections rc ON rc.recording_id = r.id
                 JOIN collections c ON c.id = rc.collection_id
                 JOIN recording_edits e ON e.recording_id = r.id
                 WHERE r.id = 4",
            )
            .fetch_one(&mut migrated)
            .await
            .unwrap();
            assert_eq!(
                recording,
                (
                    "Field take".into(),
                    "Keep this note".into(),
                    "missing".into(),
                    "[[0.5]]".into(),
                    "Field work".into(),
                    1.5,
                    2.5
                )
            );
            let status: String = sqlx::query_scalar("SELECT status FROM recordings WHERE id = 5")
                .fetch_one(&mut migrated)
                .await
                .unwrap();
            assert_eq!(status, "present");
            let old_index: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_schema WHERE name = 'recordings_fts'",
            )
            .fetch_one(&mut migrated)
            .await
            .unwrap();
            assert_eq!(old_index, 0);
        });
    }

    #[test]
    fn rolls_back_a_failed_migration_before_retrying() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            let mut connection = open(&path).await;
            sqlx::raw_sql(LEGACY_RECORDINGS)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::query("CREATE VIEW recordings_fts AS SELECT title FROM recordings")
                .execute(&mut connection)
                .await
                .unwrap();

            let error = migrate(&path).await.unwrap_err();
            assert!(error.to_string().contains("use DROP VIEW"), "{error}");
            assert_eq!(version(&mut connection).await, 0);
            let added_columns: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM pragma_table_info('recordings') WHERE name IN ('status', 'peaks')",
            )
            .fetch_one(&mut connection)
            .await
            .unwrap();
            assert_eq!(added_columns, 0);

            sqlx::query("DROP VIEW recordings_fts")
                .execute(&mut connection)
                .await
                .unwrap();
            migrate(&path).await.unwrap();
            assert_eq!(version(&mut connection).await, 4);
            let recording: (String, Option<String>) =
                sqlx::query_as("SELECT status, peaks FROM recordings WHERE id = 4")
                    .fetch_one(&mut connection)
                    .await
                    .unwrap();
            assert_eq!(recording, ("missing".into(), None));
        });
    }
}
