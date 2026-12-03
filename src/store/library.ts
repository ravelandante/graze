import { invoke } from "@tauri-apps/api/core";
import { sep } from "@tauri-apps/api/path";
import type { StateCreator, StoreApi } from "zustand";
import type { Recording } from "@types";
import {
  setCollectionMembership,
  deleteRecordings,
  deleteCollection as dbDeleteCollection,
  renameCollection as dbRenameCollection,
  fetchCollections,
  fetchMemberships,
  fetchLibraryFolders,
  insertLibraryFolder,
  claimRecordings,
  fetchFolderRecordingIds,
  deleteLibraryFolder,
  setDefaultLibraryFolder as dbSetDefaultLibraryFolder,
  relocateLibraryFolder as dbRelocateLibraryFolder,
  fetchPeakVersions,
  fetchRecordings,
  fetchRecordingsByPaths,
  insertCollection,
  upsertRecordings,
  setRecordingsPresenceByPath,
  updateRecording,
  type RecordingInsert,
} from "@lib/db";
import { normalizeFile, trimFile, writeFileMetadata } from "@lib/audio";
import {
  findOverlappingFolder,
  isWithinPaths,
  normalizeFolderPath,
} from "@lib/paths";
import type { AppState, LibrarySlice } from "./types";

async function refreshRecordingPaths(
  store: StoreApi<AppState>,
  paths: string[],
) {
  const rows = await fetchRecordingsByPaths(paths);
  if (rows.length === 0) return [];

  const fetched = new Map(rows.map((row) => [row.filePath, row]));
  let targets: Recording[] = [];
  store.setState(({ recordings }) => {
    const pending = new Map(fetched);
    const merged = recordings.map((recording) => {
      const row = pending.get(recording.filePath);
      if (!row) return recording;
      pending.delete(recording.filePath);
      return row;
    });
    merged.push(...pending.values());
    merged.sort((a, b) => {
      if (a.importedAt === b.importedAt) return a.id - b.id;
      return a.importedAt > b.importedAt ? -1 : 1;
    });
    targets = merged.filter(({ filePath }) => fetched.has(filePath));
    return { recordings: merged };
  });
  return targets;
}

async function scanRecordings(
  store: StoreApi<AppState>,
  paths: string[],
  known: Recording[],
  { force = false, allWaveforms = false } = {},
) {
  const changes = await invoke<{
    recordings: RecordingInsert[];
    presentPaths: string[];
    missingPaths: string[];
  }>("scan_recordings", {
    paths,
    roots: store.getState().libraryFolders.map(({ path }) => path),
    known: Object.fromEntries(
      known.map(({ filePath, fileVersion, presence }) => [
        filePath,
        { fileVersion, missing: presence === "missing" },
      ]),
    ),
    force,
  });
  const affected = [
    ...changes.recordings.map(({ filePath }) => filePath),
    ...changes.presentPaths,
    ...changes.missingPaths,
  ];
  try {
    await upsertRecordings(changes.recordings);
    await setRecordingsPresenceByPath(changes.presentPaths, "present");
    await setRecordingsPresenceByPath(changes.missingPaths, "missing");
  } finally {
    const targets = await refreshRecordingPaths(store, affected);
    if (allWaveforms || targets.length) {
      const state = store.getState();
      await state.startPeakComputation(
        allWaveforms ? state.recordings : targets,
      );
    }
  }
}

function flashStatus(store: StoreApi<AppState>, status: string) {
  store.setState({ status });
  setTimeout(() => {
    if (store.getState().status === status) store.setState({ status: null });
  }, 5000);
}

