import { invoke } from "@tauri-apps/api/core";
import type { StateCreator } from "zustand";
import { fetchPeaks, PEAK_FORMAT_PREFIX, type PeakSummary } from "@lib/db";
import { hasSameAudio } from "@lib/metadataRewrites";
import type { Recording } from "@types";
import type { AppState, AudioSlice } from "./types";

// Parsed peaks are tens of KB per recording, so only a bounded window of
// recently used recordings is kept in memory; the rest stay in the DB.
const MAX_CACHED_PEAKS = 30;
const PEAK_CONCURRENCY = 2;
const PEAK_SUMMARY_BATCH_MS = 32;

type PeakJob = { recording: Recording; version: string };
type CompletedPeakJob = PeakJob & { summary: PeakSummary };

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

function withoutPeaks(cache: Map<number, number[][]>, id: number) {
  if (!cache.has(id)) return cache;
  const next = new Map(cache);
  next.delete(id);
  return next;
}

export const createAudioSlice: StateCreator<AppState, [], [], AudioSlice> = (
  set,
  get,
) => {
  const pending = new Map<number, PeakJob>();
  const active = new Map<number, PeakJob>();
  const completed = new Map<number, CompletedPeakJob>();
  let summaryTimer: ReturnType<typeof setTimeout> | undefined;
  const reading = new Set<number>();
  const preloading = new Set<number>();
  const observed = new Map<
    number,
    { version: string | null; request: number }
  >();
  let requestNumber = 0;
  let indexedRecordings: Recording[] | undefined;
  let recordingsById = new Map<number, Recording>();

  function getRecording(id: number) {
    const { recordings } = get();
    if (indexedRecordings !== recordings) {
      indexedRecordings = recordings;
      recordingsById = new Map(recordings.map((row) => [row.id, row]));
      for (const id of observed.keys()) {
        if (!recordingsById.has(id)) observed.delete(id);
      }
    }
    return recordingsById.get(id);
  }

  async function checkPeakSources(targets: Recording[]) {
    if (targets.length === 0) return [];
    const request = ++requestNumber;
    const versions = await invoke<(string | null)[]>("file_versions", {
      paths: targets.map(({ filePath }) => filePath),
    });
    const changed = new Set<number>();
    const currentVersions = targets.map(({ id, filePath }, index) => {
      if (getRecording(id)?.filePath !== filePath) return null;
      const previous = observed.get(id);
      // Observations from a newer request take precedence if replies arrive out of order.
      if (previous && previous.request > request) return previous.version;
      const version = versions[index];
      observed.set(id, { version, request });
      // A first observation is not a change: cached peaks drawn before the
      // file was checked stay until loadPeaks compares their version. Nor is
      // a metadata save, whose stored peaks already moved to the new version.
      if (
        previous &&
        version !== previous.version &&
        !(
          previous.version &&
          version &&
          hasSameAudio(previous.version, version)
        )
      )
        changed.add(id);
      return version;
    });
    if (changed.size > 0) {
      set((state) => {
        const peaksCache = new Map(state.peaksCache);
        for (const id of changed) peaksCache.delete(id);
        const peakErrorId =
          state.peakErrorId != null && changed.has(state.peakErrorId)
            ? null
            : state.peakErrorId;
        return { peaksCache, peakErrorId };
      });
    }
    return currentVersions;
  }

  function isCurrent({ recording, version }: PeakJob) {
    const current = getRecording(recording.id);
    return (
      current?.presence === "present" &&
      current.filePath === recording.filePath &&
      observed.get(recording.id)?.version === version
    );
  }

  function storedPeakVersion({ id, filePath }: Recording) {
    // Completed peaks are already readable while their summaries wait to flush.
    const result = completed.get(id);
    if (result?.recording.filePath === filePath && isCurrent(result)) {
      return result.version;
    }
    return get().peakVersions.get(id);
  }

  function canCompute(job: PeakJob) {
    return isCurrent(job) && storedPeakVersion(job.recording) !== job.version;
  }

  function flushPeakSummaries() {
    summaryTimer = undefined;
    const state = get();
    const summaries = new Map<number, PeakSummary>();
    let peakVersions: Map<number, string> | undefined;
    for (const [id, result] of completed) {
      if (
        !isCurrent(result) ||
        getRecording(id)?.fileVersion !== result.version
      )
        continue;
      summaries.set(id, result.summary);
      if (state.peakVersions.get(id) !== result.version) {
        peakVersions ??= new Map(state.peakVersions);
        peakVersions.set(id, result.version);
      }
    }
    completed.clear();
    if (summaries.size === 0) return;
    set({
      ...(peakVersions && { peakVersions }),
      recordings: state.recordings.map((row) => {
        const summary = summaries.get(row.id);
        return summary ? { ...row, ...summary } : row;
      }),
    });
  }

  function reportPeakError(recording: Recording, err: unknown) {
    console.warn(`Could not prepare waveform for ${recording.fileName}:`, err);
    if (
      get().selectedRecordingId === recording.id &&
      getRecording(recording.id)?.presence === "present"
    ) {
      set((state) => ({
        peakErrorId: recording.id,
        // Peaks drawn before the error may be stale, and would hide the retry.
        peaksCache: withoutPeaks(state.peaksCache, recording.id),
      }));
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
        for (const [id, job] of pending) {
          if (active.has(id)) continue;
          next = job;
          break;
        }
      }
      if (!next) return;
      const { id } = next.recording;
      pending.delete(id);
      if (!canCompute(next)) continue;
      active.set(id, next);
      void compute(next);
    }
  }

  // Drawn before the file check finishes. Peaks from a file that has since
  // changed stay drawn until their replacement is computed.
  async function showStoredPeaks(recording: Recording, version: string) {
    const { id, filePath } = recording;
    const peaks = await fetchPeaks(id, version);
    const seen = observed.get(id);
    if (
      !hasUsablePeaks(peaks) ||
      getRecording(id)?.filePath !== filePath ||
      get().peakVersions.get(id) !== version ||
      (seen && seen.version !== version)
    ) {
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
  }

  function enqueue(targets: Recording[]) {
    for (const recording of targets) {
      const version = observed.get(recording.id)?.version;
      if (!version) continue;
      const job = { recording, version };
      const running = active.get(recording.id);
      if (
        !canCompute(job) ||
        (running?.version === version &&
          running.recording.filePath === recording.filePath)
      )
        continue;
      pending.set(recording.id, job);
    }
    const { peakErrorId } = get();
    if (peakErrorId != null && pending.has(peakErrorId)) {
      set({ peakErrorId: null });
    }
    processNext();
  }

  async function compute(job: PeakJob) {
    const { recording, version } = job;
    const { id, filePath } = recording;
    let changed = false;
    try {
      const summary = await invoke<PeakSummary | null>("compute_peaks", {
        id,
        filePath,
        version,
        peakFormatPrefix: PEAK_FORMAT_PREFIX,
      });
      if (!canCompute(job)) return;
      if (summary === null) {
        changed = true;
        return;
      }
      // The peaks are stored by now, so only the selection reads them back.
      const selected = get().selectedRecordingId === id;
      const peaks = selected ? await fetchPeaks(id, version) : null;
      if (!isCurrent(job)) return;
      if (selected && !hasUsablePeaks(peaks)) {
        throw new Error("No waveform peaks returned");
      }
      completed.set(id, { ...job, summary });
      summaryTimer ??= setTimeout(flushPeakSummaries, PEAK_SUMMARY_BATCH_MS);
      const { peaksCache, peakVersions, selectedRecordingId } = get();
      if (selectedRecordingId === id && hasUsablePeaks(peaks)) {
        set({
          peaksCache: cacheWithEviction(peaksCache, id, peaks, id),
          peakVersions: new Map(peakVersions).set(id, version),
        });
      } else if (peaksCache.has(id)) {
        set({ peaksCache: withoutPeaks(peaksCache, id) });
      }
    } catch (err) {
      if (isCurrent(job)) reportPeakError(recording, err);
    } finally {
      active.delete(id);
      if (changed) {
        if (get().selectedRecordingId === id) {
          void get().loadPeaks(id);
        } else {
          void get().startPeakComputation([recording]);
        }
      }
      processNext();
    }
  }

  return {
    peakVersions: new Map<number, string>(),
    peaksCache: new Map<number, number[][]>(),
    peakErrorId: null,
    checkPeakSources,

    loadPeaks: async (id) => {
      const recording = getRecording(id);
      if (recording?.presence !== "present" || reading.has(id)) return;
      reading.add(id);
      let job: PeakJob | undefined;
      try {
        if (get().peakErrorId === id) set({ peakErrorId: null });
        const stored = get().peakVersions.get(id);
        const [[version]] = await Promise.all([
          checkPeakSources([recording]),
          stored && !get().peaksCache.has(id)
            ? showStoredPeaks(recording, stored)
            : undefined,
        ]);
        if (!version) throw new Error("Could not read the file version");
        job = { recording, version };
        if (!isCurrent(job)) return;
        const { peaksCache, peakVersions, selectedRecordingId } = get();
        const cached = peaksCache.get(id);
        if (cached && peakVersions.get(id) === version) {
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
        if (storedPeakVersion(recording) === version) {
          const peaks = await fetchPeaks(id, version);
          if (!isCurrent(job)) return;
          if (hasUsablePeaks(peaks)) {
            set((state) => ({
              ...(state.peakVersions.get(id) !== version && {
                peakVersions: new Map(state.peakVersions).set(id, version),
              }),
              peaksCache: cacheWithEviction(
                state.peaksCache,
                id,
                peaks,
                state.selectedRecordingId,
              ),
            }));
            return;
          }
          completed.delete(id);
          const nextVersions = new Map(get().peakVersions);
          nextVersions.delete(id);
          set({ peakVersions: nextVersions });
        }
        enqueue([recording]);
      } catch (err) {
        if (!job || isCurrent(job)) reportPeakError(recording, err);
      } finally {
        reading.delete(id);
      }
    },

    // Only stored peaks are read; the file is checked once a recording is
    // selected, as with any stored peaks.
    preloadPeaks: async (ids) => {
      await Promise.all(
        ids.map(async (id) => {
          const recording = getRecording(id);
          const version = get().peakVersions.get(id);
          if (
            recording?.presence !== "present" ||
            !version ||
            get().peaksCache.has(id) ||
            reading.has(id) ||
            preloading.has(id)
          ) {
            return;
          }
          preloading.add(id);
          try {
            await showStoredPeaks(recording, version);
          } catch (err) {
            console.warn(
              `Could not preload waveform for ${recording.fileName}:`,
              err,
            );
          } finally {
            preloading.delete(id);
          }
        }),
      );
    },

    startPeakComputation: async (targets?: Recording[]) => {
      try {
        if (targets) await checkPeakSources(targets);
        enqueue(targets ?? get().recordings);
      } catch (err) {
        console.warn("Could not check files for waveform generation:", err);
      }
    },
  };
};
