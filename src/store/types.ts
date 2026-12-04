import type { ColumnFilter } from "@lib/filterColumns";
import type {
  Collection,
  LibraryFolder,
  Recording,
  RecordingDetails,
  RecordingStatus,
  Scope,
} from "@types";

export interface UiSlice {
  selectedRecordingId: number | null;
  selectedIds: Set<number>;
  scope: Scope;
  filterCollectionIds: Set<number>;
  columnFilters: ColumnFilter[];
  searchQuery: string;
  status: string | null;
  isSettingsOpen: boolean;

  setSelectedRecordingId: (id: number | null) => void;
  setSelectedIds: (ids: Set<number>) => void;
  setScope: (scope: Scope) => void;
  setFilterCollectionIds: (ids: Set<number>) => void;
  setColumnFilters: (filters: ColumnFilter[]) => void;
  clearAllFilters: () => void;
  setSearchQuery: (q: string) => void;
  setStatus: (s: string | null) => void;
  setSettingsOpen: (open: boolean) => void;
}

export interface LibrarySlice {
  recordings: Recording[];
  collections: Collection[];
  // False until the first load, so an empty folder list is not mistaken for a first run.
  libraryLoaded: boolean;
  libraryFolders: LibraryFolder[];
  // collectionId → Set<recordingId>
  memberships: Map<number, Set<number>>;
  // recordingId → Set<collectionId> (inverse of memberships, computed on load)
  recordingMemberships: Map<number, Set<number>>;
  // recordingId → why its file could not be moved to the Trash
  trashErrors: Map<number, string>;

  loadAll: () => Promise<void>;
  reconcileLibrary: () => Promise<void>;
  addLibraryFolder: (path: string, isDefault?: boolean) => Promise<void>;
  setUpLibrary: (paths: string[], defaultPath: string) => Promise<void>;
  removeLibraryFolder: (id: number) => Promise<void>;
  setDefaultLibraryFolder: (id: number) => Promise<void>;
  relocateLibraryFolder: (id: number, path: string) => Promise<void>;
  reconcileWatchPaths: (paths: string[]) => void;
  createCollection: (name: string) => Promise<void>;
  renameCollection: (id: number, name: string) => Promise<void>;
  deleteCollection: (id: number) => Promise<void>;
  toggleCollectionMembership: (
    recordingIds: number[],
    collectionId: number,
    isMember: boolean,
  ) => Promise<void>;
  addRecordingsToCollection: (
    recordingIds: number[],
    collectionId: number,
  ) => Promise<void>;
  setRecordingsStatus: (
    ids: number[],
    status: RecordingStatus,
  ) => Promise<void>;
  emptyRejected: () => Promise<void>;
  setRecordingTag: (
    id: number,
    name: string,
    attached: boolean,
  ) => Promise<boolean>;
  saveRecording: (
    id: number,
    updates: Partial<RecordingDetails>,
  ) => Promise<boolean>;
  normalizeRecording: () => Promise<void>;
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
  verifiedPeakId: number | null;
  checkPeakSources: (targets: Recording[]) => Promise<(string | null)[]>;
  loadPeaks: (id: number) => Promise<void>;
  startPeakComputation: (targets?: Recording[]) => Promise<void>;
}

export type AppState = UiSlice & LibrarySlice & AudioSlice;
