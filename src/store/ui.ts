import type { StateCreator } from "zustand";
import {
  DEFAULT_TITLE_PATTERN,
  loadLevelMatchTarget,
  loadSetting,
  saveSetting,
} from "@lib/settings";
import type { AppState, UiSlice } from "./types";

export const createUiSlice: StateCreator<AppState, [], [], UiSlice> = (
  set,
  get,
) => ({
  selectedRecordingId: null,
  selectedIds: new Set<number>(),
  scope: { kind: "inbox" },
  filterCollectionIds: new Set<number>(),
  columnFilters: [],
  searchQuery: "",
  status: null,
  isSettingsOpen: false,
  levelMatchTarget: loadLevelMatchTarget(),
  detailedMaps: loadSetting("detailedMaps", false),
  titlePattern: loadSetting("autoTitles", true)
    ? loadSetting("titlePattern", DEFAULT_TITLE_PATTERN)
    : null,

  setSelectedRecordingId: (id, selection) => {
    const { selectedIds } = get();
    set({
      selectedRecordingId: id,
      ...(selection
        ? { selectedIds: selection }
        : selectedIds.size <= 1
          ? { selectedIds: id !== null ? new Set([id]) : new Set<number>() }
          : {}),
    });
  },
  setScope: (scope) => {
    const current = get().scope;
    // A dynamic collection's view belongs to it, so it doesn't follow to other scopes.
    const leavingView =
      current.kind === "dynamic" &&
      !(scope.kind === "dynamic" && scope.id === current.id);
    set({
      scope,
      ...(leavingView && {
        searchQuery: "",
        columnFilters: [],
        filterCollectionIds: new Set<number>(),
      }),
    });
  },
  setFilterCollectionIds: (ids) => set({ filterCollectionIds: ids }),
  setColumnFilters: (filters) => set({ columnFilters: filters }),
  clearAllFilters: () =>
    set({ columnFilters: [], filterCollectionIds: new Set<number>() }),
  setSearchQuery: (q) => set({ searchQuery: q }),
  setStatus: (s) => set({ status: s }),
  setSettingsOpen: (open) => set({ isSettingsOpen: open }),
  setLevelMatchTarget: (lufs) => {
    saveSetting("levelMatchTarget", lufs);
    set({ levelMatchTarget: lufs });
  },
  setDetailedMaps: (on) => {
    saveSetting("detailedMaps", on);
    set({ detailedMaps: on });
  },
  setTitlePattern: (pattern, on) => {
    saveSetting("titlePattern", pattern);
    saveSetting("autoTitles", on);
    set({ titlePattern: on ? pattern : null });
  },
});
