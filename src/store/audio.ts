import { invoke } from "@tauri-apps/api/core";
import type { StateCreator } from "zustand";
import { fetchPeaks, savePeaks } from "@lib/db";
import type { Recording } from "@types";
import type { AppState, AudioSlice } from "./types";

// Parsed peaks are tens of KB per recording, so only a bounded window of
// recently used recordings is kept in memory; the rest stay in the DB.
const MAX_CACHED_PEAKS = 30;
const PEAK_CONCURRENCY = 2;

function samePeakSource(a: Recording, b: Recording): boolean {
  return a.filePath === b.filePath && a.fileSizeBytes === b.fileSizeBytes;
}

function hasUsablePeaks(peaks: number[][] | null): peaks is number[][] {
  return (
    Array.isArray(peaks) &&
    peaks.length > 0 &&
    peaks.every(
      (channel) =>
        Array.isArray(channel) &&
        channel.length > 0 &&
        channel.every(Number.isFinite),
    )
  );
}

function cacheWithEviction(
  cache: Map<number, number[][]>,
  id: number,
  peaks: number[][],
  keep: number | null,
): Map<number, number[][]> {
  const next = new Map(cache);
  next.delete(id); // re-insert so this entry becomes the newest
  next.set(id, peaks);
  for (const key of next.keys()) {
    if (next.size <= MAX_CACHED_PEAKS) break;
    if (key === id || key === keep) continue;
    next.delete(key);
  }
  return next;
}

export const createAudioSlice: StateCreator<AppState, [], [], AudioSlice> = (
  set,
  get,
) => {
  const pending = new Map<number, Recording>();
  const active = new Map<number, Recording>();
  const reading = new Set<number>();
  let indexedRecordings: Recording[] | undefined;
  let recordingsById = new Map<number, Recording>();

  function getRecording(id: number) {
    const { recordings } = get();
    if (indexedRecordings !== recordings) {
      indexedRecordings = recordings;
      recordingsById = new Map(recordings.map((row) => [row.id, row]));
    }
    return recordingsById.get(id);
  }

  function isCurrentPeakSource(recording: Recording) {
    const current = getRecording(recording.id);
    return current?.status === "present" && samePeakSource(recording, current);
  }

  function canCompute(recording: Recording) {
    return isCurrentPeakSource(recording) && !get().hasPeaks.has(recording.id);
  }

  function reportPeakError(recording: Recording, err: unknown) {
    console.warn(`Could not prepare waveform for ${recording.fileName}:`, err);
    if (
      get().selectedRecordingId === recording.id &&
      isCurrentPeakSource(recording)
    ) {
      set({ peakErrorId: recording.id });
    }
  }

  function processNext() {
    while (active.size < PEAK_CONCURRENCY) {
      const selectedId = get().selectedRecordingId;
      let next =
        selectedId != null && !active.has(selectedId)
          ? pending.get(selectedId)
          : undefined;
      if (!next) {
        for (const [id, recording] of pending) {
          if (active.has(id)) continue;
          next = recording;
          break;
        }
      }
      if (!next) return;
      pending.delete(next.id);
      if (!canCompute(next)) continue;
      active.set(next.id, next);
      void compute(next);
    }
  }

  async function compute(recording: Recording) {
    const { id, filePath } = recording;
    try {
      const peaks = await invoke<number[][]>("compute_peaks", { filePath });
      if (!canCompute(recording)) return;
      if (!hasUsablePeaks(peaks)) throw new Error("No waveform peaks returned");
      await savePeaks(id, peaks);
      if (!isCurrentPeakSource(recording)) return;
      set((state) => ({
        hasPeaks: new Set(state.hasPeaks).add(id),
        ...(state.selectedRecordingId === id
          ? { peaksCache: cacheWithEviction(state.peaksCache, id, peaks, id) }
          : {}),
      }));
    } catch (err) {
      reportPeakError(recording, err);
    } finally {
      active.delete(id);
      processNext();
    }
  }

  return {
    hasPeaks: new Set<number>(),
    peaksCache: new Map<number, number[][]>(),
    peakErrorId: null,

    loadPeaks: async (id) => {
      const recording = getRecording(id);
      if (recording?.status !== "present" || reading.has(id)) return;
      const { peaksCache, hasPeaks, selectedRecordingId, peakErrorId } = get();
      if (peakErrorId === id) set({ peakErrorId: null });
      const cached = peaksCache.get(id);
      if (cached) {
        set({
          peaksCache: cacheWithEviction(
            peaksCache,
            id,
            cached,
            selectedRecordingId,
          ),
        });
        return;
      }
      if (!hasPeaks.has(id)) {
        get().startPeakComputation([recording]);
        return;
      }
      reading.add(id);
      try {
        const peaks = await fetchPeaks(id);
        if (!isCurrentPeakSource(recording)) return;
        if (!hasUsablePeaks(peaks)) {
          const nextHasPeaks = new Set(get().hasPeaks);
          nextHasPeaks.delete(id);
          set({ hasPeaks: nextHasPeaks });
          get().startPeakComputation([recording]);
          return;
        }
        set((state) => ({
          peaksCache: cacheWithEviction(
            state.peaksCache,
            id,
            peaks,
            state.selectedRecordingId,
          ),
        }));
      } catch (err) {
        reportPeakError(recording, err);
      } finally {
        reading.delete(id);
      }
    },

    startPeakComputation: (targets?: Recording[]) => {
      for (const recording of targets ?? get().recordings) {
        if (!canCompute(recording)) continue;
        const running = active.get(recording.id);
        if (running && samePeakSource(recording, running)) continue;
        pending.set(recording.id, recording);
      }
      const { peakErrorId } = get();
      if (peakErrorId != null && pending.has(peakErrorId))
        set({ peakErrorId: null });
      processNext();
    },
  };
};
