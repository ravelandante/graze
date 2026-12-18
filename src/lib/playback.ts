import { useSyncExternalStore } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Recording } from "@types";
import type { PlaybackPosition } from "./playbackPosition";
import { loadSetting } from "./settings";

export interface PositionReading {
  seconds: number;
  /** Epoch milliseconds at which `seconds` is heard; null holds the position. */
  heardAt: number | null;
  playing: boolean;
  /** The span playback keeps to: it wraps there while looping, and stops otherwise. */
  span: [number, number] | null;
  looping: boolean;
  /** The loaded recording's length, once the engine knows it. */
  duration: number | null;
}

export interface PlaybackRange {
  start: number;
  end: number;
  fadeSeconds: number;
}

export interface OutputDevices {
  defaultName: string | null;
  devices: { id: string; name: string }[];
  /** Null follows the system default, as after the chosen device was unplugged. */
  chosen: string | null;
}

export type EngineState =
  | { state: "playing" | "paused" | "ended" }
  | { state: "error"; message: string };

type NativeState = EngineState & { request: number };
type NativePosition = PositionReading & { request: number };

// Readings arrive about every 16 ms. A stalled engine stops the playhead
// shortly after its last reading instead of letting it run on.
const MAX_EXTRAPOLATION_MS = 250;

export function positionAt(reading: PositionReading, now: number): number {
  if (!reading.playing || reading.heardAt == null) return reading.seconds;
  const elapsed = Math.min(
    MAX_EXTRAPOLATION_MS,
    Math.max(0, now - reading.heardAt),
  );
  const seconds = reading.seconds + elapsed / 1000;
  if (!reading.span) return seconds;
  const [start, end] = reading.span;
  if (seconds < end) return seconds;
  return reading.looping && end > start
    ? start + ((seconds - end) % (end - start))
    : end;
}

export interface PlaybackState {
  isPlaying: boolean;
  /** The recording the engine has loaded, which a selection change replaces. */
  loaded: { filePath: string; version: string } | null;
  duration: number | null;
  error: string | null;
}

let state: PlaybackState = {
  isPlaying: false,
  loaded: null,
  duration: null,
  error: null,
};
const stateListeners = new Set<() => void>();

function update(change: Partial<PlaybackState>) {
  state = { ...state, ...change };
  for (const listener of stateListeners) listener();
}

export function getPlaybackState() {
  return state;
}

export function isRecordingLoaded(
  recording: Recording | null | undefined,
  { loaded }: PlaybackState = getPlaybackState(),
) {
  return (
    recording?.presence === "present" &&
    loaded?.filePath === recording.filePath &&
    loaded.version === recording.fileVersion
  );
}

export function usePlaybackState(): PlaybackState {
  return useSyncExternalStore((listener) => {
    stateListeners.add(listener);
    return () => void stateListeners.delete(listener);
  }, getPlaybackState);
}

/**
 * A recording's length for its timeline: the catalogue's, or the engine's
 * while it has the file loaded and the catalogue lacks one.
 */
export function useTimelineDuration(recording: Recording | null): number {
  const playback = usePlaybackState();
  return (
    recording?.durationSeconds ||
    (isRecordingLoaded(recording, playback) ? playback.duration : null) ||
    0
  );
}

const startPosition: PositionReading = {
  seconds: 0,
  heardAt: null,
  playing: false,
  span: null,
  looping: false,
  duration: null,
};
let latest = startPosition;
let request = 0;

const positions = new Channel<NativePosition>();
positions.onmessage = (reading) => {
  if (reading.request !== request || state.error) return;
  latest = reading;
  if (reading.duration !== state.duration)
    update({ duration: reading.duration });
};
void invoke("playback_set_output", {
  id: loadSetting("outputDevice", null)?.id ?? null,
});
void invoke("playback_subscribe", { channel: positions });

void listen<NativeState>("playback:state", ({ payload }) => {
  if (payload.request !== request) return;
  if (payload.state === "error") {
    latest = startPosition;
    update({
      isPlaying: false,
      loaded: null,
      duration: null,
      error: payload.message,
    });
    return;
  }
  update({
    isPlaying: !state.error && payload.state === "playing",
  });
});

