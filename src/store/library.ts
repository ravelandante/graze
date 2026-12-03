import { invoke } from "@tauri-apps/api/core";
import type { StateCreator, StoreApi } from "zustand";
import type { Recording } from "@types";
import {
  setCollectionMembership,
  deleteRecordings,
  deleteCollection as dbDeleteCollection,
  renameCollection as dbRenameCollection,
  fetchCollections,
  fetchMemberships,
  fetchWatchedFolders,
  insertWatchedFolder,
  deleteWatchedFolder,
  fetchPeakVersions,
  fetchRecordings,
  fetchRecordingsByPaths,
  insertCollection,
  insertRecording,
  setRecordingsStatus,
  setRecordingsStatusByPath,
  updateRecording,
  upsertRecordingEdits,
  type RecordingInsert,
} from "@lib/db";
import { extractMetadata } from "@lib/metadata";
import { normalizeFile, trimFile, writeFileMetadata } from "@lib/audio";
import type { AppState, LibrarySlice } from "./types";

async function refreshRecordingPaths(store: StoreApi<AppState>, paths: string[]) {
  const before = store.getState().recordings;
  const rows = await fetchRecordingsByPaths(paths);
  if (rows.length === 0) return [];

  const fetched = new Map(rows.map((row) => [row.filePath, row]));
  let targets: Recording[] = [];
  store.setState(({ recordings }) => {
    // A write can finish during the query. Keep newer statuses and deletions.
    const previous =
      recordings === before
        ? null
        : new Map(
            before
              .filter((row) => fetched.has(row.filePath))
              .map((row) => [row.filePath, row]),
          );
    const pending = new Map(fetched);
    const merged = recordings.map((recording) => {
      const row = pending.get(recording.filePath);
      if (!row) return recording;
      pending.delete(recording.filePath);
      const prior = previous ? previous.get(recording.filePath) : recording;
      if (row.id !== recording.id) return prior === recording ? row : recording;
      if (row.status === recording.status || prior?.status !== recording.status) {
        return recording;
      }
      return { ...recording, status: row.status };
    });

    for (const row of pending.values()) {
      if (!previous?.has(row.filePath)) merged.push(row);
    }
    merged.sort((a, b) => {
      if (a.importedAt === b.importedAt) return a.id - b.id;
      return a.importedAt > b.importedAt ? -1 : 1;
    });
    targets = merged.filter((row) => fetched.has(row.filePath));
    return { recordings: merged };
  });
  return targets;
}

function invertMemberships(
  memberships: Map<number, Set<number>>,
): Map<number, Set<number>> {
  const result = new Map<number, Set<number>>();
  for (const [collectionId, recordingIds] of memberships) {
    for (const recordingId of recordingIds) {
      if (!result.has(recordingId)) result.set(recordingId, new Set());
      result.get(recordingId)!.add(collectionId);
    }
  }
  return result;
}

function withMembership(
  state: Pick<AppState, "memberships" | "recordingMemberships">,
  recordingIds: Iterable<number>,
  collectionId: number,
  member: boolean,
): Pick<AppState, "memberships" | "recordingMemberships"> {
  const memberships = new Map(state.memberships);
  const recordingMemberships = new Map(state.recordingMemberships);
  const collectionSet = new Set(memberships.get(collectionId));
  for (const recordingId of recordingIds) {
    const recordingSet = new Set(recordingMemberships.get(recordingId));
    if (member) {
      collectionSet.add(recordingId);
      recordingSet.add(collectionId);
    } else {
      collectionSet.delete(recordingId);
      recordingSet.delete(collectionId);
    }
    if (recordingSet.size > 0) {
      recordingMemberships.set(recordingId, recordingSet);
    } else {
      recordingMemberships.delete(recordingId);
    }
  }
  if (collectionSet.size > 0) {
    memberships.set(collectionId, collectionSet);
  } else {
    memberships.delete(collectionId);
  }
  return { memberships, recordingMemberships };
}

const collectionEdits = new WeakMap<StoreApi<AppState>, Promise<void>>();

