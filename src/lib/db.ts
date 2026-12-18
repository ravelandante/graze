import { invoke } from "@tauri-apps/api/core";
import { sep } from "@tauri-apps/api/path";
import Database from "@tauri-apps/plugin-sql";
import type {
  Collection,
  LibraryFolder,
  Pin,
  PinTarget,
  Places,
  Point,
  Recording,
  RecordingDetails,
  RecordingPresence,
} from "@types";
import {
  parseView,
  type DynamicCollection,
  type SavedView,
} from "./dynamicCollections";

let dbReady: Promise<Database> | undefined;
// Must match the format that convert_json_peaks in database.rs migrates to.
export const PEAK_FORMAT_PREFIX = "4:";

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
      latitude, longitude,
      CASE WHEN latitude IS NOT NULL THEN region
        ELSE (SELECT region FROM locations WHERE name = recordings.location) END AS region,
      CASE WHEN latitude IS NOT NULL THEN country
        ELSE (SELECT country FROM locations WHERE name = recordings.location) END AS country,
      CASE WHEN latitude IS NOT NULL THEN continent
        ELSE (SELECT continent FROM locations WHERE name = recordings.location) END AS continent,
      originator, channels, format, catalogue_dirty AS catalogueDirty,
      (SELECT json_group_array(t.name ORDER BY t.name)
       FROM recording_tags rt JOIN tags t ON t.id = rt.tag_id
       WHERE rt.recording_id = recordings.id) AS tags,
      library_folder_id     as libraryFolderId,
      status_before_rejection as statusBeforeRejection,
      file_path             as filePath,
      file_name             as fileName,
      COALESCE(original_file_name, file_name) as originalFileName,
      originator_reference  as originatorReference,
      time_reference        as timeReference,
      bwf_description       as bwfDescription,
      recorded_at           as recordedAt,
      duration_seconds      as durationSeconds,
      sample_rate           as sampleRate,
      bit_depth             as bitDepth,
      file_size_bytes       as fileSizeBytes,
      file_version          as fileVersion,
      audio_hash            as audioHash,
      imported_at           as importedAt,
      CASE WHEN peaks_version = '${PEAK_FORMAT_PREFIX}' || file_version
        THEN loudness_lufs END AS loudnessLufs,
      CASE WHEN peaks_version = '${PEAK_FORMAT_PREFIX}' || file_version
        THEN sample_peak END AS samplePeak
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
    catalogueDirty: Boolean(row.catalogueDirty),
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
  | "latitude"
  | "longitude"
  | "region"
  | "country"
  | "continent"
  | "tags"
  | "importedAt"
  | "catalogueDirty"
  | "loudnessLufs"
  | "samplePeak"
> & {
  catalogue?:
    | (Pick<Recording, "tags" | "location" | "mic" | "perspective"> & {
        point?: Point;
      })
    | null;
};

export type RecordingHash = {
  filePath: string;
  fileVersion: string;
  audioHash: string;
};

export async function upsertRecordings(
  recordings: RecordingInsert[],
  audioHashes: RecordingHash[] = [],
  allowRelink = true,
): Promise<void> {
  if (recordings.length === 0 && audioHashes.length === 0) return;
  await getDb();
  await invoke("upsert_recordings", {
    recordings,
    audioHashes,
    allowRelink,
    separator: sep(),
    peakFormatPrefix: PEAK_FORMAT_PREFIX,
  });
}

