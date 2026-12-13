import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { PlaybackPosition } from "./playbackPosition";
import { loadSetting } from "./settings";

// Until the engine matches the media element, it drives the playbar only when
// `localStorage.useNativePlayback` is true, for checking it by ear.
export const isNativePlayback = loadSetting("useNativePlayback", false);

export interface PositionReading {
  seconds: number;
  /** Epoch milliseconds at which `seconds` is heard; null holds the position. */
  heardAt: number | null;
  playing: boolean;
  /** The span playback keeps to: it wraps there while looping, and stops otherwise. */
  span: [number, number] | null;
  looping: boolean;
}

export interface PlaybackRange {
  start: number;
  end: number;
  fadeSeconds: number;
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

let latest: PositionReading = {
  seconds: 0,
  heardAt: null,
  playing: false,
  span: null,
  looping: false,
};
let subscribed = false;

function subscribe() {
  if (subscribed) return;
  subscribed = true;
  const channel = new Channel<PositionReading>();
  channel.onmessage = (reading) => {
    latest = reading;
  };
  void invoke("playback_subscribe", { channel });
}

// The engine and the page both use the system clock, so `heardAt` compares
// directly with `Date.now()`.
export const enginePosition: PlaybackPosition = {
  currentTime: () => positionAt(latest, Date.now()),
};

// Separate invokes can reach the engine out of order, so each command waits
// for the one before.
let queue: Promise<unknown> = Promise.resolve();
function send<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const result = queue.then(() => invoke<T>(command, args));
  queue = result.catch(() => undefined);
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

// The time of the last key press or click, which is what a selection follows,
// so that the engine can report how long playback takes to start.
let lastInputAt = 0;
if (isNativePlayback) {
  for (const type of ["keydown", "pointerdown"]) {
    document.addEventListener(type, () => (lastInputAt = Date.now()), true);
  }
}

export const engine = {
  /** Resolves false when the file no longer has `version`. */
  load(filePath: string, version: string, autoplay: boolean) {
    subscribe();
    const now = Date.now();
    const requestedAt = now - lastInputAt < 1000 ? lastInputAt : now;
    return send<boolean>("playback_load", {
      filePath,
      version,
      autoplay,
      requestedAt,
    });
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
