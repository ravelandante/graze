import { invoke } from "@tauri-apps/api/core";
import { sep } from "@tauri-apps/api/path";
import type { StateCreator, StoreApi } from "zustand";
import type { Pin, Places, Recording, RecordingDetails } from "@types";
import {
  setCollectionMembership,
  deleteCollection as dbDeleteCollection,
  renameCollection as dbRenameCollection,
  fetchCollections,
  fetchDynamicCollections,
  insertDynamicCollection,
  updateDynamicCollectionView,
  renameDynamicCollection as dbRenameDynamicCollection,
  deleteDynamicCollection as dbDeleteDynamicCollection,
  fetchMemberships,
  allowLibraryFolders,
  fetchLibraryFolders,
  insertLibraryFolder,
  fetchFolderRecordingIds,
  deleteLibraryFolder,
  setDefaultLibraryFolder as dbSetDefaultLibraryFolder,
  relocateLibraryFolder as dbRelocateLibraryFolder,
  fetchPeakVersions,
  fetchLocationPins,
  setLocationPin,
  setRecordingsPoint as dbSetRecordingsPoint,
  correctPlaces as dbCorrectPlaces,
  fetchRecordings,
  fetchRecordingsByPaths,
  insertCollection,
  upsertRecordings,
  carryPeaksToVersions,
  setRecordingsPresenceByPath,
  updateRecordingStatuses,
  deleteRecordings,
  updateRecording,
  setRecordingTitles,
  markCatalogueWritten,
  PEAK_FORMAT_PREFIX,
  type RecordingHash,
  type RecordingInsert,
} from "@lib/db";
import { trimFile } from "@lib/audio";
import { hasSameAudio, noteMetadataRewrite } from "@lib/metadataRewrites";
import { withLocationPlaces } from "@lib/locations";
import { EMPTY_VIEW, currentView } from "@lib/dynamicCollections";
import { loadOrganiseTemplate, loadSetting } from "@lib/settings";
import { emptyTitles, nextTitle, retitles } from "@lib/titles";
import {
  NAME_FIELDS,
  type OrganiseResult,
  type OrganiseTarget,
} from "@lib/organise";
import {
  TRASH_NAME,
  findOverlappingFolder,
  isWithinPaths,
  normalizeFolderPath,
} from "@lib/paths";
import type { AppState, LibrarySlice } from "./types";
import {
  filterCatalogueDrafts,
  retainCatalogueDrafts,
} from "./catalogueDrafts";

async function refreshRecordingPaths(
  store: StoreApi<AppState>,
  paths: string[],
) {
  const rows = await fetchRecordingsByPaths(paths);
  if (rows.length === 0) return [];

  const fetched = new Map(rows.map((row) => [row.id, row]));
  let targets: Recording[] = [];
  store.setState(({ recordings }) => {
    const pending = new Map(fetched);
    const merged = recordings.map((recording) => {
      const row = pending.get(recording.id);
      if (!row) return recording;
      pending.delete(recording.id);
      return row;
    });
    merged.push(...pending.values());
    merged.sort((a, b) => {
      if (a.importedAt === b.importedAt) return a.id - b.id;
      return a.importedAt > b.importedAt ? -1 : 1;
    });
    targets = merged.filter(({ id }) => fetched.has(id));
    return { recordings: merged };
  });
  // A rescanned location can carry its pin to a new name.
  await refreshLocationPins(store);
  return targets;
}

async function refreshLocationPins(store: StoreApi<AppState>) {
  setLocationPins(store, await fetchLocationPins());
}

function setLocationPins(
  store: StoreApi<AppState>,
  locationPins: Map<string, Pin>,
) {
  store.setState(({ recordings }) => ({
    locationPins,
    recordings: withLocationPlaces(recordings, locationPins),
  }));
}

