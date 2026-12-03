import type { StateCreator } from "zustand";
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

  setSelectedRecordingId: (id) => {
    const { selectedIds, selectedRecordingId } = get();
    set({
      selectedRecordingId: id,
      ...(selectedRecordingId === id ? {} : { verifiedPeakId: null }),
      ...(selectedIds.size <= 1
        ? { selectedIds: id !== null ? new Set([id]) : new Set<number>() }
        : {}),
    });
  },
  setSelectedIds: (ids) => set({ selectedIds: ids }),
  setScope: (scope) => set({ scope }),
  setFilterCollectionIds: (ids) => set({ filterCollectionIds: ids }),
  setColumnFilters: (filters) => set({ columnFilters: filters }),
  clearAllFilters: () =>
    set({ columnFilters: [], filterCollectionIds: new Set<number>() }),
  setSearchQuery: (q) => set({ searchQuery: q }),
  setStatus: (s) => set({ status: s }),
  setSettingsOpen: (open) => set({ isSettingsOpen: open }),
});
