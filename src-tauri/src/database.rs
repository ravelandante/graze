use crate::catalogue::Point;
use crate::gazetteer::{self, Places};
use crate::peaks;
use crate::relink::relink_recordings;
use serde::Deserialize;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection, Executor, SqliteConnection, SqlitePool};
use std::collections::BTreeMap;
use std::path::Path;
use tauri::Manager;
use tauri_plugin_sql::{DbInstances, DbPool};

// The redesign started a new file so the pre-redesign graze.db is never read or altered.
const DATABASE_FILE: &str = "library.db";
const SCHEMA_VERSION: i64 = 13;
const POINT_COLUMNS: [&str; 2] = [
    "latitude REAL CHECK (latitude BETWEEN -90 AND 90)",
    "longitude REAL CHECK ((longitude IS NULL) = (latitude IS NULL) AND longitude BETWEEN -180 AND 180)",
];
// A pin follows its name only when the last recording using it is renamed, because changing
// one recording among several corrects that recording rather than renaming the place.
const LOCATIONS_SCHEMA: &str = "CREATE TABLE locations (
        name TEXT PRIMARY KEY NOT NULL,
        latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
        longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180)
    );
    CREATE INDEX recordings_location ON recordings (location);
    CREATE TRIGGER location_pin_follows_rename AFTER UPDATE OF location ON recordings
    WHEN new.location IS NOT NULL AND old.location IS NOT new.location
        AND NOT EXISTS (SELECT 1 FROM recordings WHERE location = old.location)
        AND NOT EXISTS (SELECT 1 FROM locations WHERE name = new.location)
    BEGIN
        UPDATE locations SET name = new.location WHERE name = old.location;
    END;";
const PLACES_SCHEMA: &str = "ALTER TABLE locations ADD COLUMN region TEXT;
    ALTER TABLE locations ADD COLUMN country TEXT;
    ALTER TABLE locations ADD COLUMN continent TEXT;
    ALTER TABLE recordings ADD COLUMN region TEXT;
    ALTER TABLE recordings ADD COLUMN country TEXT;
    ALTER TABLE recordings ADD COLUMN continent TEXT;";
// Points are moved by the scan as well as by pinning, so a moved point is marked stale here
// whichever path moved it, and fill_places looks it up again. A corrected pin keeps its places
// while its nearest place stays in the same country, which nearest_country remembers.
const PLACE_LOOKUP_SCHEMA: &str =
    "ALTER TABLE locations ADD COLUMN places_stale INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE locations ADD COLUMN places_corrected INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE locations ADD COLUMN nearest_country TEXT;
    ALTER TABLE recordings ADD COLUMN places_stale INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE recordings ADD COLUMN places_corrected INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE recordings ADD COLUMN nearest_country TEXT;
    CREATE TRIGGER location_places_follow_pin AFTER UPDATE OF latitude, longitude ON locations
    WHEN old.latitude IS NOT new.latitude OR old.longitude IS NOT new.longitude
    BEGIN
        UPDATE locations SET places_stale = 1 WHERE name = new.name;
    END;
    CREATE TRIGGER recording_places_follow_point AFTER UPDATE OF latitude, longitude ON recordings
    WHEN old.latitude IS NOT new.latitude OR old.longitude IS NOT new.longitude
    BEGIN
        UPDATE recordings SET places_stale = 1 WHERE id = new.id;
    END;";
// A dynamic collection's members are computed from its saved view, a JSON search and
// filters read by src/lib/dynamicCollections.ts, so it has no membership table.
const DYNAMIC_COLLECTIONS_SCHEMA: &str = "CREATE TABLE dynamic_collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        view TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );";

#[tauri::command]
pub async fn prepare_database(app: tauri::AppHandle) -> Result<String, String> {
    let directory = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    migrate(&directory.join(DATABASE_FILE))
        .await
        .map_err(|e| e.to_string())?;
    Ok(format!("sqlite:{DATABASE_FILE}"))
}

#[tauri::command]
pub async fn set_recordings_tag(
    instances: tauri::State<'_, DbInstances>,
    recording_ids: Vec<i64>,
    name: String,
    attached: bool,
) -> Result<BTreeMap<i64, Vec<String>>, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Tag name is empty".into());
    }
    let pool = library_pool(&instances).await?;
    update_recordings_tag(&pool, &recording_ids, name, attached)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn pin_location(
    instances: tauri::State<'_, DbInstances>,
    name: String,
    point: Option<Point>,
) -> Result<Option<Places>, String> {
    let pool = library_pool(&instances).await?;
    save_location_pin(&pool, &name, point.as_ref())
        .await
        .map_err(|error| error.to_string())
}

async fn save_location_pin(
    pool: &SqlitePool,
    name: &str,
    point: Option<&Point>,
) -> Result<Option<Places>, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    let Some(point) = point else {
        sqlx::query("DELETE FROM locations WHERE name = ?")
            .bind(name)
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        return Ok(None);
    };
    sqlx::query(
        "INSERT INTO locations (name, latitude, longitude) VALUES (?1, ?2, ?3)
         ON CONFLICT(name) DO UPDATE SET latitude = ?2, longitude = ?3",
    )
    .bind(name)
    .bind(point.latitude)
    .bind(point.longitude)
    .execute(&mut *transaction)
    .await?;
    fill_places(&mut transaction).await?;
    let places = PinTarget::Location { name: name.into() }
        .places(&mut transaction)
        .await?;
    transaction.commit().await?;
    Ok(places)
}

#[tauri::command]
pub async fn set_recordings_point(
    instances: tauri::State<'_, DbInstances>,
    ids: Vec<i64>,
    point: Option<Point>,
) -> Result<Option<Places>, String> {
    let pool = library_pool(&instances).await?;
    save_recordings_point(&pool, &ids, point.as_ref())
        .await
        .map_err(|error| error.to_string())
}

async fn save_recordings_point(
    pool: &SqlitePool,
    ids: &[i64],
    point: Option<&Point>,
) -> Result<Option<Places>, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    sqlx::query(
        "UPDATE recordings SET latitude = ?, longitude = ?, catalogue_dirty = 1
         WHERE id IN (SELECT value FROM json_each(?))",
    )
    .bind(point.map(|point| point.latitude))
    .bind(point.map(|point| point.longitude))
    .bind(serde_json::json!(ids).to_string())
    .execute(&mut *transaction)
    .await?;
    fill_places(&mut transaction).await?;
    let places = PinTarget::Recordings { ids: ids.to_vec() }
        .places(&mut transaction)
        .await?;
    transaction.commit().await?;
    Ok(places)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum PinTarget {
    Location { name: String },
    Recordings { ids: Vec<i64> },
}

impl PinTarget {
    // The pinned rows as a table and a condition with one parameter. Recordings without their own
    // point use their location's places, so they are left out.
    fn rows(&self) -> (&'static str, &'static str, String) {
        match self {
            Self::Location { name } => ("locations", "name = ?", name.clone()),
            Self::Recordings { ids } => (
                "recordings",
                "id IN (SELECT value FROM json_each(?)) AND latitude IS NOT NULL",
                serde_json::json!(ids).to_string(),
            ),
        }
    }

    // The rows share a point, so the first one's places are everyone's.
    async fn places(
        &self,
        connection: &mut SqliteConnection,
    ) -> Result<Option<Places>, sqlx::Error> {
        let (table, condition, parameter) = self.rows();
        let row: Option<(String, String, String)> = sqlx::query_as(&format!(
            "SELECT region, country, continent FROM {table} WHERE {condition} LIMIT 1"
        ))
        .bind(parameter)
        .fetch_optional(&mut *connection)
        .await?;
        Ok(row.map(|(region, country, continent)| Places {
            region,
            country,
            continent,
        }))
    }
}

// Without places, the correction is dropped and the nearest place's are looked up again.
#[tauri::command]
pub async fn correct_places(
    instances: tauri::State<'_, DbInstances>,
    target: PinTarget,
    places: Option<Places>,
) -> Result<Option<Places>, String> {
    if places
        .as_ref()
        .is_some_and(|places| !gazetteer::is_known(places))
    {
        return Err("Pick the places from the lists".into());
    }
    let pool = library_pool(&instances).await?;
    save_places_correction(&pool, &target, places.as_ref())
        .await
        .map_err(|error| error.to_string())
}

