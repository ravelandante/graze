import { invoke } from "@tauri-apps/api/core";
import Database from "@tauri-apps/plugin-sql";
import type { Collection, Recording, RecordingPresence } from "@types";

let dbReady: Promise<Database> | undefined;
const PEAK_FORMAT_PREFIX = "2:";

function getDb(): Promise<Database> {
  return (dbReady ??= invoke<string>("prepare_database")
    .then((url) => Database.load(url))
    .catch((error: unknown) => {
      dbReady = undefined;
      throw error;
    }));
}

const RECORDINGS_SELECT = `
    SELECT
      id, status, presence, title, notes, location, mic, perspective, artist,
      originator, channels, format,
      library_folder_id     as libraryFolderId,
      file_path             as filePath,
      file_name             as fileName,
      originator_reference  as originatorReference,
      time_reference        as timeReference,
      bwf_description       as bwfDescription,
      recorded_at           as recordedAt,
      duration_seconds      as durationSeconds,
      sample_rate           as sampleRate,
      bit_depth             as bitDepth,
      file_size_bytes       as fileSizeBytes,
      file_version          as fileVersion,
      imported_at           as importedAt
    FROM recordings
`;
const RECORDINGS_ORDER = "ORDER BY imported_at DESC, id";

export async function fetchRecordings(): Promise<Recording[]> {
  const d = await getDb();
  return d.select<Recording[]>(`${RECORDINGS_SELECT} ${RECORDINGS_ORDER}`);
}

export async function fetchRecordingsByPaths(
  paths: string[],
): Promise<Recording[]> {
  if (paths.length === 0) return [];
  const d = await getDb();
  return d.select<Recording[]>(
    `${RECORDINGS_SELECT}
     WHERE file_path IN (SELECT value FROM json_each(?))
     ${RECORDINGS_ORDER}`,
    [JSON.stringify([...new Set(paths)])],
  );
}

export type RecordingInsert = Omit<
  Recording,
  | "id"
  | "libraryFolderId"
  | "status"
  | "presence"
  | "location"
  | "mic"
  | "perspective"
  | "importedAt"
>;

export async function upsertRecordings(
  recordings: RecordingInsert[],
): Promise<void> {
  if (recordings.length === 0) return;
  const d = await getDb();
  await d.execute(
    `INSERT INTO recordings
      (file_path, file_name, title, artist, notes, originator, originator_reference,
       time_reference, bwf_description, recorded_at, duration_seconds, sample_rate,
       bit_depth, channels, format, file_size_bytes, file_version)
     SELECT
       value ->> '$.filePath', value ->> '$.fileName', value ->> '$.title',
       value ->> '$.artist', value ->> '$.notes', value ->> '$.originator',
       value ->> '$.originatorReference', value ->> '$.timeReference',
       value ->> '$.bwfDescription', value ->> '$.recordedAt', value ->> '$.durationSeconds',
       value ->> '$.sampleRate', value ->> '$.bitDepth', value ->> '$.channels',
       value ->> '$.format', value ->> '$.fileSizeBytes', value ->> '$.fileVersion'
     FROM json_each(?) WHERE true
     ON CONFLICT(file_path) DO UPDATE SET
       file_name = excluded.file_name,
       title = excluded.title,
       artist = excluded.artist,
       notes = excluded.notes,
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
       presence = 'present',
       peaks = CASE WHEN peaks_version = '${PEAK_FORMAT_PREFIX}' || excluded.file_version THEN peaks END,
       peaks_version = CASE WHEN peaks_version = '${PEAK_FORMAT_PREFIX}' || excluded.file_version THEN peaks_version END`,
    [JSON.stringify(recordings)],
  );
}

export async function updateRecording(
  id: number,
  fields: { title: string | null; notes: string | null },
): Promise<void> {
  const d = await getDb();
  await d.execute("UPDATE recordings SET title=?, notes=? WHERE id=?", [
    fields.title,
    fields.notes,
    id,
  ]);
}

export async function fetchCollections(): Promise<Collection[]> {
  const d = await getDb();
  return d.select<Collection[]>("SELECT * FROM collections ORDER BY name");
}

export async function insertCollection(name: string): Promise<void> {
  const d = await getDb();
  await d.execute("INSERT INTO collections (name) VALUES (?)", [name]);
}