function overlapMessage(path: string, overlap: string) {
  return overlap.toLowerCase() === path.toLowerCase()
    ? "That folder is already in the library."
    : `That folder overlaps the library folder ${overlap}.`;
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

function withoutRecordings(state: AppState, idSet: Set<number>) {
  const {
    selectedRecordingId,
    peakVersions,
    peaksCache,
    peakErrorId,
    verifiedPeakId,
    selectedIds,
    memberships,
    recordingMemberships,
  } = state;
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
      [...(memberships.get(collectionId) ?? [])].filter((id) => !idSet.has(id)),
    );
    if (nextSet.size > 0) nextMemberships.set(collectionId, nextSet);
    else nextMemberships.delete(collectionId);
  }
  return {
    recordings: state.recordings.filter((r) => !idSet.has(r.id)),
    peakVersions: nextPeakVersions,
    peaksCache: nextPeaksCache,
    peakErrorId:
      peakErrorId !== null && idSet.has(peakErrorId) ? null : peakErrorId,
    verifiedPeakId:
      verifiedPeakId !== null && idSet.has(verifiedPeakId)
        ? null
        : verifiedPeakId,
    memberships: nextMemberships,
    recordingMemberships: nextRecordingMemberships,
    selectedRecordingId:
      selectedRecordingId !== null && idSet.has(selectedRecordingId)
        ? null
        : selectedRecordingId,
    selectedIds: new Set([...selectedIds].filter((id) => !idSet.has(id))),
  };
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
  const edit = previous
    .catch(() => undefined)
    .then(async () => {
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
          if (store.getState().status === status)
            store.setState({ status: null });
        }, 5000);
        return;
      }

      store.setState((state) => {
        if (!state.collections.some(({ id }) => id === collectionId))
          return state;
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

const libraryReconciliations = new WeakMap<
  StoreApi<AppState>,
  Promise<unknown>
>();

function reconcile<T>(store: StoreApi<AppState>, task: () => Promise<T>) {
  const previous = libraryReconciliations.get(store) ?? Promise.resolve();
  // Each event reads the current filesystem after the preceding writes finish.
  const next = previous.catch(() => undefined).then(task);
  libraryReconciliations.set(store, next);
  return next;
}

async function exportRecording(
  store: StoreApi<AppState>,
  action: "Normalize" | "Trim",
  encode: (path: string) => Promise<string>,
) {
  const { selectedRecordingId, recordings } = store.getState();
  const recording = recordings.find((row) => row.id === selectedRecordingId);
  if (!recording) return;

  store.setState({ status: action === "Trim" ? "Trimming…" : "Normalizing…" });
  let status: string;
  let path: string | undefined;
  try {
    const output = await encode(recording.filePath);
    path = output;
    await reconcile(store, async () => {
      const known = store
        .getState()
        .recordings.filter((row) => row.filePath === output);
      await scanRecordings(store, [output], known);
      if (
        !store
          .getState()
          .recordings.some(
            (row) => row.filePath === output && row.presence === "present",
          )
      ) {
        throw new Error("Could not read the exported recording");
      }
    });
    const name = path.split(sep()).pop();
    status = `${action === "Trim" ? "Trimmed" : "Normalized"} → ${name}`;
  } catch (error) {
    status = path
      ? `Saved ${path}. Import failed: ${String(error)}`
      : `${action} failed: ${String(error)}`;
  }
  store.setState({ status });
  setTimeout(() => {
    if (store.getState().status === status) store.setState({ status: null });
  }, 4000);
}

export const createLibrarySlice: StateCreator<
  AppState,
  [],
  [],
  LibrarySlice
> = (set, get, store) => ({
  recordings: [],
  collections: [],
  libraryLoaded: false,
  libraryFolders: [],
  memberships: new Map(),
  recordingMemberships: new Map(),

  loadAll: () =>
    reconcile(store, async () => {
      const [
        recordings,
        collections,
        memberships,
        peakVersions,
        libraryFolders,
      ] = await Promise.all([
        fetchRecordings(),
        fetchCollections(),
        fetchMemberships(),
        fetchPeakVersions(),
        fetchLibraryFolders(),
      ]);
      set({
        libraryLoaded: true,
        libraryFolders,
        recordings,
        collections,
        memberships,
        recordingMemberships: invertMemberships(memberships),
        peakVersions,
      });
    }),

  reconcileLibrary: () =>
    reconcile(store, async () => {
      const folders = await fetchLibraryFolders();
      set({ libraryFolders: folders });
      const paths = folders.map(({ path }) => path);
      if (paths.length) await invoke("watch_paths", { paths });
      await scanRecordings(store, paths, get().recordings, {
        allWaveforms: true,
      });
    }),

  addLibraryFolder: (path, isDefault = false) =>
    reconcile(store, async () => {
      const separator = sep();
      const folderPath = normalizeFolderPath(path, separator);
      const roots = new Set([folderPath]);
      const overlap = findOverlappingFolder(
        folderPath,
        get().libraryFolders.map((folder) => folder.path),
        separator,
      );
      if (overlap) {
        flashStatus(store, overlapMessage(folderPath, overlap));
        return;
      }
      await invoke("watch_paths", { paths: [folderPath] });
      let folder;
      try {
        folder = await insertLibraryFolder(folderPath, isDefault);
      } catch (error) {
        await invoke("unwatch_folder", { path: folderPath });
        throw error;
      }
      set({ libraryFolders: [...get().libraryFolders, folder] });
      await refreshRecordingPaths(store, await claimRecordings(folder));
      const known = get().recordings.filter(({ filePath }) =>
        isWithinPaths(filePath, roots, separator),
      );
      await scanRecordings(store, [folderPath], known);
    }),

  setUpLibrary: async (paths, defaultPath) => {
    for (const path of paths) {
      await invoke("create_library_folder", { path });
    }
    for (const path of paths) {
      await get().addLibraryFolder(path, path === defaultPath);
    }
  },

  removeLibraryFolder: (id) =>
    reconcile(store, async () => {
      const folder = get().libraryFolders.find((f) => f.id === id);
      if (!folder) return;
      await invoke("unwatch_folder", { path: folder.path });
      const recordingIds = await fetchFolderRecordingIds(id);
      await deleteLibraryFolder(id);
      let remaining = get().libraryFolders.filter((f) => f.id !== id);
      // New recordings always need somewhere to go.
      if (folder.isDefault && remaining.length > 0) {
        await dbSetDefaultLibraryFolder(remaining[0].id);
        remaining = remaining.map((f, index) => ({
          ...f,
          isDefault: index === 0,
        }));
      }
      set({
        libraryFolders: remaining,
        ...withoutRecordings(get(), new Set(recordingIds)),
      });
    }),

  setDefaultLibraryFolder: (id) =>
    reconcile(store, async () => {
      await dbSetDefaultLibraryFolder(id);
      set({
        libraryFolders: get().libraryFolders.map((f) => ({
          ...f,
          isDefault: f.id === id,
        })),
      });
    }),

  relocateLibraryFolder: (id, path) =>
    reconcile(store, async () => {
      const separator = sep();
      const folder = get().libraryFolders.find((f) => f.id === id);
      if (!folder) return;
      const folderPath = normalizeFolderPath(path, separator);
      const overlap = findOverlappingFolder(
        folderPath,
        get()
          .libraryFolders.filter((f) => f.id !== id)
          .map((f) => f.path),
        separator,
      );
      if (overlap) {
        flashStatus(store, overlapMessage(folderPath, overlap));
        return;
      }
      await invoke("unwatch_folder", { path: folder.path });
      try {
        await dbRelocateLibraryFolder(folder, folderPath);
      } catch (error) {
        await invoke("watch_paths", { paths: [folder.path] });
        flashStatus(store, `Could not relocate the folder. ${String(error)}`);
        return;
      }
      const relocated = { ...folder, path: folderPath };
      set({
        libraryFolders: get().libraryFolders.map((f) =>
          f.id === id ? relocated : f,
        ),
        recordings: await fetchRecordings(),
      });
      await invoke("watch_paths", { paths: [folderPath] });
      await refreshRecordingPaths(store, await claimRecordings(relocated));
      const known = get().recordings.filter(
        (recording) => recording.libraryFolderId === id,
      );
      await scanRecordings(store, [folderPath], known);
    }),

  reconcileWatchPaths: (paths) => {
    void reconcile(store, async () => {
      const separator = sep();
      const roots = new Set(get().libraryFolders.map(({ path }) => path));
      const affected = new Set(
        paths.filter((path) => isWithinPaths(path, roots, separator)),
      );
      if (affected.size === 0) return;
      const known = get().recordings.filter(({ filePath }) =>
        isWithinPaths(filePath, affected, separator),
      );
      await scanRecordings(store, [...affected], known);
    }).catch((err) => console.error("Could not reconcile watched paths:", err));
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

  removeRecording: (ids) =>
    reconcile(store, async () => {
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
      set({
        ...withoutRecordings(get(), idSet),
        ...(previousStatus?.startsWith(failureMessage) &&
        get().status === previousStatus
          ? { status: null }
          : {}),
      });
    }),

  toggleCollectionMembership: (recordingIds, collectionId, isMember) =>
    editCollectionMembership(store, recordingIds, collectionId, !isMember),

  addRecordingsToCollection: (recordingIds, collectionId) =>
    editCollectionMembership(store, recordingIds, collectionId, true),

  importRecordings: (filePaths) =>
    reconcile(store, async () => {
      const paths = new Set(filePaths);
      const known = get().recordings.filter(({ filePath }) =>
        paths.has(filePath),
      );
      set({
        status: `Importing ${paths.size} file${paths.size !== 1 ? "s" : ""}…`,
      });
      try {
        await scanRecordings(store, [...paths], known, { force: true });
        set({ status: null });
      } catch (error) {
        set({ status: "Import failed: " + String(error) });
      }
    }),

  saveRecording: (updates) => {
    const { selectedRecordingId } = get();
    return reconcile(store, async () => {
      const recording = get().recordings.find(
        (r) => r.id === selectedRecordingId,
      );
      if (!recording || !selectedRecordingId) return false;
      const fields = {
        title: updates.title ?? null,
        notes: updates.notes ?? null,
      };
      set({ status: "Saving…" });
      try {
        await writeFileMetadata(recording.filePath, {
          title: fields.title,
          comment: fields.notes,
        });
        await updateRecording(selectedRecordingId, fields);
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
          r.id === selectedRecordingId ? { ...r, ...fields } : r,
        ),
      });
      return true;
    });
  },

  normalizeRecording: () => exportRecording(store, "Normalize", normalizeFile),

  trimRecording: (start, end) =>
    exportRecording(store, "Trim", (path) => trimFile(path, start, end)),
});