async fn save_places_correction(
    pool: &SqlitePool,
    target: &PinTarget,
    places: Option<&Places>,
) -> Result<Option<Places>, sqlx::Error> {
    let (table, condition, parameter) = target.rows();
    let mut transaction = pool.begin().await?;
    match places {
        Some(places) => {
            sqlx::query(&format!(
                "UPDATE {table} SET region = ?, country = ?, continent = ?, places_corrected = 1
                 WHERE {condition}"
            ))
            .bind(&places.region)
            .bind(&places.country)
            .bind(&places.continent)
            .bind(parameter)
            .execute(&mut *transaction)
            .await?;
        }
        None => {
            sqlx::query(&format!(
                "UPDATE {table} SET places_corrected = 0, places_stale = 1 WHERE {condition}"
            ))
            .bind(parameter)
            .execute(&mut *transaction)
            .await?;
            fill_places(&mut transaction).await?;
        }
    }
    let places = target.places(&mut transaction).await?;
    transaction.commit().await?;
    Ok(places)
}

// The nearest town is looked up off the async threads, since the first lookup also decompresses
// and indexes the gazetteer.
pub(crate) async fn fill_places(connection: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    // Location pins always have a point, so only recordings lose theirs.
    sqlx::query(
        "UPDATE recordings SET region = NULL, country = NULL, continent = NULL,
            places_corrected = 0, nearest_country = NULL, places_stale = 0
         WHERE places_stale AND latitude IS NULL",
    )
    .execute(&mut *connection)
    .await?;
    let mut stale = Vec::new();
    for table in ["locations", "recordings"] {
        let rows: Vec<(i64, f64, f64)> = sqlx::query_as(&format!(
            "SELECT rowid, latitude, longitude FROM {table} WHERE places_stale"
        ))
        .fetch_all(&mut *connection)
        .await?;
        stale.extend(rows.into_iter().map(|row| (table, row)));
    }
    if stale.is_empty() {
        return Ok(());
    }
    let found = tauri::async_runtime::spawn_blocking(move || {
        stale
            .into_iter()
            .map(|(table, (rowid, latitude, longitude))| {
                let places = gazetteer::places_at(&Point {
                    latitude,
                    longitude,
                });
                (table, rowid, places)
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|error| sqlx::Error::Protocol(error.to_string()))?;
    // SET reads the row as it was, so each CASE compares against the previous nearest country.
    for (table, rowid, places) in found {
        sqlx::query(&format!(
            "UPDATE {table} SET
                region = CASE WHEN places_corrected AND nearest_country IS ?2 THEN region ELSE ?3 END,
                country = CASE WHEN places_corrected AND nearest_country IS ?2 THEN country ELSE ?2 END,
                continent = CASE WHEN places_corrected AND nearest_country IS ?2 THEN continent ELSE ?4 END,
                places_corrected = places_corrected AND nearest_country IS ?2,
                nearest_country = ?2,
                places_stale = 0
             WHERE rowid = ?1"
        ))
        .bind(rowid)
        .bind(places.country)
        .bind(places.region)
        .bind(places.continent)
        .execute(&mut *connection)
        .await?;
    }
    Ok(())
}

pub(crate) async fn library_pool(instances: &DbInstances) -> Result<SqlitePool, String> {
    let instances = instances.0.read().await;
    let Some(DbPool::Sqlite(pool)) = instances.get(&format!("sqlite:{DATABASE_FILE}")) else {
        return Err("Library database is not open".into());
    };
    Ok(pool.clone())
}

#[tauri::command]
pub async fn upsert_recordings(
    instances: tauri::State<'_, DbInstances>,
    recordings: Vec<serde_json::Value>,
    audio_hashes: Vec<serde_json::Value>,
    separator: String,
    peak_format_prefix: String,
    allow_relink: bool,
) -> Result<(), String> {
    let pool = library_pool(&instances).await?;
    upsert_recording_metadata(
        &pool,
        &recordings,
        &audio_hashes,
        &separator,
        &peak_format_prefix,
        allow_relink,
    )
    .await
    .map_err(|error| error.to_string())
}

async fn upsert_recording_metadata(
    pool: &SqlitePool,
    recordings: &[serde_json::Value],
    audio_hashes: &[serde_json::Value],
    separator: &str,
    peak_format_prefix: &str,
    allow_relink: bool,
) -> Result<(), sqlx::Error> {
    let mut transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
    if !audio_hashes.is_empty() {
        sqlx::query(
            "UPDATE recordings SET audio_hash = hashes.value ->> '$.audioHash',
                 original_audio_hash = COALESCE(original_audio_hash, hashes.value ->> '$.audioHash'),
                 original_file_size_bytes = CASE WHEN original_audio_hash IS NULL THEN file_size_bytes ELSE original_file_size_bytes END,
                 original_duration_seconds = CASE WHEN original_audio_hash IS NULL THEN duration_seconds ELSE original_duration_seconds END,
                 original_time_reference = CASE WHEN original_audio_hash IS NULL THEN time_reference ELSE original_time_reference END
             FROM json_each(?) AS hashes
             WHERE file_path = hashes.value ->> '$.filePath'
               AND file_version = hashes.value ->> '$.fileVersion'",
        )
        .bind(serde_json::json!(audio_hashes).to_string())
        .execute(&mut *transaction)
        .await?;
    }
    if recordings.is_empty() {
        return transaction.commit().await;
    }
    let relinked = if allow_relink {
        relink_recordings(&mut transaction, recordings, separator).await?
    } else {
        Default::default()
    };
    let recordings: Vec<_> = recordings
        .iter()
        .filter(|row| {
            row["filePath"]
                .as_str()
                .is_none_or(|path| !relinked.contains(path))
        })
        .collect();
    if recordings.is_empty() {
        return transaction.commit().await;
    }
    sqlx::query(
        r#"INSERT INTO recordings
      (library_folder_id, file_path, file_name, original_file_name, title, artist, notes, originator, originator_reference,
       time_reference, bwf_description, recorded_at, duration_seconds, sample_rate,
       bit_depth, channels, format, file_size_bytes, file_version, audio_hash,
       original_file_size_bytes, original_duration_seconds, original_time_reference, original_audio_hash)
     SELECT
       f.id,
       value ->> '$.filePath', value ->> '$.fileName', value ->> '$.fileName', value ->> '$.title',
       value ->> '$.artist', value ->> '$.notes', value ->> '$.originator',
       value ->> '$.originatorReference', value ->> '$.timeReference',
       value ->> '$.bwfDescription', value ->> '$.recordedAt', value ->> '$.durationSeconds',
       value ->> '$.sampleRate', value ->> '$.bitDepth', value ->> '$.channels',
       value ->> '$.format', value ->> '$.fileSizeBytes', value ->> '$.fileVersion',
       value ->> '$.audioHash',
       value ->> '$.fileSizeBytes', value ->> '$.durationSeconds', value ->> '$.timeReference', value ->> '$.audioHash'
     FROM json_each(?1)
     -- Library folders never overlap, so each path joins at most one folder.
     JOIN library_folders f
       ON substr(value ->> '$.filePath', 1, length(f.path) + 1) = f.path || ?2
     WHERE true
     ON CONFLICT(file_path) DO UPDATE SET
       library_folder_id = excluded.library_folder_id,
       file_name = excluded.file_name,
       title = CASE WHEN catalogue_dirty THEN title ELSE excluded.title END,
       artist = excluded.artist,
       notes = CASE WHEN catalogue_dirty THEN notes ELSE excluded.notes END,
       originator = excluded.originator,
       originator_reference = excluded.originator_reference,
       time_reference = excluded.time_reference,
       bwf_description = excluded.bwf_description,
       recorded_at = excluded.recorded_at,
       duration_seconds = excluded.duration_seconds,
       sample_rate = excluded.sample_rate,
       bit_depth = excluded.bit_depth,
       channels = excluded.channels,
       format = excluded.format,
       file_size_bytes = excluded.file_size_bytes,
       file_version = excluded.file_version,
       audio_hash = excluded.audio_hash,
       original_file_size_bytes = CASE WHEN original_audio_hash IS NULL THEN excluded.file_size_bytes ELSE original_file_size_bytes END,
       original_duration_seconds = CASE WHEN original_audio_hash IS NULL THEN excluded.duration_seconds ELSE original_duration_seconds END,
       original_time_reference = CASE WHEN original_audio_hash IS NULL THEN excluded.time_reference ELSE original_time_reference END,
       original_audio_hash = COALESCE(original_audio_hash, excluded.audio_hash),
       presence = 'present',
       loudness_lufs = CASE WHEN peaks_version = ?3 || excluded.file_version THEN loudness_lufs END,
       sample_peak = CASE WHEN peaks_version = ?3 || excluded.file_version THEN sample_peak END,
       peaks = CASE WHEN peaks_version = ?3 || excluded.file_version THEN peaks END,
       peaks_version = CASE WHEN peaks_version = ?3 || excluded.file_version THEN peaks_version END"#,
    )
    .bind(serde_json::json!(recordings).to_string())
    .bind(separator)
    .bind(peak_format_prefix)
    .execute(&mut *transaction)
    .await?;

    let embedded_rows: Vec<_> = recordings
        .iter()
        .filter(|recording| recording["catalogue"].is_object())
        .collect();
    if embedded_rows.is_empty() {
        return transaction.commit().await;
    }
    let data = serde_json::json!(embedded_rows).to_string();
    // An out-of-range point from a hand-edited file is dropped so the CHECK cannot fail the scan.
    const EMBEDDED: &str = "SELECT r.id, json_extract(item.value, '$.catalogue') AS catalogue,
            coalesce(item.value ->> '$.catalogue.point.latitude' BETWEEN -90 AND 90
              AND item.value ->> '$.catalogue.point.longitude' BETWEEN -180 AND 180, 0) AS point
         FROM json_each(?) AS item JOIN recordings r ON r.file_path = item.value ->> '$.filePath'
         WHERE r.catalogue_dirty = 0";
    let embedded = format!("WITH embedded AS ({EMBEDDED})");
    for statement in [
        "UPDATE recordings SET location = catalogue ->> '$.location', mic = catalogue ->> '$.mic',
                 perspective = catalogue ->> '$.perspective',
                 latitude = CASE WHEN point THEN catalogue ->> '$.point.latitude' END,
                 longitude = CASE WHEN point THEN catalogue ->> '$.point.longitude' END
         FROM embedded WHERE recordings.id = embedded.id",
        "DELETE FROM recording_tags WHERE recording_id IN (SELECT id FROM embedded)",
        "INSERT OR IGNORE INTO tags (name)
         SELECT tag.value FROM embedded JOIN json_each(embedded.catalogue, '$.tags') AS tag",
        "INSERT OR IGNORE INTO recording_tags (recording_id, tag_id)
         SELECT embedded.id, tags.id FROM embedded JOIN json_each(embedded.catalogue, '$.tags') AS tag
         JOIN tags ON tags.name = tag.value",
    ] {
        sqlx::query(&format!("{embedded} {statement}"))
            .bind(&data)
            .execute(&mut *transaction)
            .await?;
    }
    sqlx::query(
        "DELETE FROM tags WHERE NOT EXISTS (SELECT 1 FROM recording_tags WHERE tag_id = tags.id)",
    )
    .execute(&mut *transaction)
    .await?;
    fill_places(&mut transaction).await?;
    transaction.commit().await
}

async fn update_recordings_tag(
    pool: &SqlitePool,
    recording_ids: &[i64],
    name: &str,
    attached: bool,
) -> Result<BTreeMap<i64, Vec<String>>, sqlx::Error> {
    let mut tags: BTreeMap<_, Vec<String>> =
        recording_ids.iter().map(|&id| (id, Vec::new())).collect();
    if tags.is_empty() {
        return Ok(tags);
    }
    let ids = serde_json::json!(recording_ids).to_string();
    let mut transaction = pool.begin().await?;
    sqlx::query(
        "UPDATE recordings
         SET catalogue_dirty = 1
         WHERE id IN (SELECT value FROM json_each(?1))
         AND EXISTS (SELECT 1 FROM recording_tags rt JOIN tags t ON t.id = rt.tag_id
                     WHERE rt.recording_id = recordings.id AND t.name = ?2) != ?3",
    )
    .bind(&ids)
    .bind(name)
    .bind(attached)
    .execute(&mut *transaction)
    .await?;
    if attached {
        sqlx::query("INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING")
            .bind(name)
            .execute(&mut *transaction)
            .await?;
        sqlx::query(
            "INSERT INTO recording_tags (recording_id, tag_id)
             SELECT value, tags.id FROM json_each(?) CROSS JOIN tags WHERE tags.name = ?
             ON CONFLICT(recording_id, tag_id) DO NOTHING",
        )
        .bind(&ids)
        .bind(name)
        .execute(&mut *transaction)
        .await?;
    } else {
        sqlx::query(
            "DELETE FROM recording_tags
             WHERE recording_id IN (SELECT value FROM json_each(?))
             AND tag_id = (SELECT id FROM tags WHERE name = ?)",
        )
        .bind(&ids)
        .bind(name)
        .execute(&mut *transaction)
        .await?;
        sqlx::query(
            "DELETE FROM tags WHERE name = ?
             AND NOT EXISTS (SELECT 1 FROM recording_tags WHERE tag_id = tags.id)",
        )
        .bind(name)
        .execute(&mut *transaction)
        .await?;
    }
    let rows: Vec<(i64, String)> = sqlx::query_as(
        "SELECT rt.recording_id, t.name FROM recording_tags rt JOIN tags t ON t.id = rt.tag_id
         WHERE rt.recording_id IN (SELECT value FROM json_each(?)) ORDER BY t.name",
    )
    .bind(&ids)
    .fetch_all(&mut *transaction)
    .await?;
    transaction.commit().await?;
    for (id, name) in rows {
        tags.entry(id).or_default().push(name);
    }
    Ok(tags)
}

pub(crate) async fn migrate(path: &Path) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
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
    if (1..SCHEMA_VERSION).contains(&version) {
        back_up(path, version).await?;
    }

    match version {
        0 => create_schema(&mut transaction).await?,
        1 => {
            transaction
                .execute("ALTER TABLE recordings ADD COLUMN loudness_lufs REAL")
                .await?;
        }
        2..=SCHEMA_VERSION => {}
        _ => return Err(format!("Unsupported library database version {version}").into()),
    }
    if matches!(version, 1 | 2) {
        transaction
            .execute(
                "ALTER TABLE recordings ADD COLUMN status_before_rejection TEXT
                    CHECK (status_before_rejection IN ('inbox', 'library'))",
            )
            .await?;
    }
    if matches!(version, 1..=3) {
        transaction
            .execute("ALTER TABLE recordings ADD COLUMN catalogue_dirty INTEGER NOT NULL DEFAULT 0")
            .await?;
        transaction
            .execute(
                "UPDATE recordings SET catalogue_dirty = 1
             WHERE location IS NOT NULL OR mic IS NOT NULL OR perspective IS NOT NULL
             OR EXISTS (SELECT 1 FROM recording_tags WHERE recording_id = recordings.id)",
            )
            .await?;
    }
    if matches!(version, 1..=4) {
        transaction
            .execute(
                "ALTER TABLE recordings ADD COLUMN audio_hash TEXT;
                 CREATE INDEX recordings_fingerprint
                    ON recordings (file_size_bytes, duration_seconds, time_reference)",
            )
            .await?;
    }
    if matches!(version, 1..=5) {
        transaction
            .execute(
                "ALTER TABLE recordings ADD COLUMN original_file_name TEXT;
                 UPDATE recordings SET original_file_name = file_name",
            )
            .await?;
    }
    if matches!(version, 1..=6) {
        transaction
            .execute(
                "ALTER TABLE recordings ADD COLUMN original_file_size_bytes INTEGER;
                 ALTER TABLE recordings ADD COLUMN original_duration_seconds REAL;
                 ALTER TABLE recordings ADD COLUMN original_time_reference INTEGER;
                 ALTER TABLE recordings ADD COLUMN original_audio_hash TEXT;
                 UPDATE recordings SET original_file_size_bytes = file_size_bytes,
                    original_duration_seconds = duration_seconds, original_time_reference = time_reference,
                    original_audio_hash = audio_hash WHERE audio_hash IS NOT NULL;
                 CREATE INDEX recordings_original_fingerprint
                    ON recordings (original_file_size_bytes, original_duration_seconds, original_time_reference)
                    WHERE original_audio_hash IS NOT NULL",
            )
            .await?;
    }
    if matches!(version, 1..=7) {
        transaction
            .execute("ALTER TABLE recordings ADD COLUMN sample_peak REAL")
            .await?;
    }
    if matches!(version, 1..=8) {
        convert_json_peaks(&mut transaction).await?;
    }
    if matches!(version, 1..=9) {
        for column in POINT_COLUMNS {
            transaction
                .execute(format!("ALTER TABLE recordings ADD COLUMN {column}").as_str())
                .await?;
        }
        transaction.execute(LOCATIONS_SCHEMA).await?;
    }
    if matches!(version, 1..=10) {
        transaction.execute(DYNAMIC_COLLECTIONS_SCHEMA).await?;
    }
    if matches!(version, 1..=11) {
        transaction.execute(PLACES_SCHEMA).await?;
    }
    if version == 12 {
        transaction
            .execute(
                "DROP TRIGGER location_places_follow_pin;
                 DROP TRIGGER recording_places_follow_point;",
            )
            .await?;
    }
    if matches!(version, 1..=12) {
        transaction.execute(PLACE_LOOKUP_SCHEMA).await?;
    }
    // Also fills in existing pins on upgrade.
    fill_places(&mut transaction).await?;
    if version != SCHEMA_VERSION {
        sqlx::query(&format!("PRAGMA user_version = {SCHEMA_VERSION}"))
            .execute(&mut *transaction)
            .await?;
    }
    transaction.commit().await?;
    Ok(())
}

// Peaks in format 3 were JSON text and become blobs in format 4, which must match
// PEAK_FORMAT_PREFIX in src/lib/db.ts. Older formats were never read again, so they
// are dropped along with any JSON that does not parse, to be recomputed.
async fn convert_json_peaks(connection: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    let mut after = 0;
    loop {
        // Batched so a large library's JSON is never all in memory at once.
        let rows: Vec<(i64, String, String)> = sqlx::query_as(
            "SELECT id, peaks, peaks_version FROM recordings
             WHERE id > ? AND substr(peaks_version, 1, 2) = '3:' AND typeof(peaks) = 'text'
             ORDER BY id LIMIT 200",
        )
        .bind(after)
        .fetch_all(&mut *connection)
        .await?;
        let Some(&(last, ..)) = rows.last() else {
            break;
        };
        after = last;
        for (id, json, version) in rows {
            let peaks = serde_json::from_str::<Vec<Vec<f32>>>(&json)
                .ok()
                .filter(|peaks| peaks::is_usable(peaks));
            let Some(peaks) = peaks else { continue };
            sqlx::query("UPDATE recordings SET peaks = ?, peaks_version = ? WHERE id = ?")
                .bind(peaks::encode(&peaks))
                .bind(format!("4:{}", &version[2..]))
                .bind(id)
                .execute(&mut *connection)
                .await?;
        }
    }
    connection
        .execute(
            "UPDATE recordings SET peaks = NULL, peaks_version = NULL
             WHERE peaks_version IS NOT NULL AND substr(peaks_version, 1, 2) <> '4:'",
        )
        .await?;
    Ok(())
}

// A second connection can still read while the migration holds the write lock, so the copy is
// exactly the pre-migration state. It goes through a partial file so an interrupted copy never
// replaces a good backup.
async fn back_up(
    path: &Path,
    version: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let backup = path.with_file_name(format!("{stem}-v{version}-backup.db"));
    let partial = path.with_file_name(format!("{stem}-v{version}-backup.db.partial"));
    match std::fs::remove_file(&partial) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    let partial_path = partial.to_str().ok_or("Backup path is not valid UTF-8")?;
    let mut connection = SqliteConnectOptions::new().filename(path).connect().await?;
    sqlx::query("VACUUM INTO ?")
        .bind(partial_path)
        .execute(&mut connection)
        .await?;
    connection.close().await?;
    std::fs::rename(&partial, &backup)?;
    Ok(())
}

async fn create_schema(connection: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    connection
        .execute(
            format!("CREATE TABLE library_folders (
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
            original_file_name TEXT,
            status TEXT NOT NULL DEFAULT 'inbox'
                CHECK (status IN ('inbox', 'library', 'rejected')),
            status_before_rejection TEXT
                CHECK (status_before_rejection IN ('inbox', 'library')),
            catalogue_dirty INTEGER NOT NULL DEFAULT 0,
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
            audio_hash TEXT,
            original_file_size_bytes INTEGER,
            original_duration_seconds REAL,
            original_time_reference INTEGER,
            original_audio_hash TEXT,
            peaks BLOB,
            peaks_version TEXT,
            loudness_lufs REAL,
            sample_peak REAL,
            {},
            {},
            imported_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX recordings_library_folder ON recordings (library_folder_id);
        CREATE INDEX recordings_fingerprint ON recordings (file_size_bytes, duration_seconds, time_reference);
        CREATE INDEX recordings_original_fingerprint
            ON recordings (original_file_size_bytes, original_duration_seconds, original_time_reference)
            WHERE original_audio_hash IS NOT NULL;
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
        );
        {LOCATIONS_SCHEMA}
        {DYNAMIC_COLLECTIONS_SCHEMA}
        {PLACES_SCHEMA}
        {PLACE_LOOKUP_SCHEMA}", POINT_COLUMNS[0], POINT_COLUMNS[1])
            .as_str(),
        )
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::async_runtime::{block_on, spawn};

    // Rolls a fresh database back to version 11, before places.
    const DROP_PLACES: &str = "DROP TRIGGER location_places_follow_pin;
        DROP TRIGGER recording_places_follow_point;
        ALTER TABLE recordings DROP COLUMN places_stale;
        ALTER TABLE recordings DROP COLUMN places_corrected;
        ALTER TABLE recordings DROP COLUMN nearest_country;
        ALTER TABLE locations DROP COLUMN places_stale;
        ALTER TABLE locations DROP COLUMN places_corrected;
        ALTER TABLE locations DROP COLUMN nearest_country;
        ALTER TABLE recordings DROP COLUMN region;
        ALTER TABLE recordings DROP COLUMN country;
        ALTER TABLE recordings DROP COLUMN continent;
        ALTER TABLE locations DROP COLUMN region;
        ALTER TABLE locations DROP COLUMN country;
        ALTER TABLE locations DROP COLUMN continent;";

    // Rolls a fresh database back to version 9, before points and dynamic collections, once
    // DROP_PLACES has run.
    const DROP_POINTS: &str = "DROP TABLE dynamic_collections;
        DROP TRIGGER location_pin_follows_rename;
        DROP INDEX recordings_location;
        DROP TABLE locations;
        ALTER TABLE recordings DROP COLUMN longitude;
        ALTER TABLE recordings DROP COLUMN latitude;";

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
    fn tags_are_shared_and_adding_one_is_atomic() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&path))
                .await
                .unwrap();
            sqlx::raw_sql(
                "INSERT INTO library_folders (path) VALUES ('/library');
                 INSERT INTO recordings (library_folder_id, file_path, file_name)
                 VALUES (1, '/library/a.wav', 'a.wav'), (1, '/library/b.wav', 'b.wav');",
            )
            .execute(&pool)
            .await
            .unwrap();

            update_recordings_tag(&pool, &[1], "Rain", true)
                .await
                .unwrap();
            update_recordings_tag(&pool, &[1], "Wind", true)
                .await
                .unwrap();
            let tags = update_recordings_tag(&pool, &[1, 2], "wind", true)
                .await
                .unwrap();
            assert_eq!(tags[&1], ["Rain", "Wind"]);
            assert_eq!(tags[&2], ["Wind"]);
            assert!(update_recordings_tag(&pool, &[1, 999], "Invalid", true)
                .await
                .is_err());
            let tags = update_recordings_tag(&pool, &[1], "WIND", false)
                .await
                .unwrap();
            assert_eq!(tags[&1], ["Rain"]);
            let tags = update_recordings_tag(&pool, &[1, 2], "Wind", false)
                .await
                .unwrap();
            assert_eq!(tags[&1], ["Rain"]);
            assert!(tags[&2].is_empty());
            let names: Vec<String> = sqlx::query_scalar("SELECT name FROM tags")
                .fetch_all(&pool)
                .await
                .unwrap();
            assert_eq!(names, ["Rain"]);
        });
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
                    "dynamic_collections",
                    "library_folders",
                    "locations",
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
            sqlx::raw_sql(DROP_PLACES)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(DROP_POINTS)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(
                "ALTER TABLE recordings DROP COLUMN loudness_lufs;
                 ALTER TABLE recordings DROP COLUMN status_before_rejection;
                 ALTER TABLE recordings DROP COLUMN catalogue_dirty;
                 DROP INDEX recordings_fingerprint;
                 ALTER TABLE recordings DROP COLUMN audio_hash;
                 ALTER TABLE recordings DROP COLUMN original_file_name;
                 DROP INDEX recordings_original_fingerprint;
                 ALTER TABLE recordings DROP COLUMN original_file_size_bytes;
                 ALTER TABLE recordings DROP COLUMN original_duration_seconds;
                 ALTER TABLE recordings DROP COLUMN original_time_reference;
                 ALTER TABLE recordings DROP COLUMN original_audio_hash;
                 ALTER TABLE recordings DROP COLUMN sample_peak;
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
            let row: (String, String, Option<f64>, String) = sqlx::query_as(
                "SELECT status, presence, loudness_lufs, original_file_name
                 FROM recordings WHERE file_path = '/library/a.wav'",
            )
            .fetch_one(&mut connection)
            .await
            .unwrap();
            assert_eq!(
                row,
                ("inbox".into(), "present".into(), None, "a.wav".into())
            );
        });
    }

    #[test]
    fn adds_dynamic_collections() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let mut connection = open(&path).await;
            sqlx::raw_sql(DROP_PLACES)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(
                "DROP TABLE dynamic_collections;
                 PRAGMA user_version = 10;",
            )
            .execute(&mut connection)
            .await
            .unwrap();
            migrate(&path).await.unwrap();
            migrate(&path).await.unwrap();
            assert_eq!(version(&mut connection).await, SCHEMA_VERSION);
            sqlx::query("INSERT INTO dynamic_collections (name, view) VALUES ('Rain', '{}')")
                .execute(&mut connection)
                .await
                .unwrap();
        });
    }

    #[test]
    fn converts_json_peaks_to_blobs() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let mut connection = open(&path).await;
            sqlx::raw_sql(DROP_PLACES)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(DROP_POINTS)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(
                r#"PRAGMA user_version = 8;
                 INSERT INTO library_folders (path) VALUES ('/library');
                 INSERT INTO recordings (library_folder_id, file_path, file_name, peaks, peaks_version)
                 VALUES (1, '/library/a.wav', 'a.wav', '[[0.5,1.0],[0.25,0.0]]', '3:a'),
                        (1, '/library/b.wav', 'b.wav', '[[0.5', '3:b'),
                        (1, '/library/c.wav', 'c.wav', '[[0.5]]', '2:c');"#,
            )
            .execute(&mut connection)
            .await
            .unwrap();
            migrate(&path).await.unwrap();
            let rows: Vec<(Option<Vec<u8>>, Option<String>)> =
                sqlx::query_as("SELECT peaks, peaks_version FROM recordings ORDER BY id")
                    .fetch_all(&mut connection)
                    .await
                    .unwrap();
            assert_eq!(
                rows,
                [
                    (
                        Some(peaks::encode(&[vec![0.5, 1.0], vec![0.25, 0.0]])),
                        Some("4:a".into())
                    ),
                    (None, None),
                    (None, None),
                ]
            );
        });
    }

    async fn pins(
        connection: &mut SqliteConnection,
    ) -> Result<Vec<(String, f64, f64)>, sqlx::Error> {
        sqlx::query_as("SELECT name, latitude, longitude FROM locations ORDER BY name")
            .fetch_all(connection)
            .await
    }

    #[test]
    fn moves_a_pin_only_when_the_last_recording_leaves_its_location() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let mut connection = open(&path).await;
            sqlx::raw_sql(
                "INSERT INTO library_folders (path) VALUES ('/library');
                 INSERT INTO recordings (library_folder_id, file_path, file_name, location, latitude, longitude)
                 VALUES (1, '/library/a.wav', 'a.wav', 'PE', 10, 20),
                        (1, '/library/b.wav', 'b.wav', 'PE', NULL, NULL),
                        (1, '/library/c.wav', 'c.wav', 'Coast', NULL, NULL);
                 INSERT INTO locations (name, latitude, longitude)
                 VALUES ('PE', -33.96, 25.6), ('Coast', 1, 2);
                 UPDATE recordings SET location = 'Gqeberha' WHERE file_name = 'a.wav';",
            )
            .execute(&mut connection)
            .await
            .unwrap();
            assert_eq!(
                pins(&mut connection).await.unwrap(),
                [("Coast".into(), 1.0, 2.0), ("PE".into(), -33.96, 25.6)]
            );

            sqlx::raw_sql(
                "UPDATE recordings SET location = 'Gqeberha' WHERE file_name = 'b.wav';
                 UPDATE recordings SET location = 'Gqeberha' WHERE file_name = 'c.wav';
                 UPDATE locations SET latitude = -34 WHERE name = 'Gqeberha';",
            )
            .execute(&mut connection)
            .await
            .unwrap();
            assert_eq!(
                pins(&mut connection).await.unwrap(),
                [("Coast".into(), 1.0, 2.0), ("Gqeberha".into(), -34.0, 25.6)]
            );
            let own: (f64, f64) = sqlx::query_as(
                "SELECT latitude, longitude FROM recordings WHERE file_name = 'a.wav'",
            )
            .fetch_one(&mut connection)
            .await
            .unwrap();
            assert_eq!(own, (10.0, 20.0));

            for invalid in [
                "UPDATE recordings SET latitude = 1, longitude = NULL WHERE file_name = 'a.wav'",
                "UPDATE recordings SET latitude = NULL, longitude = 1 WHERE file_name = 'a.wav'",
                "UPDATE recordings SET latitude = 91 WHERE file_name = 'a.wav'",
                "UPDATE recordings SET longitude = -181 WHERE file_name = 'a.wav'",
                "INSERT INTO locations (name, latitude, longitude) VALUES ('North', 90.5, 0)",
            ] {
                assert!(
                    sqlx::query(invalid).execute(&mut connection).await.is_err(),
                    "{invalid}"
                );
            }
        });
    }

    fn wicken_fen() -> Places {
        Places {
            region: "England".into(),
            country: "United Kingdom".into(),
            continent: "Europe".into(),
        }
    }

    #[test]
    fn fills_existing_pins_on_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let mut connection = open(&path).await;
            sqlx::raw_sql(DROP_PLACES)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(
                "PRAGMA user_version = 11;
                 INSERT INTO library_folders (path) VALUES ('/library');
                 INSERT INTO recordings (library_folder_id, file_path, file_name, location, latitude, longitude)
                 VALUES (1, '/library/a.wav', 'a.wav', 'Fen', NULL, NULL),
                        (1, '/library/b.wav', 'b.wav', 'Fen', -33.96, 25.6);
                 INSERT INTO locations (name, latitude, longitude) VALUES ('Fen', 52.3074, 0.2905);",
            )
            .execute(&mut connection)
            .await
            .unwrap();
            migrate(&path).await.unwrap();
            let location = PinTarget::Location { name: "Fen".into() }
                .places(&mut connection)
                .await
                .unwrap();
            assert_eq!(location, Some(wicken_fen()));
            let recordings: Vec<(Option<String>, Option<String>)> =
                sqlx::query_as("SELECT country, continent FROM recordings ORDER BY file_name")
                    .fetch_all(&mut connection)
                    .await
                    .unwrap();
            assert_eq!(
                recordings,
                [
                    (None, None),
                    (Some("South Africa".into()), Some("Africa".into()))
                ]
            );
        });
    }

    #[test]
    fn looks_places_up_again_when_a_pin_moves() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&path))
                .await
                .unwrap();
            sqlx::raw_sql(
                "INSERT INTO library_folders (path) VALUES ('/library');
                 INSERT INTO recordings (library_folder_id, file_path, file_name)
                 VALUES (1, '/library/a.wav', 'a.wav'), (1, '/library/b.wav', 'b.wav');",
            )
            .execute(&pool)
            .await
            .unwrap();
            let fen = Point {
                latitude: 52.3074,
                longitude: 0.2905,
            };
            let gqeberha = Point {
                latitude: -33.96,
                longitude: 25.6,
            };

            let pinned = save_location_pin(&pool, "Fen", Some(&fen)).await.unwrap();
            assert_eq!(pinned, Some(wicken_fen()));
            let moved = save_location_pin(&pool, "Fen", Some(&gqeberha))
                .await
                .unwrap();
            assert_eq!(moved.unwrap().country, "South Africa");
            assert_eq!(save_location_pin(&pool, "Fen", None).await.unwrap(), None);

            let own = save_recordings_point(&pool, &[1, 2], Some(&fen))
                .await
                .unwrap();
            assert_eq!(own, Some(wicken_fen()));
            // The scan writes points straight from the file, so the trigger has to clear them.
            sqlx::query("UPDATE recordings SET latitude = -33.96, longitude = 25.6 WHERE id = 2")
                .execute(&pool)
                .await
                .unwrap();
            let mut connection = pool.acquire().await.unwrap();
            fill_places(&mut connection).await.unwrap();
            assert_eq!(
                save_recordings_point(&pool, &[1], None).await.unwrap(),
                None
            );
            let countries: Vec<Option<String>> =
                sqlx::query_scalar("SELECT country FROM recordings ORDER BY id")
                    .fetch_all(&mut *connection)
                    .await
                    .unwrap();
            assert_eq!(countries, [None, Some("South Africa".into())]);
        });
    }

    #[test]
    fn keeps_a_correction_while_the_pin_stays_in_its_country() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&path))
                .await
                .unwrap();
            sqlx::raw_sql(
                "INSERT INTO library_folders (path) VALUES ('/library');
                 INSERT INTO recordings (library_folder_id, file_path, file_name, location)
                 VALUES (1, '/library/a.wav', 'a.wav', 'Fen');",
            )
            .execute(&pool)
            .await
            .unwrap();
            let fen = PinTarget::Location { name: "Fen".into() };
            let at = |latitude, longitude| Point {
                latitude,
                longitude,
            };
            let wales = Places {
                region: "Wales".into(),
                country: "United Kingdom".into(),
                continent: "Europe".into(),
            };
            save_location_pin(&pool, "Fen", Some(&at(52.3074, 0.2905)))
                .await
                .unwrap();

            let corrected = save_places_correction(&pool, &fen, Some(&wales))
                .await
                .unwrap();
            assert_eq!(corrected.as_ref(), Some(&wales));
            let nudged = save_location_pin(&pool, "Fen", Some(&at(52.31, 0.29)))
                .await
                .unwrap();
            assert_eq!(nudged.as_ref(), Some(&wales));
            let moved = save_location_pin(&pool, "Fen", Some(&at(-33.96, 25.6)))
                .await
                .unwrap();
            assert_eq!(moved.unwrap().country, "South Africa");

            save_location_pin(&pool, "Fen", Some(&at(52.3074, 0.2905)))
                .await
                .unwrap();
            save_places_correction(&pool, &fen, Some(&wales))
                .await
                .unwrap();
            let restored = save_places_correction(&pool, &fen, None).await.unwrap();
            assert_eq!(restored, Some(wicken_fen()));

            // A recording without its own point shows its location's places, which stay put.
            let unpinned = PinTarget::Recordings { ids: vec![1] };
            let corrected = save_places_correction(&pool, &unpinned, Some(&wales))
                .await
                .unwrap();
            assert_eq!(corrected, None);
            let country: Option<String> = sqlx::query_scalar("SELECT country FROM recordings")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(country, None);
        });
    }

    #[test]
    fn keeps_version_12_places_when_upgrading() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let mut connection = open(&path).await;
            sqlx::raw_sql(
                "DROP TRIGGER location_places_follow_pin;
                 DROP TRIGGER recording_places_follow_point;
                 ALTER TABLE recordings DROP COLUMN places_stale;
                 ALTER TABLE recordings DROP COLUMN places_corrected;
                 ALTER TABLE recordings DROP COLUMN nearest_country;
                 ALTER TABLE locations DROP COLUMN places_stale;
                 ALTER TABLE locations DROP COLUMN places_corrected;
                 ALTER TABLE locations DROP COLUMN nearest_country;
                 CREATE TRIGGER location_places_follow_pin AFTER UPDATE OF latitude ON locations
                 BEGIN SELECT 1; END;
                 CREATE TRIGGER recording_places_follow_point AFTER UPDATE OF latitude ON recordings
                 BEGIN SELECT 1; END;
                 PRAGMA user_version = 12;
                 INSERT INTO locations (name, latitude, longitude, region, country, continent)
                 VALUES ('Fen', 52.3074, 0.2905, 'England', 'United Kingdom', 'Europe');",
            )
            .execute(&mut connection)
            .await
            .unwrap();
            migrate(&path).await.unwrap();
            assert_eq!(version(&mut connection).await, SCHEMA_VERSION);
            let row: (String, bool, bool) = sqlx::query_as(
                "SELECT nearest_country, places_stale, places_corrected FROM locations",
            )
            .fetch_one(&mut connection)
            .await
            .unwrap();
            assert_eq!(row, ("United Kingdom".into(), false, false));
        });
    }

    #[test]
    fn ignores_an_embedded_point_out_of_range() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&path))
                .await
                .unwrap();
            sqlx::query("INSERT INTO library_folders (path) VALUES ('/library')")
                .execute(&pool)
                .await
                .unwrap();
            let row = |name: &str, latitude: f64| {
                serde_json::json!({
                    "filePath": format!("/library/{name}"),
                    "fileName": name,
                    "catalogue": {
                        "tags": [],
                        "location": "Coast",
                        "point": { "latitude": latitude, "longitude": 25.6 },
                    },
                })
            };
            upsert_recording_metadata(
                &pool,
                &[row("a.wav", -33.96), row("b.wav", 91.0)],
                &[],
                "/",
                "2:",
                false,
            )
            .await
            .unwrap();
            let points: Vec<(Option<f64>, Option<f64>)> =
                sqlx::query_as("SELECT latitude, longitude FROM recordings ORDER BY file_name")
                    .fetch_all(&pool)
                    .await
                    .unwrap();
            assert_eq!(points, [(Some(-33.96), Some(25.6)), (None, None)]);
        });
    }

    #[test]
    fn migrates_rejected_recordings_without_inventing_a_previous_status() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        block_on(async {
            migrate(&path).await.unwrap();
            let mut connection = open(&path).await;
            sqlx::raw_sql(DROP_PLACES)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(DROP_POINTS)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(
                "ALTER TABLE recordings DROP COLUMN status_before_rejection;
                 ALTER TABLE recordings DROP COLUMN catalogue_dirty;
                 DROP INDEX recordings_fingerprint;
                 ALTER TABLE recordings DROP COLUMN audio_hash;
                 ALTER TABLE recordings DROP COLUMN original_file_name;
                 DROP INDEX recordings_original_fingerprint;
                 ALTER TABLE recordings DROP COLUMN original_file_size_bytes;
                 ALTER TABLE recordings DROP COLUMN original_duration_seconds;
                 ALTER TABLE recordings DROP COLUMN original_time_reference;
                 ALTER TABLE recordings DROP COLUMN original_audio_hash;
                 ALTER TABLE recordings DROP COLUMN sample_peak;
                 PRAGMA user_version = 2;
                 INSERT INTO library_folders (path) VALUES ('/library');
                 INSERT INTO recordings (library_folder_id, file_path, file_name, status, mic)
                 VALUES (1, '/library/a.wav', 'a.wav', 'rejected', 'XY');",
            )
            .execute(&mut connection)
            .await
            .unwrap();

            migrate(&path).await.unwrap();
            assert_eq!(version(&mut connection).await, SCHEMA_VERSION);
            let row: (String, Option<String>, String, i64) = sqlx::query_as(
                "SELECT status, status_before_rejection, mic, catalogue_dirty FROM recordings",
            )
            .fetch_one(&mut connection)
            .await
            .unwrap();
            assert_eq!(row, ("rejected".into(), None, "XY".into(), 1));
        });
    }

    #[test]
    fn rebuilds_catalogue_from_scanned_files_and_preserves_pending_edits() {
        use crate::catalogue::{save_catalogue, Catalogue, CatalogueFields, Point};
        use crate::{file_version, scan};

        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join("library");
        std::fs::create_dir(&library).unwrap();
        let wav = library.join("take.wav");
        let mp3 = library.join("take.mp3");
        std::fs::write(
            &wav,
            b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\0\0",
        )
        .unwrap();
        let mut frame = [0; 417];
        frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x64]);
        std::fs::write(&mp3, frame.repeat(4)).unwrap();
        let fields = CatalogueFields {
            title: Some("Field take".into()),
            notes: Some("Dawn & rain".into()),
            catalogue: Catalogue {
                tags: vec!["Wind".into(), "Rain".into()],
                location: Some("Coast".into()),
                mic: Some("XY".into()),
                perspective: Some("medium".into()),
                recorded_at: Some("2026-06-01T02:03:04Z".into()),
                point: Some(Point {
                    latitude: -33.958_252,
                    longitude: 25.599_769_1,
                }),
            },
        };
        for path in [&wav, &mp3] {
            let version = file_version::for_path(path).unwrap();
            save_catalogue(path, &path.canonicalize().unwrap(), &version, &fields).unwrap();
        }

        let path = dir.path().join(DATABASE_FILE);
        let root = library.to_string_lossy().into_owned();
        block_on(async {
            for rebuilding in [false, true] {
                migrate(&path).await.unwrap();
                let pool = sqlx::sqlite::SqlitePoolOptions::new()
                    .connect_with(SqliteConnectOptions::new().filename(&path))
                    .await
                    .unwrap();
                sqlx::query("INSERT INTO library_folders (path) VALUES (?)")
                    .bind(&root)
                    .execute(&pool)
                    .await
                    .unwrap();

                let scan = scan::scan_recordings(
                    vec![root.clone()],
                    vec![root.clone()],
                    Default::default(),
                )
                .await
                .unwrap();
                let json = serde_json::to_value(scan).unwrap();
                let scanned = json["recordings"].as_array().unwrap();
                upsert_recording_metadata(
                    &pool,
                    scanned,
                    &[],
                    std::path::MAIN_SEPARATOR_STR,
                    "2:",
                    true,
                )
                .await
                .unwrap();
                let rows: Vec<(String, String, String, String, String, String, String)> =
                    sqlx::query_as(
                        "SELECT title, notes, location, mic, perspective, recorded_at,
                            (SELECT group_concat(name, ',') FROM
                              (SELECT name FROM tags JOIN recording_tags ON tag_id = tags.id
                               WHERE recording_id = recordings.id ORDER BY name))
                     FROM recordings",
                    )
                    .fetch_all(&pool)
                    .await
                    .unwrap();
                assert_eq!(rows.len(), 2);
                for row in rows {
                    assert_eq!(
                        row,
                        (
                            "Field take".into(),
                            "Dawn & rain".into(),
                            "Coast".into(),
                            "XY".into(),
                            "medium".into(),
                            "2026-06-01T02:03:04Z".into(),
                            "Rain,Wind".into()
                        )
                    );
                }
                let points: Vec<(f64, f64)> =
                    sqlx::query_as("SELECT latitude, longitude FROM recordings")
                        .fetch_all(&pool)
                        .await
                        .unwrap();
                assert_eq!(points, [(-33.958_252, 25.599_769_1); 2]);
                let collections: i64 = sqlx::query_scalar("SELECT count(*) FROM collections")
                    .fetch_one(&pool)
                    .await
                    .unwrap();
                assert_eq!(collections, 0);

                if !rebuilding {
                    sqlx::raw_sql(
                        "INSERT INTO collections (name) VALUES ('Coast trip');
                         UPDATE recordings SET title = 'Pending title', location = 'Pending location', catalogue_dirty = 1
                         WHERE file_name = 'take.wav';",
                    ).execute(&pool).await.unwrap();
                    let id: i64 = sqlx::query_scalar(
                        "SELECT id FROM recordings WHERE file_name = 'take.wav'",
                    )
                    .fetch_one(&pool)
                    .await
                    .unwrap();
                    update_recordings_tag(&pool, &[id], "Pending", true)
                        .await
                        .unwrap();
                    upsert_recording_metadata(
                        &pool,
                        scanned,
                        &[],
                        std::path::MAIN_SEPARATOR_STR,
                        "2:",
                        true,
                    )
                    .await
                    .unwrap();
                    let row: (String, String, i64) = sqlx::query_as(
                        "SELECT title, location, catalogue_dirty FROM recordings WHERE id = ?",
                    )
                    .bind(id)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
                    assert_eq!(row, ("Pending title".into(), "Pending location".into(), 1));
                    let tags: Vec<String> = sqlx::query_scalar(
                        "SELECT name FROM tags JOIN recording_tags ON tag_id = tags.id WHERE recording_id = ? ORDER BY name",
                    ).bind(id).fetch_all(&pool).await.unwrap();
                    assert_eq!(tags, ["Pending", "Rain", "Wind"]);
                    pool.close().await;
                    std::fs::remove_file(&path).unwrap();
                }
            }
        });
    }

    async fn reconcile_test_paths(pool: &SqlitePool, roots: &[String], paths: &[&Path]) {
        let scan = crate::scan::scan_recordings(
            paths
                .iter()
                .map(|path| path.to_str().unwrap().into())
                .collect(),
            roots.to_vec(),
            Default::default(),
        )
        .await
        .unwrap();
        let scan = serde_json::to_value(scan).unwrap();
        upsert_recording_metadata(
            pool,
            scan["recordings"].as_array().unwrap(),
            scan["audioHashes"].as_array().unwrap(),
            std::path::MAIN_SEPARATOR_STR,
            "2:",
            true,
        )
        .await
        .unwrap();
    }

    fn write_sample(path: &Path, sample: i16) {
        write_samples(path, &[sample]);
    }

    fn write_samples(path: &Path, samples: &[i16]) {
        let data_size = (samples.len() * 2) as u32;
        let mut wav = b"RIFF".to_vec();
        wav.extend((36 + data_size).to_le_bytes());
        wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data");
        wav.extend(data_size.to_le_bytes());
        wav.extend(samples.iter().flat_map(|sample| sample.to_le_bytes()));
        std::fs::write(path, wav).unwrap();
    }

    #[test]
    fn imports_nested_recordings_and_skips_rejected_and_trimmed_sources() {
        use crate::{file_version, ingest, scan, trim_commit};
        use std::fs;

        let temp = tempfile::tempdir().unwrap();
        let library = temp.path().join("library");
        let source = temp.path().join("card");
        let nested = source.join("nested");
        let relative = Path::new("Ingest").join("2026-12-04");
        fs::create_dir_all(library.join(&relative)).unwrap();
        fs::create_dir_all(&nested).unwrap();
        let old = library.join(&relative).join("take.wav");
        let first = source.join("take.wav");
        let second = nested.join("take.wav");
        write_sample(&old, 900);
        write_sample(&first, 810);
        write_samples(&second, &[130, 55]);
        fs::copy(&first, source.join("z-copy.wav")).unwrap();
        let first_before = fs::read(&first).unwrap();
        let second_before = fs::read(&second).unwrap();
        fs::write(source.join("notes.txt"), b"Keep on the card").unwrap();
        let roots = [library.to_str().unwrap().to_owned()];
        let db = temp.path().join("import.db");

        block_on(async {
            migrate(&db).await.unwrap();
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&db))
                .await
                .unwrap();
            sqlx::query("INSERT INTO library_folders (path, is_default) VALUES (?, 1)")
                .bind(&roots[0])
                .execute(&pool)
                .await
                .unwrap();
            reconcile_test_paths(&pool, &roots, &[&old]).await;
            fs::remove_file(&old).unwrap();
            sqlx::query("UPDATE recordings SET status = 'library', presence = 'missing'")
                .execute(&pool)
                .await
                .unwrap();

            let plan = ingest::plan_import(&pool, source.clone(), relative.clone())
                .await
                .unwrap();
            assert_eq!((plan.preview.new_count, plan.preview.skipped_count), (2, 1));
            let paths = ingest::apply_reviewed_import(
                &pool,
                source.clone(),
                relative.clone(),
                &plan.preview.revision,
            )
            .await
            .unwrap();
            let outputs =
                ["take (2).wav", "take (3).wav"].map(|name| library.join(&relative).join(name));
            assert_eq!(paths, outputs);
            assert_eq!(fs::read(&outputs[0]).unwrap(), second_before);
            assert_eq!(fs::read(&outputs[1]).unwrap(), first_before);
            assert_eq!(fs::read(&second).unwrap(), second_before);
            assert_eq!(fs::read(&first).unwrap(), first_before);
            assert_eq!(fs::read_dir(library.join(&relative)).unwrap().count(), 2);
            assert_eq!(fs::read_dir(&source).unwrap().count(), 4);
            assert_eq!(fs::read_dir(&nested).unwrap().count(), 1);
            assert_eq!(
                fs::read(source.join("notes.txt")).unwrap(),
                b"Keep on the card"
            );

            let scan = scan::scan_recordings(
                paths
                    .iter()
                    .map(|path| path.to_str().unwrap().to_owned())
                    .collect(),
                roots.to_vec(),
                Default::default(),
            )
            .await
            .unwrap();
            let scan = serde_json::to_value(scan).unwrap();
            upsert_recording_metadata(
                &pool,
                scan["recordings"].as_array().unwrap(),
                &[],
                std::path::MAIN_SEPARATOR_STR,
                "2:",
                false,
            )
            .await
            .unwrap();
            let states: Vec<(String, String)> =
                sqlx::query_as("SELECT status, presence FROM recordings ORDER BY file_path DESC")
                    .fetch_all(&pool)
                    .await
                    .unwrap();
            assert_eq!(
                states,
                [
                    ("library".into(), "missing".into()),
                    ("inbox".into(), "present".into()),
                    ("inbox".into(), "present".into()),
                ]
            );

            let stale = ingest::apply_reviewed_import(
                &pool,
                source.clone(),
                relative.clone(),
                &plan.preview.revision,
            )
            .await
            .unwrap_err();
            assert!(stale.contains("Refresh the preview"));
            let repeated = ingest::plan_import(&pool, source.clone(), relative.clone())
                .await
                .unwrap();
            assert_eq!(
                (repeated.preview.new_count, repeated.preview.skipped_count),
                (0, 3)
            );

            let staged = temp.path().join("cut.wav");
            write_sample(&staged, 55);
            let saved = trim_commit::replace_recording(
                &outputs[0],
                &outputs[0].canonicalize().unwrap(),
                &staged,
                &file_version::for_path(&outputs[0]).unwrap(),
                1,
                1,
                Some(&library.join("Originals")),
            )
            .unwrap();
            upsert_recording_metadata(
                &pool,
                &[serde_json::to_value(saved).unwrap()],
                &[],
                std::path::MAIN_SEPARATOR_STR,
                "2:",
                true,
            )
            .await
            .unwrap();
            sqlx::query("UPDATE recordings SET status = 'rejected' WHERE file_path = ?")
                .bind(outputs[1].to_str().unwrap())
                .execute(&pool)
                .await
                .unwrap();
            let after_trim = ingest::plan_import(&pool, source.clone(), relative.clone())
                .await
                .unwrap();
            assert_eq!(
                (
                    after_trim.preview.new_count,
                    after_trim.preview.skipped_count
                ),
                (0, 3)
            );
            let copied = ingest::apply_reviewed_import(
                &pool,
                source,
                relative,
                &after_trim.preview.revision,
            )
            .await
            .unwrap();
            assert!(copied.is_empty());
            assert_eq!(
                fs::read_dir(outputs[0].parent().unwrap()).unwrap().count(),
                2
            );
        });
    }

    #[test]
    fn relinks_moves_and_resolves_equal_metadata_fingerprints_by_audio() {
        use std::fs;

        let temp = tempfile::tempdir().unwrap();
        let library = temp.path().join("library");
        let other = temp.path().join("other");
        let subfolder = library.join("subfolder");
        fs::create_dir_all(&subfolder).unwrap();
        fs::create_dir(&other).unwrap();
        let roots = [&library, &other].map(|path| path.to_str().unwrap().to_owned());
        let source = library.join("take.wav");
        let another = library.join("another.wav");
        write_sample(&source, 815);
        write_sample(&another, 222);
        let db = temp.path().join("relink.db");
        block_on(async {
            migrate(&db).await.unwrap();
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&db))
                .await
                .unwrap();
            sqlx::query("INSERT INTO library_folders (path) VALUES (?), (?)")
                .bind(&roots[0])
                .bind(&roots[1])
                .execute(&pool)
                .await
                .unwrap();
            reconcile_test_paths(&pool, &roots, &[&source, &another]).await;
            let rows: Vec<(i64, i64, f64, Option<i64>, String)> = sqlx::query_as(
                "SELECT id, file_size_bytes, duration_seconds, time_reference, audio_hash
                 FROM recordings ORDER BY id",
            )
            .fetch_all(&pool)
            .await
            .unwrap();
            let (id, size, duration, time, hash) = &rows[0];
            assert_eq!((*size, *duration, *time), (rows[1].1, rows[1].2, rows[1].3));
            assert_ne!(hash, &rows[1].4);
            sqlx::raw_sql(
                "INSERT INTO collections (name) VALUES ('Coast');
                 INSERT INTO recording_collections VALUES (1, 1);
                 UPDATE recordings SET title = 'Pending title', notes = 'Field notes',
                    catalogue_dirty = 1, status = 'library' WHERE id = 1;",
            )
            .execute(&pool)
            .await
            .unwrap();
            update_recordings_tag(&pool, &[*id], "Water", true)
                .await
                .unwrap();
            let renamed = library.join("rénamed.wav");
            let recased = library.join("RÉnamed.wav");
            let moved = subfolder.join("take.wav");
            let outside = temp.path().join("off-library.wav");
            let returning = library.join("return.wav");
            let relocated = other.join("final.wav");
            let mut previous = source;
            for (destination, folder_id) in [
                (&renamed, 1),
                (&recased, 1),
                (&moved, 1),
                (&returning, 1),
                (&relocated, 2),
            ] {
                if destination == &returning {
                    fs::rename(&previous, &outside).unwrap();
                    fs::rename(&another, temp.path().join("another-out.wav")).unwrap();
                    sqlx::query("UPDATE recordings SET presence = 'missing'")
                        .execute(&pool)
                        .await
                        .unwrap();
                    fs::rename(&outside, destination).unwrap();
                } else {
                    fs::rename(&previous, destination).unwrap();
                }
                reconcile_test_paths(&pool, &roots, &[destination]).await;
                let row: (i64, i64, String, String, i64, String, String) = sqlx::query_as(
                    "SELECT id, library_folder_id, title, notes, catalogue_dirty, status, presence
                     FROM recordings WHERE file_path = ?",
                )
                .bind(destination.to_str().unwrap())
                .fetch_one(&pool)
                .await
                .unwrap();
                assert_eq!(
                    row,
                    (
                        *id,
                        folder_id,
                        "Pending title".into(),
                        "Field notes".into(),
                        1,
                        "library".into(),
                        "present".into()
                    )
                );
                if destination == &recased {
                    reconcile_test_paths(&pool, &roots, &[&renamed]).await;
                }
                let count: i64 = sqlx::query_scalar("SELECT count(*) FROM recordings")
                    .fetch_one(&pool)
                    .await
                    .unwrap();
                assert_eq!(count, 2);
                previous = destination.to_path_buf();
            }
            assert_eq!(
                crate::organise::template_example(&pool, "{original}".into(), *id)
                    .await
                    .unwrap()
                    .as_deref(),
                Some("take.wav")
            );
            let related: (i64, String) = sqlx::query_as(
                "SELECT collection_id, name
                 FROM recording_collections c
                 JOIN recording_tags t ON t.recording_id = c.recording_id
                 JOIN tags ON tags.id = t.tag_id WHERE c.recording_id = ?",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(related, (1, "Water".into()));
            let missing: String =
                sqlx::query_scalar("SELECT presence FROM recordings WHERE id = ?")
                    .bind(rows[1].0)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert_eq!(missing, "missing");

            let copy = other.join("copy.wav");
            fs::copy(&relocated, &copy).unwrap();
            reconcile_test_paths(&pool, &roots, &[&copy]).await;
            fs::remove_file(&relocated).unwrap();
            fs::remove_file(&copy).unwrap();
            let ambiguous = other.join("ambiguous.wav");
            write_sample(&ambiguous, 815);
            reconcile_test_paths(&pool, &roots, &[&ambiguous]).await;
            let fresh_id: i64 = sqlx::query_scalar("SELECT id FROM recordings WHERE file_path = ?")
                .bind(ambiguous.to_str().unwrap())
                .fetch_one(&pool)
                .await
                .unwrap();
            assert!(fresh_id > 3);
        });
    }

    #[test]
    fn backs_up_the_pre_migration_database() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DATABASE_FILE);
        let backup = dir.path().join("library-v6-backup.db");
        block_on(async {
            migrate(&path).await.unwrap();
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
            let mut connection = open(&path).await;
            sqlx::raw_sql(DROP_PLACES)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(DROP_POINTS)
                .execute(&mut connection)
                .await
                .unwrap();
            sqlx::raw_sql(
                "DROP INDEX recordings_original_fingerprint;
                 ALTER TABLE recordings DROP COLUMN original_file_size_bytes;
                 ALTER TABLE recordings DROP COLUMN original_duration_seconds;
                 ALTER TABLE recordings DROP COLUMN original_time_reference;
                 ALTER TABLE recordings DROP COLUMN original_audio_hash;
                 ALTER TABLE recordings DROP COLUMN sample_peak;
                 PRAGMA user_version = 6;
                 INSERT INTO library_folders (path) VALUES ('/library');
                 INSERT INTO recordings (library_folder_id, file_path, file_name)
                 VALUES (1, '/library/a.wav', 'a.wav');",
            )
            .execute(&mut connection)
            .await
            .unwrap();
            std::fs::write(dir.path().join("library-v6-backup.db.partial"), "stale").unwrap();

            migrate(&path).await.unwrap();
            assert_eq!(version(&mut connection).await, SCHEMA_VERSION);
            assert!(!dir.path().join("library-v6-backup.db.partial").exists());
            let mut copy = open(&backup).await;
            assert_eq!(version(&mut copy).await, 6);
            let paths: Vec<String> = sqlx::query_scalar("SELECT file_path FROM recordings")
                .fetch_all(&mut copy)
                .await
                .unwrap();
            assert_eq!(paths, ["/library/a.wav"]);
            let has_original_columns: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM pragma_table_info('recordings')
                 WHERE name = 'original_audio_hash')",
            )
            .fetch_one(&mut copy)
            .await
            .unwrap();
            assert!(!has_original_columns);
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