async function editCollectionMembership(
  store: StoreApi<AppState>,
  recordingIds: number[],
  collectionId: number,
  member: boolean,
) {
  const previous = collectionEdits.get(store) ?? Promise.resolve();
  // Overlapping edits must update both SQLite and the store in the same order.
  const edit = previous.catch(() => undefined).then(async () => {
    const before = store.getState();
    const members = before.memberships.get(collectionId);
    const changedIds = [...new Set(recordingIds)].filter(
      (id) => (members?.has(id) ?? false) !== member,
    );
    if (changedIds.length === 0) return;

    const failureMessage = "Could not update collection membership.";
    try {
      await setCollectionMembership(changedIds, collectionId, member);
    } catch (error) {
      const status = `${failureMessage} ${String(error)}`;
      store.setState({ status });
      setTimeout(() => {
        if (store.getState().status === status) store.setState({ status: null });
      }, 5000);
      return;
    }

    store.setState((state) => {
      if (!state.collections.some(({ id }) => id === collectionId)) return state;
      // A concurrent recording deletion may already have removed a committed membership.
      let appliedIds = changedIds;
      if (member && state.recordings !== before.recordings) {
        const remainingIds = new Set(state.recordings.map(({ id }) => id));
        appliedIds = changedIds.filter((id) => remainingIds.has(id));
      }
      return {
        ...withMembership(state, appliedIds, collectionId, member),
        ...(state.status === before.status &&
        state.status?.startsWith(failureMessage)
          ? { status: null }
          : {}),
      };
    });
  });
  collectionEdits.set(store, edit);
  try {
    await edit;
  } finally {
    if (collectionEdits.get(store) === edit) collectionEdits.delete(store);
  }
}

export const createLibrarySlice: StateCreator<
  AppState,
  [],
  [],
  LibrarySlice
