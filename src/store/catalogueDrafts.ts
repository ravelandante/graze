import type { StateCreator } from "zustand";
import type { Recording, RecordingDetails } from "@types";
import type { AppState } from "./types";

interface CatalogueDraft {
  ids: number[];
  changes: Partial<RecordingDetails>;
  status: "editing" | "saving" | "failed";
}

export interface CatalogueDraftSlice {
  catalogueDrafts: Map<string, CatalogueDraft>;
  editCatalogueDraft: (
    ids: number[],
    field: keyof RecordingDetails,
    value: string | null,
  ) => void;
  discardCatalogueDraft: (key: string) => void;
  saveCatalogueDraft: (key: string) => Promise<void>;
}

export function catalogueDraftKey(ids: number[]) {
  return [...new Set(ids)].sort((a, b) => a - b).join(",");
}

export function filterCatalogueDrafts(
  drafts: CatalogueDraftSlice["catalogueDrafts"],
  hasRecording: (id: number) => boolean,
) {
  let next = drafts;
  for (const [key, { ids }] of drafts) {
    if (ids.every(hasRecording)) continue;
    if (next === drafts) next = new Map(drafts);
    next.delete(key);
  }
  return next;
}

export function retainCatalogueDrafts(
  drafts: CatalogueDraftSlice["catalogueDrafts"],
  recordings: Recording[],
) {
  if (drafts.size === 0) return drafts;
  const ids = new Set(recordings.map(({ id }) => id));
  return filterCatalogueDrafts(drafts, (id) => ids.has(id));
}

export const createCatalogueDraftSlice: StateCreator<
  AppState,
  [],
  [],
  CatalogueDraftSlice
> = (set, get) => ({
  catalogueDrafts: new Map(),

  editCatalogueDraft: (ids, field, value) => {
    const { catalogueDrafts, recordings } = get();
    const key = catalogueDraftKey(ids);
    const draft = catalogueDrafts.get(key);
    if (!key || draft?.status === "saving") return;

    const targets = new Set(ids);
    const selected = recordings.filter(({ id }) => targets.has(id));
    if (selected.length !== targets.size) return;

    const changes = { ...draft?.changes };
    if (selected.every((recording) => recording[field] === value)) {
      delete changes[field];
    } else {
      changes[field] = value;
    }

    const next = new Map(catalogueDrafts);
    if (Object.keys(changes).length) {
      next.set(key, { ids: [...targets], changes, status: "editing" });
    } else {
      next.delete(key);
    }
    set({ catalogueDrafts: next });
  },

  discardCatalogueDraft: (key) => {
    const { catalogueDrafts } = get();
    const draft = catalogueDrafts.get(key);
    if (!draft || draft.status === "saving") return;
    const next = new Map(catalogueDrafts);
    next.delete(key);
    set({ catalogueDrafts: next });
  },

  saveCatalogueDraft: async (key) => {
    const { catalogueDrafts, saveRecordings } = get();
    const draft = catalogueDrafts.get(key);
    if (!draft || draft.status === "saving") return;

    const pending: CatalogueDraft = { ...draft, status: "saving" };
    set({ catalogueDrafts: new Map(catalogueDrafts).set(key, pending) });

    let saved = false;
    try {
      saved = await saveRecordings(draft.ids, draft.changes);
    } catch (error) {
      console.warn("Could not complete catalogue save:", error);
    }

    const current = get().catalogueDrafts;
    // A queued library removal can discard this selection while its save waits.
    if (current.get(key) !== pending) return;
    const next = new Map(current);
    if (saved) next.delete(key);
    else next.set(key, { ...draft, status: "failed" });
    set({ catalogueDrafts: next });
  },
});
