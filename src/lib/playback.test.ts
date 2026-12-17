import { invoke, type Channel } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { afterEach, expect, it, vi } from "vitest";
import { recording } from "../test/recording";
import {
  engine,
  getPlaybackState,
  isRecordingLoaded,
  playbackPosition,
  player,
  type PositionReading,
} from "./playback";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  Channel: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => undefined),
}));

const native = vi.mocked(invoke);
const subscription = native.mock.calls.find(
  ([command]) => command === "playback_subscribe",
)?.[1];
const positions =
  subscription && "channel" in subscription
    ? (subscription.channel as Channel<PositionReading & { request: number }>)
    : undefined;
const reportState = vi
  .mocked(listen)
  .mock.calls.find(([event]) => event === "playback:state")?.[1];

function lastLoadRequest() {
  const loads = native.mock.calls.filter(
    ([command]) => command === "playback_load",
  );
  const args = loads[loads.length - 1]?.[1];
  if (!args || !("request" in args)) throw new Error("Missing load request");
  return Number(args.request);
}

function reading(request: number) {
  return {
    request,
    seconds: 4.95,
    heardAt: 1000,
    playing: true,
    span: [2, 5] as [number, number],
    looping: true,
    duration: 20,
  };
}

afterEach(() => vi.restoreAllMocks());

it("tracks native transport state and keeps the playhead inside its looping range", async () => {
  const filePath = "/library/rain.wav";
  const take = recording(1, { filePath, fileVersion: "v1" });
  native.mockResolvedValueOnce(true);
  await engine.load(filePath, "v1", false);
  const request = lastLoadRequest();
  await player.play(take);
  reportState?.({
    event: "playback:state",
    id: 1,
    payload: { state: "playing", request },
  });

  vi.spyOn(Date, "now").mockReturnValue(1100);
  positions?.onmessage(reading(request));
  expect(getPlaybackState()).toMatchObject({
    isPlaying: true,
    duration: 20,
    loaded: { filePath, version: "v1" },
  });
  expect(playbackPosition.currentTime()).toBeCloseTo(2.05);

  await player.seek(take, 3);
  await engine.pause();
  reportState?.({
    event: "playback:state",
    id: 1,
    payload: { state: "paused", request },
  });
  expect(native).toHaveBeenCalledWith("playback_seek", { seconds: 3 });
  expect(getPlaybackState().isPlaying).toBe(false);
});

it("keeps a previous load from becoming the current recording after selection changes", async () => {
  let finishPrevious!: (loaded: boolean) => void;
  const previousLoad = new Promise<boolean>((resolve) => {
    finishPrevious = resolve;
  });
  let finishCurrent!: (loaded: boolean) => void;
  const currentLoad = new Promise<boolean>((resolve) => {
    finishCurrent = resolve;
  });
  native.mockReturnValueOnce(previousLoad).mockReturnValueOnce(currentLoad);

  const previous = engine.load("/library/rain.wav", "v1", false);
  const current = engine.load("/library/wind.wav", "v2", true);
  finishPrevious(true);
  await previous;

  expect(getPlaybackState().loaded).toBeNull();
  finishCurrent(true);
  await current;
  expect(getPlaybackState().loaded).toEqual({
    filePath: "/library/wind.wav",
    version: "v2",
  });
});

it("unloads during a pending selection load and ignores its later autoplay and readings", async () => {
  native.mockClear();
  let finishLoad!: (loaded: boolean) => void;
  native.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      finishLoad = resolve;
    }),
  );
  const take = recording(1);
  const loading = engine.load(take.filePath, "v1", true);
  const request = lastLoadRequest();
  positions?.onmessage(reading(request));
  const unloading = engine.unload();
  finishLoad(true);
  await loading;
  await unloading;

  reportState?.({
    event: "playback:state",
    id: 1,
    payload: { state: "playing", request },
  });
  positions?.onmessage(reading(request));
  await player.play(take);
  await player.seek(take, 3);
  expect(playbackPosition.currentTime()).toBe(0);
  expect(getPlaybackState()).toEqual({
    isPlaying: false,
    loaded: null,
    duration: null,
    error: null,
  });
  expect(native.mock.calls.map(([command]) => command)).toEqual([
    "playback_load",
    "playback_unload",
  ]);
});

it("keeps transport disabled on a failed load until the selected version loads on retry", async () => {
  native.mockClear();
  const take = recording(1, { fileVersion: "v2" });
  native.mockResolvedValueOnce(false);
  await engine.load(take.filePath, "v2", true);
  expect(getPlaybackState().error).toContain("file changed");
  await player.play(take);
  expect(native).not.toHaveBeenCalledWith("playback_play", undefined);

  native.mockResolvedValueOnce(true);
  await engine.load(take.filePath, "v2", true);
  expect(getPlaybackState().error).toBeNull();
  expect(isRecordingLoaded(take)).toBe(true);
  expect(isRecordingLoaded({ ...take, presence: "offline" })).toBe(false);
  await player.seek({ ...take, fileVersion: "v1" }, 3);
  await player.seek({ ...take, filePath: "/library/wind.wav" }, 4);
  await player.seek(take, 5);
  expect(
    native.mock.calls.filter(([command]) => command === "playback_seek"),
  ).toEqual([["playback_seek", { seconds: 5 }]]);
});
