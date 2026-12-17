import { useSyncExternalStore } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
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
export function useTimelineDuration(
  filePath: string | undefined,
  catalogued: number | null | undefined,
): number {
  const { loaded, duration } = usePlaybackState();
  if (catalogued) return catalogued;
  return (loaded && loaded.filePath === filePath && duration) || 0;
}

let latest: PositionReading = {
  seconds: 0,
  heardAt: null,
  playing: false,
  span: null,
  looping: false,
  duration: null,
};

const positions = new Channel<PositionReading>();
positions.onmessage = (reading) => {
  latest = reading;
  if (reading.duration !== state.duration)
    update({ duration: reading.duration });
};
void invoke("playback_set_output", {
  id: loadSetting("outputDevice", null)?.id ?? null,
});
void invoke("playback_subscribe", { channel: positions });

void listen<EngineState>("playback:state", ({ payload }) => {
  update({
    isPlaying: payload.state === "playing",
    ...(payload.state === "error" && { error: payload.message }),
  });
  if (payload.state === "error") console.warn("Playback:", payload.message);
});

// The engine and the page both use the system clock, so `heardAt` compares
// directly with `Date.now()`.
export const playbackPosition: PlaybackPosition = {
  currentTime: () => positionAt(latest, Date.now()),
};

// Separate invokes can reach the engine out of order, so each command waits
// for the one before.
// With nothing in flight a command goes out at once, since a promise callback
// would run only after the render React has just scheduled for a selection.
let queue: Promise<unknown> = Promise.resolve();
let inFlight = 0;
function send<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const result =
    inFlight === 0
      ? invoke<T>(command, args)
      : queue.then(() => invoke<T>(command, args));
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

let loads = 0;

export const engine = {
  /** Resolves false when the file no longer has `version`. */
  async load(filePath: string, version: string, autoplay: boolean) {
    const request = ++loads;
    update({ loaded: null, duration: null, error: null });
    try {
      const loaded = await send<boolean>("playback_load", {
        filePath,
        version,
        autoplay,
      });
      // A later selection may have replaced this one while it loaded.
      if (loaded && request === loads)
        update({ loaded: { filePath, version } });
      return loaded;
    } catch (error) {
      if (request === loads) update({ error: String(error) });
      throw error;
    }
  },
  /** Decodes the starts of the recordings likely to play next. */
  preload: (recordings: { filePath: string; version: string }[]) =>
    send<void>("playback_preload", { recordings }),
  play: () => send<void>("playback_play"),
  pause: () => send<void>("playback_pause"),
  seek: (seconds: number) => send<void>("playback_seek", { seconds }),
  /** Null plays the true level without limiting. */
  setGain: (db: number | null) => send<void>("playback_set_gain", { db }),
  /** Null plays the whole recording. Loading a recording clears the range. */
  setRange: (range: PlaybackRange | null) =>
    send<void>("playback_set_range", { range }),
  setLoop: (looping: boolean) => send<void>("playback_set_loop", { looping }),
  /** Null follows the system default. */
  setOutput: (id: string | null) => send<void>("playback_set_output", { id }),
  outputDevices: () => invoke<OutputDevices>("playback_output_devices"),
  /** The chosen device was unplugged, and playback moved to the system default. */
  onOutputLost: (handler: () => void) =>
    listen("playback:output-lost", () => handler()),
  onState: (handler: (state: EngineState) => void) =>
    listen<EngineState>("playback:state", (event) => handler(event.payload)),
};

/** The player's own transport, as opposed to an audition's. */
export const player = {
  play() {
    transport();
    return engine.play();
  },
  seek(seconds: number) {
    transport();
    return engine.seek(seconds);
  },
};