async function scanRecordings(
  store: StoreApi<AppState>,
  paths: string[],
  known: Recording[],
  { allWaveforms = false, allowRelink = true } = {},
) {
  const changes = await invoke<{
    recordings: RecordingInsert[];
    presentPaths: string[];
    missingPaths: string[];
    offlineRoots: string[];
    audioHashes: RecordingHash[];
  }>("scan_recordings", {
    paths,
    roots: store.getState().libraryFolders.map(({ path }) => path),
    known: Object.fromEntries(
      known.map(
        ({ filePath, fileVersion, presence, recordedAt, audioHash }) => [
          filePath,
          {
            fileVersion,
            presence,
            needsRecordedAt: recordedAt === null,
            needsAudioHash: audioHash === null,
          },
        ],
      ),
    ),
  });
  const state = store.getState();
  const offlineRoots = new Set(changes.offlineRoots);
  const offlineFolderIds = new Set(
    state.libraryFolders
      .filter(({ path }) => offlineRoots.has(path))
      .map(({ id }) => id),
  );
  const offlinePaths = offlineFolderIds.size
    ? state.recordings
        .filter(
          ({ libraryFolderId, presence }) =>
            offlineFolderIds.has(libraryFolderId) && presence !== "offline",
        )
        .map(({ filePath }) => filePath)
    : [];
  const affected = [
    ...changes.recordings.map(({ filePath }) => filePath),
    ...changes.presentPaths,
    ...changes.missingPaths,
    ...offlinePaths,
    ...changes.audioHashes.map(({ filePath }) => filePath),
  ];
  const knownByPath = new Map(known.map((row) => [row.filePath, row]));
  const sameAudio = changes.recordings.flatMap(({ filePath, fileVersion }) => {
    const row = knownByPath.get(filePath);
    return row?.fileVersion &&
      fileVersion &&
      fileVersion !== row.fileVersion &&
      hasSameAudio(row.fileVersion, fileVersion)
      ? [{ id: row.id, from: row.fileVersion, to: fileVersion }]
      : [];
  });
  try {
    await carryPeaksToVersions(sameAudio);
    if (sameAudio.length) {
      const peakVersions = new Map(store.getState().peakVersions);
      for (const { id, from, to } of sameAudio)
        if (peakVersions.get(id) === from) peakVersions.set(id, to);
      store.setState({ peakVersions });
    }
    await upsertRecordings(
      changes.recordings,
      changes.audioHashes,
      allowRelink,
    );
    await setRecordingsPresenceByPath(changes.presentPaths, "present");
    await setRecordingsPresenceByPath(changes.missingPaths, "missing");
    await setRecordingsPresenceByPath(offlinePaths, "offline");
    const offlineLibraryPaths = new Set(state.offlineLibraryPaths);
    for (const path of paths) offlineLibraryPaths.delete(path);
    for (const root of offlineRoots) offlineLibraryPaths.add(root);
    if (
      offlineLibraryPaths.size !== state.offlineLibraryPaths.size ||
      [...offlineLibraryPaths].some(
        (path) => !state.offlineLibraryPaths.has(path),
      )
    ) {
      store.setState({ offlineLibraryPaths });
    }
  } finally {
    const targets = await refreshRecordingPaths(store, affected);
    if (
      (allWaveforms ? store.getState().recordings : targets).some(
        ({ catalogueDirty, presence }) =>
          catalogueDirty && presence === "present",
      )
    ) {
      scheduleCatalogueWrites(store);
    }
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
    catalogueDrafts: filterCatalogueDrafts(
      state.catalogueDrafts,
      (id) => !idSet.has(id),
    ),
    peakVersions: nextPeakVersions,
    peaksCache: nextPeaksCache,
    peakErrorId:
      peakErrorId !== null && idSet.has(peakErrorId) ? null : peakErrorId,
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

const catalogueTimers = new WeakMap<
  StoreApi<AppState>,
  ReturnType<typeof setTimeout>
>();

async function refreshOrganisedRecordings(
  store: StoreApi<AppState>,
  result: OrganiseResult,
) {
  if (result.moved.length) {
    const versionsBefore = new Map(
      store
        .getState()
        .recordings.map(({ id, fileVersion }) => [id, fileVersion]),
    );
    try {
      const updated = await refreshRecordingPaths(
        store,
        result.moved.map(({ toPath }) => toPath),
      );
      const peakVersions = new Map(store.getState().peakVersions);
      for (const { id, fileVersion } of updated) {
        if (fileVersion && peakVersions.get(id) === versionsBefore.get(id)) {
          peakVersions.set(id, fileVersion);
        }
      }
      store.setState({ peakVersions });
      await store.getState().startPeakComputation(updated);
    } catch (error) {
      store
        .getState()
        .reconcileWatchPaths(
          result.moved.flatMap(({ fromPath, toPath }) => [fromPath, toPath]),
        );
      flashStatus(
        store,
        `Files moved. Could not refresh the library. ${String(error)}`,
      );
    }
  }
  const retryPaths = result.issues.flatMap(({ path, toPath }) =>
    toPath ? [path, toPath] : [],
  );
  if (retryPaths.length) store.getState().reconcileWatchPaths(retryPaths);
}

async function autoOrganiseRecordings(
  store: StoreApi<AppState>,
  targets: OrganiseTarget[],
) {
  if (!targets.length || loadSetting("autoOrganise", false) !== true) return;
  try {
    const result = await invoke<OrganiseResult>(
      "automatically_organise_recordings",
      {
        template: loadOrganiseTemplate(),
        targets,
        peakFormatPrefix: PEAK_FORMAT_PREFIX,
      },
    );
    await refreshOrganisedRecordings(store, result);
    const [first] = result.issues;
    if (first) {
      flashStatus(
        store,
        `Could not automatically organise ${result.issues.length} file(s). ${first.error}`,
      );
    }
  } catch (error) {
    flashStatus(
      store,
      `Could not automatically organise the recordings. ${String(error)}`,
    );
  }
}

// For saves that change no field a title is made from, so only an empty Library title changes.
async function saveAutomaticTitles(
  store: StoreApi<AppState>,
  ids: Iterable<number>,
) {
  const { recordings, titlePattern } = store.getState();
  if (!titlePattern) return;
  const targets = new Set(ids);
  const titles = new Map<number, string | null>();
  for (const recording of recordings) {
    if (!targets.has(recording.id)) continue;
    const title = nextTitle(recording, recording, titlePattern);
    if (title !== recording.title) titles.set(recording.id, title);
  }
  try {
    await saveTitles(store, titles);
  } catch (error) {
    flashStatus(store, `Could not save automatic titles. ${String(error)}`);
  }
}

// After fields or places change, automatic titles are rendered from the new fields and files are
// organised from what their names were made of before.
async function followEdits(
  store: StoreApi<AppState>,
  before: Map<number, Recording>,
) {
  const { recordings, titlePattern } = store.getState();
  const titles = new Map<number, string | null>();
  for (const recording of recordings) {
    const previous = before.get(recording.id);
    if (!previous) continue;
    const title = nextTitle(previous, recording, titlePattern);
    if (title !== recording.title) titles.set(recording.id, title);
  }
  try {
    await saveTitles(store, titles);
  } catch (error) {
    flashStatus(store, `Could not save automatic titles. ${String(error)}`);
    return;
  }
  const targets: OrganiseTarget[] = [];
  for (const recording of store.getState().recordings) {
    const previous = before.get(recording.id);
    if (
      previous &&
      recording.status === "library" &&
      recording.presence === "present" &&
      NAME_FIELDS.some((field) => previous[field] !== recording[field])
    ) {
      const { title, location, mic, region, country } = previous;
      targets.push({
        id: recording.id,
        previous: { title, location, mic, region, country },
      });
    }
  }
  await autoOrganiseRecordings(store, targets);
}

// The recordings that take a location's pin, before it changes.
function usingPin(store: StoreApi<AppState>, name: string) {
  return new Map(
    store
      .getState()
      .recordings.filter(
        ({ location, latitude }) => location === name && latitude === null,
      )
      .map((recording) => [recording.id, recording]),
  );
}

async function saveTitles(
  store: StoreApi<AppState>,
  titles: Map<number, string | null>,
) {
  if (!titles.size) return;
  await setRecordingTitles(titles);
  store.setState(({ recordings }) => ({
    recordings: recordings.map((recording) =>
      titles.has(recording.id)
        ? {
            ...recording,
            title: titles.get(recording.id) ?? null,
            catalogueDirty: true,
          }
        : recording,
    ),
  }));
  scheduleCatalogueWrites(store);
}

async function saveAndOrganiseTitles(
  store: StoreApi<AppState>,
  titles: Map<number, string | null>,
) {
  const { recordings } = store.getState();
  try {
    await saveTitles(store, titles);
  } catch (error) {
    flashStatus(store, `Could not save the titles. ${String(error)}`);
    return;
  }
  await autoOrganiseRecordings(
    store,
    recordings
      .filter(
        ({ id, status, presence }) =>
          titles.has(id) && status === "library" && presence === "present",
      )
      .map(({ id, title, location, mic, region, country }) => ({
        id,
        previous: { title, location, mic, region, country },
      })),
  );
}

function scheduleCatalogueWrites(store: StoreApi<AppState>) {
  clearTimeout(catalogueTimers.get(store));
  catalogueTimers.set(
    store,
    setTimeout(() => {
      catalogueTimers.delete(store);
      void writePendingCatalogue(store);
    }, 400),
  );
}

async function writePendingCatalogue(store: StoreApi<AppState>) {
  const ids = store
    .getState()
    .recordings.filter(
      ({ catalogueDirty, presence }) =>
        catalogueDirty && presence === "present",
    )
    .map(({ id }) => id);
  const failures: string[] = [];
  for (const id of ids) {
    if (catalogueTimers.has(store)) break;
    await reconcile(store, async () => {
      const row = store
        .getState()
        .recordings.find((recording) => recording.id === id);
      if (
        !row?.catalogueDirty ||
        row.presence !== "present" ||
        !row.fileVersion
      )
        return;
      const {
        filePath,
        fileVersion,
        title,
        notes,
        tags,
        location,
        mic,
        perspective,
        recordedAt,
        latitude,
        longitude,
      } = row;
      try {
        const stamp = await invoke<
          Pick<Recording, "fileVersion" | "fileSizeBytes">
        >("write_catalogue_metadata", {
          filePath,
          version: fileVersion,
          fields: {
            title,
            notes,
            tags,
            location,
            mic,
            perspective,
            recordedAt,
            point:
              latitude === null || longitude === null
                ? null
                : { latitude, longitude },
          },
        });
        if (stamp.fileVersion)
          noteMetadataRewrite(fileVersion, stamp.fileVersion);
        await markCatalogueWritten(id, stamp);
        const saved = { ...row, ...stamp, catalogueDirty: false };
        store.setState(({ recordings, peakVersions }) => {
          const updated = {
            recordings: recordings.map((recording) =>
              recording.id === id ? saved : recording,
            ),
          };
          if (peakVersions.get(id) !== fileVersion || !stamp.fileVersion)
            return updated;
          return {
            ...updated,
            peakVersions: new Map(peakVersions).set(id, stamp.fileVersion),
          };
        });
        await store.getState().startPeakComputation([saved]);
      } catch (error) {
        failures.push(`${row.fileName}: ${String(error)}`);
      }
    });
  }
  if (failures.length) {
    flashStatus(
      store,
      `Catalogue saved in Graze. Could not write metadata to ${failures.length} file(s). ${failures[0]}`,
    );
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
  dynamicCollections: [],
  libraryLoaded: false,
  libraryFolders: [],
  offlineLibraryPaths: new Set(),
  memberships: new Map(),
  recordingMemberships: new Map(),
  trashErrors: new Map(),
  locationPins: new Map(),
  trimmingRecordingId: null,

  loadAll: () =>
    reconcile(store, async () => {
      await allowLibraryFolders();
      const [
        recordings,
        collections,
        dynamicCollections,
        memberships,
        peakVersions,
        libraryFolders,
        locationPins,
      ] = await Promise.all([
        fetchRecordings(),
        fetchCollections(),
        fetchDynamicCollections(),
        fetchMemberships(),
        fetchPeakVersions(),
        fetchLibraryFolders(),
        fetchLocationPins(),
      ]);
      set({
        // Open on Inbox only when there is something to triage.
        ...(get().libraryLoaded ||
        recordings.some(({ status }) => status === "inbox")
          ? {}
          : { scope: { kind: "library" } }),
        libraryLoaded: true,
        libraryFolders,
        recordings,
        catalogueDrafts: retainCatalogueDrafts(
          get().catalogueDrafts,
          recordings,
        ),
        collections,
        dynamicCollections,
        memberships,
        recordingMemberships: invertMemberships(memberships),
        peakVersions,
        locationPins,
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

  importRecordings: (source, template, revision) =>
    reconcile(store, async () => {
      const copied = await invoke<string[]>("import_recordings", {
        source,
        template,
        revision,
      });
      if (!copied.length) return;
      try {
        await scanRecordings(store, copied, [], { allowRelink: false });
        const imported = new Set(
          get()
            .recordings.filter(({ status }) => status === "inbox")
            .map(({ filePath }) => filePath),
        );
        const unreadable = copied.filter((path) => !imported.has(path)).length;
        if (unreadable) {
          flashStatus(
            store,
            `Copied ${copied.length} files. Graze could not read ${unreadable} of them.`,
          );
          return;
        }
        flashStatus(
          store,
          `Imported ${copied.length} ${copied.length === 1 ? "recording" : "recordings"} to Inbox.`,
        );
      } catch (error) {
        flashStatus(
          store,
          `Files copied. Could not refresh the Inbox. ${String(error)}`,
        );
      }
    }),

  checkLibraryFolders: () =>
    reconcile(store, async () => {
      const { libraryFolders, offlineLibraryPaths, recordings } = get();
      if (!libraryFolders.length) return;
      const offline = new Set(
        await invoke<string[]>("offline_library_folders", {
          paths: libraryFolders.map(({ path }) => path),
        }),
      );
      const changed = libraryFolders.filter(
        ({ path }) => offline.has(path) !== offlineLibraryPaths.has(path),
      );
      if (!changed.length) return;
      const ids = new Set(changed.map(({ id }) => id));
      // A native watch can still refer to the previous mount of the folder.
      for (const { path } of changed) await invoke("unwatch_folder", { path });
      const paths = changed.map(({ path }) => path);
      await invoke("watch_paths", { paths });
      await scanRecordings(
        store,
        paths,
        recordings.filter(({ libraryFolderId }) => ids.has(libraryFolderId)),
      );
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
      await allowLibraryFolders();
      set({ libraryFolders: [...get().libraryFolders, folder] });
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
        offlineLibraryPaths: new Set(
          remaining
            .map(({ path }) => path)
            .filter((path) => get().offlineLibraryPaths.has(path)),
        ),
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
      const offlineLibraryPaths = new Set(get().offlineLibraryPaths);
      offlineLibraryPaths.delete(folder.path);
      const recordings = await fetchRecordings();
      set({
        libraryFolders: get().libraryFolders.map((f) =>
          f.id === id ? relocated : f,
        ),
        offlineLibraryPaths,
        recordings,
        catalogueDrafts: retainCatalogueDrafts(
          get().catalogueDrafts,
          recordings,
        ),
      });
      await invoke("watch_paths", { paths: [folderPath] });
      const known = get().recordings.filter(
        (recording) => recording.libraryFolderId === id,
      );
      await scanRecordings(store, [folderPath], known);
    }),

  reconcileWatchPaths: (paths) => {
    void reconcile(store, async () => {
      const separator = sep();
      const { libraryFolders, offlineLibraryPaths } = get();
      const roots = new Set(
        libraryFolders
          .map(({ path }) => path)
          .filter((path) => !offlineLibraryPaths.has(path)),
      );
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
    const { filterCollectionIds, scope } = get();
    if (scope.kind === "collection" && scope.id === id)
      set({ scope: { kind: "library" } });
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

  openDynamicCollection: (id) => {
    const { dynamicCollections, collections } = get();
    const view =
      dynamicCollections.find((c) => c.id === id)?.view ?? EMPTY_VIEW;
    set({
      scope: { kind: "dynamic", id },
      searchQuery: view.search,
      columnFilters: view.columnFilters,
      // A collection deleted since the view was saved no longer narrows it.
      filterCollectionIds: new Set(
        view.collectionIds.filter((cid) =>
          collections.some((c) => c.id === cid),
        ),
      ),
    });
  },

  saveDynamicCollection: async (name) => {
    const id = await insertDynamicCollection(name, currentView(get()));
    set({ dynamicCollections: await fetchDynamicCollections() });
    get().openDynamicCollection(id);
  },

  updateDynamicCollection: async (id) => {
    await updateDynamicCollectionView(id, currentView(get()));
    set({ dynamicCollections: await fetchDynamicCollections() });
  },

  renameDynamicCollection: async (id, name) => {
    await dbRenameDynamicCollection(id, name);
    set({ dynamicCollections: await fetchDynamicCollections() });
  },

  deleteDynamicCollection: async (id) => {
    const { scope, setScope } = get();
    if (scope.kind === "dynamic" && scope.id === id)
      setScope({ kind: "library" });
    await dbDeleteDynamicCollection(id);
    set({
      dynamicCollections: get().dynamicCollections.filter((c) => c.id !== id),
    });
  },

  removeRecordingsFromCollection: (recordingIds, collectionId) =>
    editCollectionMembership(store, recordingIds, collectionId, false),

  addRecordingsToCollection: (recordingIds, collectionId) =>
    editCollectionMembership(store, recordingIds, collectionId, true),

  applyTriageDecision: (ids, decision) =>
    reconcile(store, async () => {
      const targets = new Set(ids);
      const { recordings, trashErrors } = get();
      const previous = new Map<
        number,
        Pick<Recording, "status" | "statusBeforeRejection">
      >();
      const next = new Map(previous);
      for (const { id, status, statusBeforeRejection } of recordings) {
        if (!targets.has(id)) continue;
        switch (decision) {
          case "keep":
            if (status !== "inbox") continue;
            next.set(id, { status: "library", statusBeforeRejection: null });
            break;
          case "reject":
            if (status === "rejected") continue;
            next.set(id, { status: "rejected", statusBeforeRejection: status });
            break;
          case "restore":
            if (status !== "rejected") continue;
            next.set(id, {
              status: statusBeforeRejection ?? "inbox",
              statusBeforeRejection: null,
            });
            break;
        }
        previous.set(id, { status, statusBeforeRejection });
      }
      if (next.size === 0) return;

      // Update first so triage can continue while SQLite saves the decision.
      set({
        recordings: recordings.map((r) =>
          next.has(r.id) ? { ...r, ...next.get(r.id) } : r,
        ),
      });
      try {
        await updateRecordingStatuses(
          Array.from(next, ([id, fields]) => ({ id, ...fields })),
        );
        if (trashErrors.size > 0) {
          const remaining = new Map(trashErrors);
          for (const id of next.keys()) remaining.delete(id);
          set({ trashErrors: remaining });
        }
      } catch (error) {
        set(({ recordings }) => ({
          recordings: recordings.map((r) =>
            previous.has(r.id) ? { ...r, ...previous.get(r.id) } : r,
          ),
        }));
        flashStatus(store, `Could not update the recording. ${String(error)}`);
        return;
      }
      // Before organising, so that the moved file is named after the title.
      await saveAutomaticTitles(
        store,
        [...next]
          .filter(([, { status }]) => status === "library")
          .map(([id]) => id),
      );
      if (decision === "keep") {
        await autoOrganiseRecordings(
          store,
          Array.from(next.keys(), (id) => ({ id })),
        );
      }
    }),

  emptyRejected: () =>
    // Queued with watcher events so the Trash moves are not seen as missing files.
    reconcile(store, async () => {
      const rejected = get().recordings.filter(
        ({ status }) => status === "rejected",
      );
      if (rejected.length === 0) return;
      const idsByPath = new Map(
        rejected.map(({ id, filePath }) => [filePath, id]),
      );
      let results: { path: string; error: string | null }[];
      try {
        results = await invoke("trash_recordings", {
          paths: rejected.map(({ filePath }) => filePath),
          roots: get().libraryFolders.map(({ path }) => path),
        });
      } catch (error) {
        flashStatus(store, `Could not empty Rejected. ${String(error)}`);
        return;
      }
      const removed = new Set<number>();
      const trashErrors = new Map<number, string>();
      for (const { path, error } of results) {
        const id = idsByPath.get(path);
        if (id === undefined) continue;
        if (error === null) removed.add(id);
        else trashErrors.set(id, error);
      }
      try {
        await deleteRecordings([...removed]);
      } catch (error) {
        // The files are already in the Trash, so the next scan marks them missing.
        flashStatus(store, `Could not remove the rows. ${String(error)}`);
        set({ trashErrors });
        return;
      }
      set((state) => {
        const memberships = new Map(
          [...state.memberships].map(([collectionId, members]) => [
            collectionId,
            new Set([...members].filter((id) => !removed.has(id))),
          ]),
        );
        const selectedIds = new Set(
          [...state.selectedIds].filter((id) => !removed.has(id)),
        );
        return {
          recordings: state.recordings.filter(({ id }) => !removed.has(id)),
          catalogueDrafts: filterCatalogueDrafts(
            state.catalogueDrafts,
            (id) => !removed.has(id),
          ),
          memberships,
          recordingMemberships: invertMemberships(memberships),
          selectedIds,
          ...(state.selectedRecordingId !== null &&
          removed.has(state.selectedRecordingId)
            ? { selectedRecordingId: null }
            : {}),
          trashErrors,
        };
      });
      const moved = `Moved ${removed.size} recording${removed.size === 1 ? "" : "s"} to the ${TRASH_NAME}.`;
      flashStatus(
        store,
        trashErrors.size === 0
          ? moved
          : `${moved} ${trashErrors.size} could not be moved.`,
      );
    }),

  applyOrganiseMoves: (template, moves) =>
    reconcile(store, async () => {
      const result = await invoke<OrganiseResult>("apply_organise_moves", {
        template,
        moves,
        peakFormatPrefix: PEAK_FORMAT_PREFIX,
      });
      await refreshOrganisedRecordings(store, result);
      return result;
    }),

  forgetMissingRecordings: (ids) =>
    reconcile(store, async () => {
      const requested = new Set(ids);
      const missing = get().recordings.filter(
        ({ id, presence }) => requested.has(id) && presence === "missing",
      );
      if (!missing.length) {
        if (requested.size)
          flashStatus(store, "The recordings are no longer missing.");
        return;
      }
      try {
        // A file or drive can return while the confirmation is open.
        await scanRecordings(
          store,
          missing.map(({ filePath }) => filePath),
          missing,
        );
        const removed = new Set(
          await deleteRecordings(
            missing.map(({ id }) => id),
            "missing",
          ),
        );
        if (removed.size) {
          set((state) => {
            const trashErrors = new Map(state.trashErrors);
            for (const id of removed) trashErrors.delete(id);
            return { ...withoutRecordings(state, removed), trashErrors };
          });
        }
        const skipped = requested.size - removed.size;
        const forgotten =
          removed.size === 1
            ? "Forgot 1 recording."
            : `Forgot ${removed.size} recordings.`;
        flashStatus(
          store,
          skipped ? `${forgotten} ${skipped} no longer missing.` : forgotten,
        );
      } catch (error) {
        flashStatus(store, `Could not forget the recordings. ${String(error)}`);
      }
    }),

  pinLocation: (name, point) =>
    reconcile(store, async () => {
      const before = usingPin(store, name);
      let places: Places | null;
      try {
        places = await setLocationPin(name, point);
      } catch (error) {
        flashStatus(store, `Could not pin ${name}. ${String(error)}`);
        return false;
      }
      const next = new Map(get().locationPins);
      if (point && places) next.set(name, { ...point, ...places });
      else next.delete(name);
      setLocationPins(store, next);
      await followEdits(store, before);
      return true;
    }),

  correctPlaces: (target, places) =>
    reconcile(store, async () => {
      let saved: Places | null;
      try {
        saved = await dbCorrectPlaces(target, places);
      } catch (error) {
        flashStatus(store, `Could not correct the places. ${String(error)}`);
        return false;
      }
      if (!saved) return true;
      const before =
        target.kind === "location"
          ? usingPin(store, target.name)
          : new Map(
              get()
                .recordings.filter(({ id }) => target.ids.includes(id))
                .map((recording) => [recording.id, recording]),
            );
      if (target.kind === "location") {
        const { locationPins } = get();
        const pin = locationPins.get(target.name);
        if (pin)
          setLocationPins(
            store,
            new Map(locationPins).set(target.name, { ...pin, ...saved }),
          );
      } else {
        const ids = new Set(target.ids);
        set(({ recordings }) => ({
          recordings: recordings.map((recording) =>
            ids.has(recording.id) && recording.latitude !== null
              ? { ...recording, ...saved }
              : recording,
          ),
        }));
      }
      await followEdits(store, before);
      return true;
    }),

  retitleRecordings: (from, to) =>
    reconcile(store, () =>
      saveAndOrganiseTitles(store, retitles(get().recordings, from, to)),
    ),

  fillEmptyTitles: () =>
    reconcile(store, async () => {
      const { recordings, titlePattern } = get();
      if (!titlePattern) return;
      await saveAndOrganiseTitles(store, emptyTitles(recordings, titlePattern));
    }),

  setRecordingsPoint: (ids, point) =>
    reconcile(store, async () => {
      if (ids.length === 0) return false;
      const targets = new Set(ids);
      const before = new Map(
        get()
          .recordings.filter(({ id }) => targets.has(id))
          .map((recording) => [recording.id, recording]),
      );
      let places: Places | null;
      try {
        places = await dbSetRecordingsPoint(ids, point);
      } catch (error) {
        flashStatus(store, `Could not save the point. ${String(error)}`);
        return false;
      }
      set(({ recordings, locationPins }) => ({
        // Without its own point, a recording falls back to its location's places.
        recordings: withLocationPlaces(
          recordings.map((recording) =>
            targets.has(recording.id)
              ? {
                  ...recording,
                  latitude: point?.latitude ?? null,
                  longitude: point?.longitude ?? null,
                  region: places?.region ?? null,
                  country: places?.country ?? null,
                  continent: places?.continent ?? null,
                  catalogueDirty: true,
                }
              : recording,
          ),
          locationPins,
        ),
      }));
      scheduleCatalogueWrites(store);
      await followEdits(store, before);
      return true;
    }),

  setRecordingsTag: (ids, name, attached) =>
    reconcile(store, async () => {
      const targets = new Set(ids);
      const recordingIds = get()
        .recordings.filter(({ id }) => targets.has(id))
        .map(({ id }) => id);
      if (recordingIds.length === 0) return false;
      try {
        const tagsById = await invoke<Record<number, string[]>>(
          "set_recordings_tag",
          {
            recordingIds,
            name,
            attached,
          },
        );
        const changed = get()
          .recordings.filter(
            ({ id, tags }) =>
              tagsById[id] && tags.length !== tagsById[id].length,
          )
          .map(({ id }) => id);
        set(({ recordings }) => ({
          recordings: recordings.map((recording) =>
            tagsById[recording.id]
              ? {
                  ...recording,
                  tags: tagsById[recording.id],
                  catalogueDirty:
                    recording.catalogueDirty ||
                    recording.tags.length !== tagsById[recording.id].length,
                }
              : recording,
          ),
        }));
        scheduleCatalogueWrites(store);
        await saveAutomaticTitles(store, changed);
        return true;
      } catch (error) {
        flashStatus(store, `Could not update tags. ${String(error)}`);
        return false;
      }
    }),

  saveRecordings: (ids, updates) =>
    reconcile(store, async () => {
      const targets = new Set(ids);
      const recordings = get().recordings.filter(({ id }) => targets.has(id));
      if (targets.size === 0 || recordings.length !== targets.size)
        return false;

      const changes = Object.entries(updates) as [
        keyof RecordingDetails,
        string | null,
      ][];
      const { titlePattern } = get();
      const saved = new Map<number, RecordingDetails>();
      const before = new Map<number, Recording>();
      const failures: string[] = [];
      set({ status: "Saving…" });
      for (const recording of recordings) {
        if (changes.every(([field, value]) => recording[field] === value))
          continue;
        const { id, title, notes, location, mic, perspective } = recording;
        const fields = { title, notes, location, mic, perspective, ...updates };
        // A new location's places are known once its pin is read back, so followEdits titles it.
        if (!("location" in updates))
          fields.title = nextTitle(
            recording,
            { ...recording, ...fields },
            titlePattern,
          );
        try {
          await updateRecording(id, fields);
          saved.set(id, fields);
          before.set(id, recording);
        } catch (error) {
          failures.push(`${recording.fileName}: ${String(error)}`);
        }
      }
      set(({ recordings }) => ({
        status: null,
        recordings: recordings.map((r) =>
          saved.has(r.id)
            ? { ...r, ...saved.get(r.id), catalogueDirty: true }
            : r,
        ),
      }));
      if (saved.size) scheduleCatalogueWrites(store);
      // Renaming a location's last recording moves its pin to the new name.
      if ("location" in updates && saved.size) await refreshLocationPins(store);
      await followEdits(store, before);
      if (failures.length) {
        const summary =
          recordings.length === 1
            ? "Save failed"
            : `Could not save ${failures.length} of ${recordings.length} recordings`;
        flashStatus(store, `${summary}: ${failures[0]}`);
        return false;
      }
      return true;
    }),

  trimRecording: async (recording, start, end) => {
    if (get().trimmingRecordingId !== null) return false;
    set({ trimmingRecordingId: recording.id, status: "Applying trim…" });
    try {
      return await reconcile(store, async () => {
        const source = get().recordings.find(({ id }) => id === recording.id);
        if (
          source?.presence !== "present" ||
          !source.fileVersion ||
          source.fileVersion !== recording.fileVersion ||
          source.filePath !== recording.filePath
        ) {
          throw new Error("The recording has changed");
        }
        const keepOriginal = loadSetting("keepTrimOriginals", false);
        const originalsRoot = keepOriginal
          ? get().libraryFolders.find(({ id }) => id === source.libraryFolderId)
              ?.path
          : undefined;
        if (keepOriginal && !originalsRoot) {
          throw new Error("The recording’s library folder is unavailable");
        }
        const saved = await trimFile(
          source.filePath,
          start,
          end,
          source.fileVersion,
          originalsRoot ?? null,
        );
        try {
          await upsertRecordings([saved]);
          const targets = await refreshRecordingPaths(store, [saved.filePath]);
          await get().startPeakComputation(targets);
          flashStatus(store, "Trim applied.");
        } catch (error) {
          // The file is already installed, so retrying the same cut would trim it twice.
          get().reconcileWatchPaths([saved.filePath]);
          flashStatus(
            store,
            `Trim applied. Could not update the library. ${String(error)}`,
          );
        }
        return true;
      });
    } catch (error) {
      flashStatus(store, `Could not apply trim. ${String(error)}`);
      return false;
    } finally {
      set({ trimmingRecordingId: null });
    }
  },
});