export async function deleteCollection(id: number): Promise<void> {
  const d = await getDb();
  await d.execute("DELETE FROM collections WHERE id = ?", [id]);
}

export async function renameCollection(
  id: number,
  name: string,
): Promise<void> {
  const d = await getDb();
  await d.execute("UPDATE collections SET name = ? WHERE id = ?", [name, id]);
}

export async function fetchMemberships(): Promise<Map<number, Set<number>>> {
  const d = await getDb();
  const rows = await d.select<
    { collection_id: number; recording_id: number }[]
  >("SELECT collection_id, recording_id FROM recording_collections");
  const map = new Map<number, Set<number>>();
  for (const { collection_id, recording_id } of rows) {
    if (!map.has(collection_id)) map.set(collection_id, new Set());
    map.get(collection_id)!.add(recording_id);
  }
  return map;
}

export async function setCollectionMembership(
  recordingIds: number[],
  collectionId: number,
  member: boolean,
): Promise<void> {
  const d = await getDb();
  // WHERE disambiguates SQLite's SELECT ... ON CONFLICT syntax.
  await d.execute(
    member
      ? `INSERT INTO recording_collections (collection_id, recording_id)
         SELECT ?, value FROM json_each(?) WHERE true
         ON CONFLICT(recording_id, collection_id) DO NOTHING`
      : `DELETE FROM recording_collections
         WHERE collection_id = ? AND recording_id IN (SELECT value FROM json_each(?))`,
    [collectionId, JSON.stringify(recordingIds)],
  );
}

export async function fetchPeakVersions(): Promise<Map<number, string>> {
  const d = await getDb();
  const rows = await d.select<{ id: number; peaks_version: string }[]>(
    "SELECT id, peaks_version FROM recordings WHERE peaks IS NOT NULL AND peaks_version LIKE ?",
    [PEAK_FORMAT_PREFIX + "%"],
  );
  return new Map(
    rows.map((r) => [r.id, r.peaks_version.slice(PEAK_FORMAT_PREFIX.length)]),
  );
}

export async function fetchPeaks(
  id: number,
  version: string,
): Promise<number[][] | null> {
  const d = await getDb();
  const rows = await d.select<{ peaks: string }[]>(
    "SELECT peaks FROM recordings WHERE id = ? AND peaks_version = ? AND peaks IS NOT NULL",
    [id, PEAK_FORMAT_PREFIX + version],
  );
  if (rows.length === 0) return null;
  try {
    return JSON.parse(rows[0].peaks) as number[][];
  } catch {
    return null; // malformed peaks JSON — treat as absent so it gets recomputed
  }
}

export async function savePeaks(
  id: number,
  version: string,
  peaks: number[][],
): Promise<void> {
  const d = await getDb();
  await d.execute(
    "UPDATE recordings SET peaks = ?, peaks_version = ? WHERE id = ?",
    [JSON.stringify(peaks), PEAK_FORMAT_PREFIX + version, id],
  );
}

export async function deleteRecordings(ids: number[]): Promise<void> {
  const d = await getDb();
  await d.execute(
    "DELETE FROM recordings WHERE id IN (SELECT value FROM json_each(?))",
    [JSON.stringify(ids)],
  );
}

export async function setRecordingsPresenceByPath(
  paths: string[],
  presence: RecordingPresence,
): Promise<void> {
  if (paths.length === 0) return;
  const d = await getDb();
  await d.execute(
    "UPDATE recordings SET presence = ? WHERE file_path IN (SELECT value FROM json_each(?))",
    [presence, JSON.stringify(paths)],
  );
}

export async function fetchWatchedFolders(): Promise<string[]> {
  const d = await getDb();
  const rows = await d.select<{ path: string }[]>(
    "SELECT path FROM library_folders ORDER BY id",
  );
  return rows.map((r) => r.path);
}

export async function insertWatchedFolder(path: string): Promise<void> {
  const d = await getDb();
  await d.execute("INSERT OR IGNORE INTO library_folders (path) VALUES (?)", [
    path,
  ]);
}

export async function deleteWatchedFolder(path: string): Promise<void> {
  const d = await getDb();
  await d.execute("DELETE FROM library_folders WHERE path = ?", [path]);
}
