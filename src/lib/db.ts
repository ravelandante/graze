import { invoke } from "@tauri-apps/api/core";
import { sep } from "@tauri-apps/api/path";
import Database from "@tauri-apps/plugin-sql";
import type {
  Collection,
  LibraryFolder,
  Recording,
  RecordingDetails,
  RecordingPresence,
} from "@types";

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
      (SELECT json_group_array(t.name ORDER BY t.name)
       FROM recording_tags rt JOIN tags t ON t.id = rt.tag_id
       WHERE rt.recording_id = recordings.id) AS tags,
      library_folder_id     as libraryFolderId,
      status_before_rejection as statusBeforeRejection,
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

async function selectRecordings(
  where = "",
  params: string[] = [],
): Promise<Recording[]> {
  const d = await getDb();
  const rows = await d.select<(Omit<Recording, "tags"> & { tags: string })[]>(
    `${RECORDINGS_SELECT} ${where} ${RECORDINGS_ORDER}`,
    params,
  );
  return rows.map((row) => ({
    ...row,
    tags: JSON.parse(row.tags) as string[],
  }));
}

export function fetchRecordings(): Promise<Recording[]> {
  return selectRecordings();
}

export async function fetchRecordingsByPaths(
  paths: string[],
): Promise<Recording[]> {
  if (paths.length === 0) return [];
  return selectRecordings(
    "WHERE file_path IN (SELECT value FROM json_each(?))",
    [JSON.stringify([...new Set(paths)])],
  );
}

export type RecordingInsert = Omit<
  Recording,
  | "id"
  | "libraryFolderId"
  | "status"
  | "statusBeforeRejection"
  | "presence"
  | "location"
  | "mic"
  | "perspective"
  | "tags"
  | "importedAt"
> & { loudnessLufs?: number | null };

export async function upsertRecordings(
  recordings: RecordingInsert[],
): Promise<void> {
  if (recordings.length === 0) return;
  const d = await getDb();
  await d.execute(
    `INSERT INTO recordings
      (library_folder_id, file_path, file_name, title, artist, notes, originator, originator_reference,
       time_reference, bwf_description, recorded_at, duration_seconds, sample_rate,
       bit_depth, channels, format, file_size_bytes, file_version, loudness_lufs)
     SELECT
       f.id,
       value ->> '$.filePath', value ->> '$.fileName', value ->> '$.title',
       value ->> '$.artist', value ->> '$.notes', value ->> '$.originator',
       value ->> '$.originatorReference', value ->> '$.timeReference',
       value ->> '$.bwfDescription', value ->> '$.recordedAt', value ->> '$.durationSeconds',
       value ->> '$.sampleRate', value ->> '$.bitDepth', value ->> '$.channels',
       value ->> '$.format', value ->> '$.fileSizeBytes', value ->> '$.fileVersion', value ->> '$.loudnessLufs'
     FROM json_each(?1)
     -- Library folders never overlap, so each path joins at most one folder.
     JOIN library_folders f
       ON substr(value ->> '$.filePath', 1, length(f.path) + 1) = f.path || ?2
     WHERE true
     ON CONFLICT(file_path) DO UPDATE SET
       library_folder_id = excluded.library_folder_id,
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
       loudness_lufs = COALESCE(
         excluded.loudness_lufs,
         CASE WHEN recordings.file_version = excluded.file_version THEN recordings.loudness_lufs END
       ),
       peaks = CASE WHEN peaks_version = '${PEAK_FORMAT_PREFIX}' || excluded.file_version THEN peaks END,
       peaks_version = CASE WHEN peaks_version = '${PEAK_FORMAT_PREFIX}' || excluded.file_version THEN peaks_version END`,
    [JSON.stringify(recordings), sep()],
  );
}

export async function updateRecording(
  id: number,
  fields: RecordingDetails,
): Promise<void> {
  const d = await getDb();
  await d.execute(
    "UPDATE recordings SET title=?, notes=?, location=?, mic=?, perspective=? WHERE id=?",
    [
      fields.title,
      fields.notes,
      fields.location,
      fields.mic,
      fields.perspective,
      id,
    ],
  );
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

export async function updateRecordingStatuses(
  updates: Pick<Recording, "id" | "status" | "statusBeforeRejection">[],
): Promise<void> {
  if (updates.length === 0) return;
  const d = await getDb();
  await d.execute(
    `UPDATE recordings
     SET status = edits.value ->> '$.status',
         status_before_rejection = edits.value ->> '$.statusBeforeRejection'
     FROM json_each(?) AS edits
     WHERE recordings.id = edits.value ->> '$.id'`,
    [JSON.stringify(updates)],
  );
}

export async function deleteRecordings(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const d = await getDb();
  await d.execute(
    "DELETE FROM recordings WHERE id IN (SELECT value FROM json_each(?))",
    [JSON.stringify(ids)],
  );
}

export async function fetchLibraryFolders(): Promise<LibraryFolder[]> {
  const d = await getDb();
  const rows = await d.select<
    { id: number; path: string; isDefault: number }[]
  >(
    "SELECT id, path, is_default AS isDefault FROM library_folders ORDER BY id",
  );
  return rows.map((row) => ({ ...row, isDefault: row.isDefault === 1 }));
}

export async function insertLibraryFolder(
  path: string,
  isDefault: boolean,
): Promise<LibraryFolder> {
  const d = await getDb();
  const { lastInsertId } = await d.execute(
    "INSERT INTO library_folders (path, is_default) VALUES (?, ?)",
    [path, isDefault ? 1 : 0],
  );
  return { id: lastInsertId!, path, isDefault };
}

export async function fetchFolderRecordingIds(
  folderId: number,
): Promise<number[]> {
  const d = await getDb();
  const rows = await d.select<{ id: number }[]>(
    "SELECT id FROM recordings WHERE library_folder_id = ?",
    [folderId],
  );
  return rows.map((row) => row.id);
}

// Recordings in the folder are removed by the foreign key cascade.
export async function deleteLibraryFolder(id: number): Promise<void> {
  const d = await getDb();
  await d.execute("DELETE FROM library_folders WHERE id = ?", [id]);
}

export async function setDefaultLibraryFolder(id: number): Promise<void> {
  const d = await getDb();
  // Clearing first keeps the single-default index satisfied row by row.
  await d.execute(
    "UPDATE library_folders SET is_default = 0 WHERE is_default = 1",
  );
  await d.execute("UPDATE library_folders SET is_default = 1 WHERE id = ?", [
    id,
  ]);
}

export async function relocateLibraryFolder(
  folder: LibraryFolder,
  path: string,
): Promise<void> {
  const d = await getDb();
  await d.execute(
    `UPDATE recordings SET file_path = ?1 || substr(file_path, length(?2) + 1)
     WHERE library_folder_id = ?3`,
    [path, folder.path, folder.id],
  );
  await d.execute("UPDATE library_folders SET path = ? WHERE id = ?", [
    path,
    folder.id,
  ]);
}
