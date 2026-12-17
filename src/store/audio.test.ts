import { invoke } from "@tauri-apps/api/core";
import { dirname, join } from "@tauri-apps/api/path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@lib/db";
import { recording } from "../test/recording";
import { useStore } from ".";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@tauri-apps/plugin-shell", () => ({
  Command: { create: () => ({ execute }) },
}));
vi.mock("@tauri-apps/api/core");
vi.mock("@tauri-apps/api/path");
vi.mock("@lib/db");

const native = vi.mocked(invoke);
const state = useStore.getState;

function probedAudio(frames: number) {
  return {
    code: 0,
    stdout: JSON.stringify({
      streams: [
        {
          codec_name: "pcm_s24le",
          sample_rate: "48000",
          channels: 2,
          bits_per_sample: 24,
          time_base: "1/48000",
          duration_ts: frames,
        },
      ],
    }),
  };
}

function stageTrim() {
  vi.mocked(dirname).mockResolvedValue("/library");
  vi.mocked(join).mockImplementation(async (...parts) => parts.join("/"));
  execute
    .mockResolvedValueOnce(probedAudio(20 * 48000))
    .mockResolvedValueOnce({ code: 0 })
    .mockResolvedValueOnce(probedAudio(8 * 48000));
}

beforeEach(() => {
  vi.resetAllMocks();
  useStore.setState(useStore.getInitialState(), true);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("replaces a stale waveform with peaks for the current file version", async () => {
  vi.useFakeTimers();
  const current = recording(1, { fileVersion: "v2" });
  const newPeaks = [
    [0.1, 0.8],
    [0.2, 0.5],
  ];
  native.mockImplementation(async (command) => {
    if (command === "file_versions") return ["v2"];
    if (command === "compute_peaks")
      return { loudnessLufs: -21, samplePeak: 0.8 };
    throw new Error(`Unexpected command: ${command}`);
  });
  vi.mocked(db.fetchPeaks).mockResolvedValue(newPeaks);
  useStore.setState({
    recordings: [current],
    peakVersions: new Map([[current.id, "v1"]]),
    peaksCache: new Map([[current.id, [[0.1], [0.2]]]]),
  });
  state().setSelectedRecordingId(current.id);

  await state().loadPeaks(current.id);
  await vi.advanceTimersByTimeAsync(0);

  expect(state().peaksCache.get(current.id)).toEqual(newPeaks);
  expect(db.fetchPeaks).toHaveBeenCalledWith(current.id, "v2");
  expect(state().peakVersions.get(current.id)).toBe("v2");
  expect(state().recordings[0]).toBe(current);

  await vi.runAllTimersAsync();

  expect(state().recordings).toMatchObject([
    { loudnessLufs: -21, samplePeak: 0.8 },
  ]);
});

it("batches completed summaries and skips recordings changed or removed before the flush", async () => {
  vi.useFakeTimers();
  const rows = Array.from({ length: 7 }, (_, index) => recording(index + 1));
  const [first, second, moved, replaced, offline, changed, deleted] = rows;
  const summary = { loudnessLufs: -24, samplePeak: 0.7 };
  const compute = vi.fn().mockResolvedValue(summary);
  let changedVersion = "v1";
  native.mockImplementation(async (command, args) => {
    if (command === "file_versions")
      return (args as { paths: string[] }).paths.map((path) =>
        path === changed.filePath ? changedVersion : "v1",
      );
    if (command === "compute_peaks") return compute(args);
    throw new Error(`Unexpected command: ${command}`);
  });
  useStore.setState({ recordings: rows });

  await state().startPeakComputation(rows);
  await vi.advanceTimersByTimeAsync(0);
  await state().startPeakComputation(rows);
  expect(compute).toHaveBeenCalledTimes(rows.length);
  expect(state().recordings).toBe(rows);

  const peaks = [[0.2, 0.7]];
  vi.mocked(db.fetchPeaks).mockResolvedValue(peaks);
  state().setSelectedRecordingId(second.id);
  await state().loadPeaks(second.id);
  expect(state().peaksCache.get(second.id)).toEqual(peaks);
  expect(state().peakVersions.get(second.id)).toBe("v1");
  expect(state().recordings).toBe(rows);

  changedVersion = "v2";
  await state().checkPeakSources([changed]);
  const latest = [
    { ...first, title: "edited while the results were queued" },
    second,
    { ...moved, filePath: "/library/moved.wav" },
    { ...replaced, fileVersion: "v2" },
    { ...offline, presence: "offline" as const },
    changed,
  ];
  useStore.setState({ recordings: latest });
  const updates = vi.fn();
  const unsubscribe = useStore.subscribe((current, previous) => {
    if (current.recordings !== previous.recordings) updates();
  });
  await vi.runAllTimersAsync();
  unsubscribe();

  expect(updates).toHaveBeenCalledTimes(1);
  expect(state().recordings).toEqual([
    { ...latest[0], ...summary },
    { ...second, ...summary },
    ...latest.slice(2),
  ]);
  expect(state().peakVersions).toEqual(
    new Map([
      [first.id, "v1"],
      [second.id, "v1"],
    ]),
  );
  expect(state().recordings.some(({ id }) => id === deleted.id)).toBe(false);
});

it("commits a sample-bounded trim and refreshes the selected recording", async () => {
  vi.useFakeTimers();
  const original = recording(1);
  const trimmed = { ...original, durationSeconds: 8, fileVersion: "v2" };
  const startPeakComputation = vi.fn().mockResolvedValue(undefined);
  useStore.setState({ recordings: [original], startPeakComputation });
  state().setSelectedRecordingId(original.id);
  stageTrim();
  native.mockResolvedValueOnce(trimmed);
  vi.mocked(db.fetchRecordingsByPaths).mockResolvedValue([trimmed]);
  vi.mocked(db.fetchLocationPins).mockResolvedValue(new Map());

  await expect(state().trimRecording(original, 2, 10)).resolves.toBe(true);

  expect(native).toHaveBeenCalledWith(
    "commit_trim",
    expect.objectContaining({
      filePath: original.filePath,
      version: "v1",
      startFrame: 96000,
      frames: 384000,
    }),
  );
  expect(state()).toMatchObject({
    recordings: [trimmed],
    selectedRecordingId: original.id,
    trimmingRecordingId: null,
  });
  expect(startPeakComputation).toHaveBeenCalledWith([trimmed]);
});

it("discards the staged export and preserves the recording if the trim commit fails", async () => {
  vi.useFakeTimers();
  const original = recording(1);
  useStore.setState({ recordings: [original] });
  stageTrim();
  native
    .mockRejectedValueOnce(new Error("The source file changed"))
    .mockResolvedValueOnce(undefined);

  await expect(state().trimRecording(original, 2, 10)).resolves.toBe(false);

  const commitArgs = native.mock.calls[0]?.[1];
  const token =
    commitArgs && "token" in commitArgs ? commitArgs.token : undefined;
  expect(token).toEqual(expect.stringMatching(/^[a-f0-9]{32}$/));
  expect(native).toHaveBeenLastCalledWith("discard_audio_export", {
    filePath: original.filePath,
    token,
  });
  expect(db.upsertRecordings).not.toHaveBeenCalled();
  expect(state()).toMatchObject({
    recordings: [original],
    trimmingRecordingId: null,
    status: expect.stringContaining("The source file changed"),
  });
});