> = (set, get, store) => ({
  recordings: [],
  collections: [],
  watchedFolders: [],
  memberships: new Map(),
  recordingMemberships: new Map(),

  loadAll: async () => {
    const [recordings, collections, memberships, peakVersions] =
      await Promise.all([
        fetchRecordings(),
        fetchCollections(),
        fetchMemberships(),
        fetchPeakVersions(),
      ]);
    set({
      recordings,
      collections,
      memberships,
      recordingMemberships: invertMemberships(memberships),
      peakVersions,
    });
  },

  reconcileLibrary: async () => {
    const folders = await fetchWatchedFolders();
    set({ watchedFolders: folders });

    if (folders.length > 0) {
      await invoke("watch_paths", { paths: folders });
      const metas = await invoke<RecordingInsert[]>("scan_folders", {
        paths: folders,
        knownPaths: get().recordings.map((r) => r.filePath),
      });
      for (const meta of metas) {
        await insertRecording(meta);
      }
      await refreshRecordingPaths(store, metas.map((meta) => meta.filePath));
    }

    const recordings = get().recordings;
    if (recordings.length === 0) return;

    const versions = await get().checkPeakSources(recordings);

    const nowMissingIds: number[] = [];
    const nowPresentIds: number[] = [];
    recordings.forEach((r, i) => {
      if (!versions[i] && r.status !== "missing") nowMissingIds.push(r.id);
      if (versions[i] && r.status === "missing") nowPresentIds.push(r.id);
    });

    await setRecordingsStatus(nowMissingIds, "missing");
    await setRecordingsStatus(nowPresentIds, "present");

    if (nowMissingIds.length > 0 || nowPresentIds.length > 0) {
      const changed = new Map<number, "present" | "missing">();
      nowMissingIds.forEach((id) => changed.set(id, "missing"));
      nowPresentIds.forEach((id) => changed.set(id, "present"));
      set({
        recordings: get().recordings.map((r) =>
          changed.has(r.id) ? { ...r, status: changed.get(r.id)! } : r,
        ),
      });
    }

    await get().startPeakComputation();
  },

  addWatchedFolder: async (path) => {
    await insertWatchedFolder(path);
    const metas = await invoke<RecordingInsert[]>("scan_folder", { path });
    for (const meta of metas) {
      await insertRecording(meta);
    }
    await invoke("watch_paths", { paths: [path] });
    const newOnes = await refreshRecordingPaths(
      store,
      metas.map((meta) => meta.filePath),
    );
    set({ watchedFolders: [...get().watchedFolders, path] });
    await get().startPeakComputation(newOnes);
  },

  removeWatchedFolder: async (path) => {
    await deleteWatchedFolder(path);
    await invoke("unwatch_folder", { path });
    set({ watchedFolders: get().watchedFolders.filter((f) => f !== path) });
  },

  handleFilesAdded: (metas) => {
    void (async () => {
      for (const meta of metas) {
        await insertRecording(meta);
      }
      const paths = metas.map((meta) => meta.filePath);
      await setRecordingsStatusByPath(paths, "present");
      const newOnes = await refreshRecordingPaths(store, paths);
      await get().startPeakComputation(newOnes);
    })().catch((err) => console.error("handleFilesAdded:", err));
  },

  handleFilesRemoved: (paths) => {
    void (async () => {
      await setRecordingsStatusByPath(paths, "missing");
      const removedPaths = new Set(paths);
      set({
        recordings: get().recordings.map((r) =>
          removedPaths.has(r.filePath) ? { ...r, status: "missing" as const } : r,
        ),
      });
    })().catch((err) => console.error("handleFilesRemoved:", err));
  },

  handleWaveformFilesChanged: (paths) => {
    const changedPaths = new Set(paths);
    const targets = get().recordings.filter(
      (row) => row.status === "present" && changedPaths.has(row.filePath),
    );
    void get().startPeakComputation(targets);
  },

  createCollection: async (name) => {
    await insertCollection(name);
    set({ collections: await fetchCollections() });
  },

  renameCollection: async (id, name) => {
    await dbRenameCollection(id, name);
    set({ collections: await fetchCollections() });
  },

  deleteCollection: async (id) => {
    const { filterCollectionIds } = get();
    if (filterCollectionIds.has(id)) {
      const next = new Set(filterCollectionIds);
      next.delete(id);
      set({ filterCollectionIds: next });
    }
    await dbDeleteCollection(id);
    const { collections, memberships, recordingMemberships } = get();
    const members = memberships.get(id) ?? new Set<number>();
    set({
      collections: collections.filter((c) => c.id !== id),
      ...withMembership(
        { memberships, recordingMemberships },
        members,
        id,
        false,
      ),
    });
  },

  removeRecording: async (ids) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const previousStatus = get().status;
    const failureMessage = "Could not remove recordings.";
    try {
      await deleteRecordings([...idSet]);
    } catch (error) {
      const status = `${failureMessage} ${String(error)}`;
      set({ status });
      setTimeout(() => {
        if (get().status === status) set({ status: null });
      }, 5000);
      return;
    }
    const {
      selectedRecordingId,
      peakVersions,
      peaksCache,
      peakErrorId,
      verifiedPeakId,
      selectedIds,
      memberships,
      recordingMemberships,
    } = get();
    const nextPeakVersions = new Map(peakVersions);
    const nextPeaksCache = new Map(peaksCache);
    const nextRecordingMemberships = new Map(recordingMemberships);
    const affectedCollections = new Set<number>();
    for (const id of idSet) {
      nextPeakVersions.delete(id);
      nextPeaksCache.delete(id);
      for (const collectionId of recordingMemberships.get(id) ?? []) {
        affectedCollections.add(collectionId);
      }
      nextRecordingMemberships.delete(id);
    }
    const nextMemberships = new Map(memberships);
    for (const collectionId of affectedCollections) {
      const nextSet = new Set(
        [...(memberships.get(collectionId) ?? [])].filter(
          (id) => !idSet.has(id),
        ),
      );
      if (nextSet.size > 0) nextMemberships.set(collectionId, nextSet);
      else nextMemberships.delete(collectionId);
    }
    set({
      recordings: get().recordings.filter((r) => !idSet.has(r.id)),
      peakVersions: nextPeakVersions,
      peaksCache: nextPeaksCache,
      peakErrorId:
        peakErrorId !== null && idSet.has(peakErrorId) ? null : peakErrorId,
      verifiedPeakId:
        verifiedPeakId !== null && idSet.has(verifiedPeakId) ? null : verifiedPeakId,
      memberships: nextMemberships,
      recordingMemberships: nextRecordingMemberships,
      selectedRecordingId:
        selectedRecordingId !== null && idSet.has(selectedRecordingId)
          ? null
          : selectedRecordingId,
      selectedIds: new Set([...selectedIds].filter((id) => !idSet.has(id))),
      ...(previousStatus?.startsWith(failureMessage) &&
      get().status === previousStatus
        ? { status: null }
        : {}),
    });
  },

  toggleCollectionMembership: (recordingIds, collectionId, isMember) =>
    editCollectionMembership(store, recordingIds, collectionId, !isMember),

  addRecordingsToCollection: (recordingIds, collectionId) =>
    editCollectionMembership(store, recordingIds, collectionId, true),

  importRecordings: async (filePaths) => {
    set({
      status: `Importing ${filePaths.length} file${filePaths.length !== 1 ? "s" : ""}…`,
    });
    for (const filePath of filePaths) {
      try {
        const meta = await extractMetadata(filePath);
        await insertRecording(meta);
      } catch (err) {
        console.error("Failed to import", filePath, err);
      }
    }
    set({ status: null });
    const imported = await refreshRecordingPaths(store, filePaths);
    await get().startPeakComputation(imported);
  },

  saveRecording: async (updates) => {
    const { selectedRecordingId, recordings } = get();
    const recording = recordings.find((r) => r.id === selectedRecordingId);
    if (!recording || !selectedRecordingId) return false;
    const tags = {
      title: updates.title ?? null,
      comment: updates.comment ?? null,
    };
    set({ status: "Saving…" });
    try {
      await writeFileMetadata(recording.filePath, tags);
      await updateRecording(selectedRecordingId, tags);
    } catch (err) {
      const status = "Save failed: " + String(err);
      set({ status });
      setTimeout(() => {
        if (get().status === status) set({ status: null });
      }, 5000);
      return false;
    }
    set({
      status: null,
      recordings: get().recordings.map((r) =>
        r.id === selectedRecordingId ? { ...r, ...tags } : r,
      ),
    });
    return true;
  },

  normalizeRecording: async () => {
    const { selectedRecordingId, recordings } = get();
    const recording = recordings.find((r) => r.id === selectedRecordingId);
    if (!recording) return;
    const outPath = recording.filePath.replace(/(\.\w+)$/, "_normalized$1");
    set({ status: "Normalizing…" });
    try {
      await normalizeFile(recording.filePath, outPath);
      set({ status: "Normalized → " + outPath.split("/").pop() });
    } catch (err) {
      set({ status: "Normalize failed: " + String(err) });
    }
    setTimeout(() => set({ status: null }), 4000);
  },

  trimRecording: async (start, end) => {
    const { selectedRecordingId, recordings } = get();
    const recording = recordings.find((r) => r.id === selectedRecordingId);
    if (!recording) return;
    const outPath = recording.filePath.replace(
      /(\.\w+)$/,
      `_trim${start}-${end}$1`,
    );
    set({ status: "Trimming…" });
    try {
      await trimFile(recording.filePath, outPath, start, end);
      set({ status: "Trimmed → " + outPath.split("/").pop() });
    } catch (err) {
      set({ status: "Trim failed: " + String(err) });
    }
    setTimeout(() => set({ status: null }), 4000);
  },

  setTrimMarkers: async (recordingId, trimStart, trimEnd) => {
    set({
      recordings: get().recordings.map((r) =>
        r.id === recordingId ? { ...r, trimStart, trimEnd } : r,
      ),
    });
    await upsertRecordingEdits(recordingId, { trimStart, trimEnd });
  },
});
