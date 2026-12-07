import type { StateCreator } from "zustand";
import { loadLevelMatchTarget, saveSetting } from "@lib/settings";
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

  setSelectedRecordingId: (id, selection) => {
    const { selectedIds, selectedRecordingId } = get();
    set({
      selectedRecordingId: id,
      ...(selectedRecordingId === id ? {} : { verifiedPeakId: null }),
      ...(selection
        ? { selectedIds: selection }
        : selectedIds.size <= 1
          ? { selectedIds: id !== null ? new Set([id]) : new Set<number>() }
          : {}),
    });
  },
  setScope: (scope) => set({ scope }),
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
});