// The engine and the page both use the system clock, so `heardAt` compares
// directly with `Date.now()`.
export const playbackPosition: PlaybackPosition = {
  currentTime: () => (state.loaded ? positionAt(latest, Date.now()) : 0),
};

// Separate invokes can reach the engine out of order, so each command waits
// for the one before.
// With nothing in flight a command goes out at once, since a promise callback
// would run only after the render React has just scheduled for a selection.
let queue: Promise<unknown> = Promise.resolve();
let inFlight = 0;
function send<T>(
  command: string,
  args?: Record<string, unknown>,
  forRequest?: number,
): Promise<T | undefined> {
  const invokeIfCurrent = () =>
    forRequest === undefined || forRequest === request
      ? invoke<T>(command, args)
      : undefined;
  const result =
    inFlight === 0
      ? Promise.resolve(invokeIfCurrent())
      : queue.then(invokeIfCurrent);
  inFlight += 1;
  queue = result
    .catch(() => undefined)
    .then(() => {
      inFlight -= 1;
    });
  return result;
}

const transportListeners = new Set<() => void>();

/** Called before the player plays or seeks, which ends a trim audition. */
export function onTransport(listener: () => void) {
  transportListeners.add(listener);
  return () => void transportListeners.delete(listener);
}

function transport() {
  for (const listener of transportListeners) listener();
}

function reset() {
  request += 1;
  latest = startPosition;
  update({ isPlaying: false, loaded: null, duration: null, error: null });
  return request;
}

export const engine = {
  async load(filePath: string, version: string, autoplay: boolean) {
    const loading = reset();
    try {
      const loaded = await send<boolean>(
        "playback_load",
        {
          filePath,
          version,
          request: loading,
        },
        loading,
      );
      if (loading !== request || state.error) return;
      if (!loaded) {
        update({ error: "The file changed before it could be loaded." });
        return;
      }
      // A superseded load may finish decoding, but it must never start playing.
      if (autoplay) await send<void>("playback_play", undefined, loading);
      if (loading === request && !state.error)
        update({ loaded: { filePath, version } });
    } catch (error) {
      if (loading === request) {
        update({ isPlaying: false, duration: null, error: String(error) });
        await send<void>("playback_unload", { request: loading }, loading);
      }
    }
  },
  /**
   * Keeps the open file playing under a new version with the same audio.
   * The engine holds the file it opened, which a replacement does not touch.
   */
  adoptVersion(filePath: string, from: string, to: string) {
    const { loaded } = state;
    if (loaded?.filePath !== filePath || loaded.version !== from) return false;
    update({ loaded: { filePath, version: to } });
    return true;
  },
  unload() {
    const unloading = reset();
    return send<void>("playback_unload", { request: unloading }, unloading);
  },
  /** Decodes the starts of the recordings likely to play next. */
  preload: (recordings: { filePath: string; version: string }[]) =>
    send<void>("playback_preload", { recordings }),
  play: () => send<void>("playback_play", undefined, request),
  pause: () => send<void>("playback_pause", undefined, request),
  seek: (seconds: number) => send<void>("playback_seek", { seconds }, request),
  /** Null plays the true level without limiting. */
  setGain: (db: number | null) => send<void>("playback_set_gain", { db }),
  /** Null plays the whole recording. Loading a recording clears the range. */
  setRange: (range: PlaybackRange | null) =>
    send<void>("playback_set_range", { range }, request),
  setLoop: (looping: boolean) => send<void>("playback_set_loop", { looping }),
  /** Null follows the system default. */
  setOutput: (id: string | null) => send<void>("playback_set_output", { id }),
  outputDevices: () => invoke<OutputDevices>("playback_output_devices"),
  /** The chosen device was unplugged, and playback moved to the system default. */
  onOutputLost: (handler: () => void) =>
    listen("playback:output-lost", () => handler()),
  onState: (handler: (state: EngineState) => void) =>
    listen<NativeState>("playback:state", ({ payload }) => {
      if (payload.request === request) handler(payload);
    }),
};

/** The player's own transport, as opposed to an audition's. */
export const player = {
  async play(recording: Recording | undefined) {
    if (!isRecordingLoaded(recording)) return;
    transport();
    return engine.play();
  },
  async seek(recording: Recording | null | undefined, seconds: number) {
    if (!isRecordingLoaded(recording)) return;
    transport();
    return engine.seek(seconds);
  },
};
