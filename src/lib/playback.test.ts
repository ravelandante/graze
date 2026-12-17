import { invoke, type Channel } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { afterEach, expect, it, vi } from "vitest";
import {
  engine,
  getPlaybackState,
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
    ? (subscription.channel as Channel<PositionReading>)
    : undefined;
const reportState = vi
  .mocked(listen)
  .mock.calls.find(([event]) => event === "playback:state")?.[1];

afterEach(() => vi.restoreAllMocks());

it("tracks native transport state and keeps the playhead inside its looping range", async () => {
  const filePath = "/library/rain.wav";
  native.mockResolvedValueOnce(true);
  await engine.load(filePath, "v1", false);
  await player.play();
  reportState?.({
    event: "playback:state",
    id: 1,
    payload: { state: "playing" },
  });

  vi.spyOn(Date, "now").mockReturnValue(1100);
  positions?.onmessage({
    seconds: 4.95,
    heardAt: 1000,
    playing: true,
    span: [2, 5],
    looping: true,
    duration: 20,
  });
  expect(getPlaybackState()).toMatchObject({
    isPlaying: true,
    duration: 20,
    loaded: { filePath, version: "v1" },
  });
  expect(playbackPosition.currentTime()).toBeCloseTo(2.05);

  await player.seek(3);
  await engine.pause();
  reportState?.({
    event: "playback:state",
    id: 1,
    payload: { state: "paused" },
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
