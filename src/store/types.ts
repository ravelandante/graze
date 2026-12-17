import type { DynamicCollection } from "@lib/dynamicCollections";
import type { ColumnFilter } from "@lib/filterColumns";
import type { OrganiseMove, OrganiseResult } from "@lib/organise";
import type {
  Collection,
  LibraryFolder,
  Pin,
  PinTarget,
  Places,
  Point,
  Recording,
  RecordingDetails,
  Scope,
  TriageDecision,
} from "@types";
import type { CatalogueDraftSlice } from "./catalogueDrafts";

export interface UiSlice {
  selectedRecordingId: number | null;
  selectedIds: Set<number>;
  scope: Scope;
  filterCollectionIds: Set<number>;
  columnFilters: ColumnFilter[];
  searchQuery: string;
  status: string | null;
  isSettingsOpen: boolean;
  levelMatchTarget: number;
  detailedMaps: boolean;
  // null while automatic titles are switched off.
  titlePattern: string | null;

  setSelectedRecordingId: (id: number | null, selection?: Set<number>) => void;
  setScope: (scope: Scope) => void;
  setFilterCollectionIds: (ids: Set<number>) => void;
  setColumnFilters: (filters: ColumnFilter[]) => void;
  clearAllFilters: () => void;
  setSearchQuery: (q: string) => void;
  setStatus: (s: string | null) => void;
  setSettingsOpen: (open: boolean) => void;
  setLevelMatchTarget: (lufs: number) => void;
  setDetailedMaps: (on: boolean) => void;
  setTitlePattern: (pattern: string, on: boolean) => void;
}

export interface LibrarySlice {
  recordings: Recording[];
  collections: Collection[];
  dynamicCollections: DynamicCollection[];
  // False until the first load, so an empty folder list is not mistaken for a first run.
  libraryLoaded: boolean;
  libraryFolders: LibraryFolder[];
  offlineLibraryPaths: Set<string>;
  // collectionId → Set<recordingId>
  memberships: Map<number, Set<number>>;
  // recordingId → Set<collectionId> (inverse of memberships, computed on load)
  recordingMemberships: Map<number, Set<number>>;
  // recordingId → why its file could not be moved to the Trash
  trashErrors: Map<number, string>;
  // location value → its pin
  locationPins: Map<string, Pin>;

  loadAll: () => Promise<void>;
  reconcileLibrary: () => Promise<void>;
  importRecordings: (
    source: string,
    template: string,
    revision: string,
  ) => Promise<void>;
  checkLibraryFolders: () => Promise<void>;
  addLibraryFolder: (path: string, isDefault?: boolean) => Promise<void>;
  setUpLibrary: (paths: string[], defaultPath: string) => Promise<void>;
  removeLibraryFolder: (id: number) => Promise<void>;
  setDefaultLibraryFolder: (id: number) => Promise<void>;
  relocateLibraryFolder: (id: number, path: string) => Promise<void>;
  reconcileWatchPaths: (paths: string[]) => void;
  createCollection: (name: string) => Promise<void>;
  renameCollection: (id: number, name: string) => Promise<void>;
  deleteCollection: (id: number) => Promise<void>;
  openDynamicCollection: (id: number) => void;
  // Saves the current view and opens the new collection.
  saveDynamicCollection: (name: string) => Promise<void>;
  updateDynamicCollection: (id: number) => Promise<void>;
  renameDynamicCollection: (id: number, name: string) => Promise<void>;
  deleteDynamicCollection: (id: number) => Promise<void>;
  removeRecordingsFromCollection: (
    recordingIds: number[],
    collectionId: number,
  ) => Promise<void>;
  addRecordingsToCollection: (
    recordingIds: number[],
    collectionId: number,
  ) => Promise<void>;
  applyTriageDecision: (
    ids: number[],
    decision: TriageDecision,
  ) => Promise<void>;
  emptyRejected: () => Promise<void>;
  applyOrganiseMoves: (
    template: string,
    moves: OrganiseMove[],
  ) => Promise<OrganiseResult>;
  forgetMissingRecordings: (ids: number[]) => Promise<void>;
  setRecordingsTag: (
    ids: number[],
    name: string,
    attached: boolean,
  ) => Promise<boolean>;
  saveRecordings: (
    ids: number[],
    updates: Partial<RecordingDetails>,
  ) => Promise<boolean>;
  pinLocation: (name: string, point: Point | null) => Promise<boolean>;
  setRecordingsPoint: (ids: number[], point: Point | null) => Promise<boolean>;
  // Without places, the correction is dropped.
  correctPlaces: (target: PinTarget, places: Places | null) => Promise<boolean>;
  // Saves the titles that still follow the previous pattern from the new one.
  retitleRecordings: (from: string, to: string) => Promise<void>;
  fillEmptyTitles: () => Promise<void>;
  trimmingRecordingId: number | null;
  trimRecording: (
    recording: Recording,
    start: number,
    end: number,
  ) => Promise<boolean>;
}

export interface AudioSlice {
  peakVersions: Map<number, string>;
  peaksCache: Map<number, number[][]>;
  peakErrorId: number | null;
  checkPeakSources: (targets: Recording[]) => Promise<(string | null)[]>;
  loadPeaks: (id: number) => Promise<void>;
  preloadPeaks: (ids: number[]) => Promise<void>;
  startPeakComputation: (targets?: Recording[]) => Promise<void>;
}

export type AppState = UiSlice &
  LibrarySlice &
  AudioSlice &
  CatalogueDraftSlice;
