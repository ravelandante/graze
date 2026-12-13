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
  return reading.seconds + elapsed / 1000;
}

let latest: PositionReading = { seconds: 0, heardAt: null, playing: false };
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

export const engine = {
  load(filePath: string, version: string) {
    subscribe();
    return invoke<boolean>("playback_load", { filePath, version });
  },
  play: () => invoke<void>("playback_play"),
  pause: () => invoke<void>("playback_pause"),
  seek: (seconds: number) => invoke<void>("playback_seek", { seconds }),
  /** Null plays the true level without limiting. */
  setGain: (db: number | null) => invoke<void>("playback_set_gain", { db }),
  onState: (handler: (state: EngineState) => void) =>
    listen<EngineState>("playback:state", (event) => handler(event.payload)),
};