export async function updateRecording(
  id: number,
  fields: RecordingDetails,
): Promise<void> {
  const d = await getDb();
  await d.execute(
    "UPDATE recordings SET title=?, notes=?, location=?, mic=?, perspective=?, catalogue_dirty=1 WHERE id=?",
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

export async function setRecordingTitles(
  titles: Map<number, string | null>,
): Promise<void> {
  const d = await getDb();
  await d.execute(
    `UPDATE recordings
     SET title = edits.value ->> '$.title', catalogue_dirty = 1
     FROM json_each(?) AS edits
     WHERE recordings.id = edits.value ->> '$.id'`,
    [JSON.stringify(Array.from(titles, ([id, title]) => ({ id, title })))],
  );
}

// Rust looks up the point's places in the same write.
export async function setRecordingsPoint(
  ids: number[],
  point: Point | null,
): Promise<Places | null> {
  await getDb();
  return invoke<Places | null>("set_recordings_point", { ids, point });
}

// Without places, the correction is dropped and the nearest place's come back.
export async function correctPlaces(
  target: PinTarget,
  places: Places | null,
): Promise<Places | null> {
  await getDb();
  return invoke<Places | null>("correct_places", { target, places });
}

export async function fetchLocationPins(): Promise<Map<string, Pin>> {
  const d = await getDb();
  const rows = await d.select<({ name: string } & Pin)[]>(
    "SELECT name, latitude, longitude, region, country, continent FROM locations",
  );
  return new Map(rows.map(({ name, ...pin }) => [name, pin]));
}

export async function setLocationPin(
  name: string,
  point: Point | null,
): Promise<Places | null> {
  await getDb();
  return invoke<Places | null>("pin_location", { name, point });
}

export async function markCatalogueWritten(
  id: number,
  stamp: Pick<Recording, "fileVersion" | "fileSizeBytes">,
): Promise<void> {
  const d = await getDb();
  await d.execute(
    `UPDATE recordings
     SET catalogue_dirty = 0, file_version = ?1, file_size_bytes = ?2,
         peaks_version = CASE WHEN peaks_version = ?3 || file_version THEN ?3 || ?1 END,
         loudness_lufs = CASE WHEN peaks_version = ?3 || file_version THEN loudness_lufs END,
         sample_peak = CASE WHEN peaks_version = ?3 || file_version THEN sample_peak END
     WHERE id = ?4`,
    [stamp.fileVersion, stamp.fileSizeBytes, PEAK_FORMAT_PREFIX, id],
  );
}

// Moves stored peaks and loudness to a version with the same audio, so a
// rescan that records it keeps them.
export async function carryPeaksToVersions(
  moves: { id: number; from: string; to: string }[],
): Promise<void> {
  if (!moves.length) return;
  const d = await getDb();
  for (const { id, from, to } of moves) {
    await d.execute(
      `UPDATE recordings
       SET file_version = ?1,
           peaks_version = CASE WHEN peaks_version = ?2 || ?3 THEN ?2 || ?1
                                ELSE peaks_version END
       WHERE id = ?4 AND file_version = ?3`,
      [to, PEAK_FORMAT_PREFIX, from, id],
    );
  }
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

export async function fetchDynamicCollections(): Promise<DynamicCollection[]> {
  const d = await getDb();
  const rows = await d.select<{ id: number; name: string; view: string }[]>(
    "SELECT id, name, view FROM dynamic_collections ORDER BY name",
  );
  return rows.map(({ id, name, view }) => ({
    id,
    name,
    view: parseView(view),
  }));
}

export async function insertDynamicCollection(
  name: string,
  view: SavedView,
): Promise<number> {
  const d = await getDb();
  const { lastInsertId } = await d.execute(
    "INSERT INTO dynamic_collections (name, view) VALUES (?, ?)",
    [name, JSON.stringify(view)],
  );
  return lastInsertId!;
}

export async function updateDynamicCollectionView(
  id: number,
  view: SavedView,
): Promise<void> {
  const d = await getDb();
  await d.execute("UPDATE dynamic_collections SET view = ? WHERE id = ?", [
    JSON.stringify(view),
    id,
  ]);
}

export async function renameDynamicCollection(
  id: number,
  name: string,
): Promise<void> {
  const d = await getDb();
  await d.execute("UPDATE dynamic_collections SET name = ? WHERE id = ?", [
    name,
    id,
  ]);
}

export async function deleteDynamicCollection(id: number): Promise<void> {
  const d = await getDb();
  await d.execute("DELETE FROM dynamic_collections WHERE id = ?", [id]);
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

// Peaks arrive as stored: a little-endian u32 channel count, then each
// channel's f32 peaks in turn. Float32Array reads in platform byte order,
// which is little-endian on every platform Graze runs on.
export async function fetchPeaks(
  id: number,
  version: string,
): Promise<number[][] | null> {
  await getDb();
  const buffer = await invoke<ArrayBuffer>("read_peaks", {
    id,
    peaksVersion: PEAK_FORMAT_PREFIX + version,
  });
  if (buffer.byteLength < 4 || buffer.byteLength % 4 !== 0) return null;
  const channels = new DataView(buffer).getUint32(0, true);
  const values = new Float32Array(buffer, 4);
  if (channels === 0 || values.length % channels !== 0) return null;
  const length = values.length / channels;
  return Array.from({ length: channels }, (_, channel) =>
    Array.from(values.subarray(channel * length, (channel + 1) * length)),
  );
}

export type PeakSummary = {
  loudnessLufs: number | null;
  samplePeak: number;
};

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

export async function deleteRecordings(
  ids: number[],
  presence?: RecordingPresence,
): Promise<number[]> {
  if (ids.length === 0) return [];
  const d = await getDb();
  const deleted = await d.select<{ id: number }[]>(
    `DELETE FROM recordings
     WHERE id IN (SELECT value FROM json_each(?1))
       AND (?2 IS NULL OR presence = ?2)
     RETURNING id`,
    [JSON.stringify(ids), presence ?? null],
  );
  return deleted.map(({ id }) => id);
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

export async function allowLibraryFolders(): Promise<void> {
  await getDb();
  await invoke("allow_library_folders");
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
