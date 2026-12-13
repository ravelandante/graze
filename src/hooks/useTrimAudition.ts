import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  engine,
  getPlaybackState,
  onTransport,
  playbackPosition,
} from "@lib/playback";
import { shortcutsBlocked } from "@lib/shortcuts";
import type { Recording } from "@types";
import type { TrimRegion } from "./useTrim";

type Mode = "preview" | "cut";

export interface TrimAudition {
  mode: Mode;
  currentTime(): number;
}

/** `Shift+I` and `Shift+O` play a short span around the in or out point. */
function useCutShortcuts(
  region: TrimRegion | null,
  recordingKey: string | null,
  duration: () => number,
  start: (mode: Mode, span: TrimRegion) => void,
) {
  useEffect(() => {
    if (!region || !recordingKey) return;
    const { start: inPoint, end: outPoint } = region;
    function handleKey(event: KeyboardEvent) {
      if (event.repeat || shortcutsBlocked(event) || !event.shiftKey) return;
      const key = event.key.toLowerCase();
      const length = duration();
      if ((key !== "i" && key !== "o") || !Number.isFinite(length)) return;

      const edge = key === "i" ? inPoint : outPoint;
      event.preventDefault();
      start("cut", {
        start: Math.max(0, edge - (key === "i" ? 0.25 : 0.75)),
        end: Math.min(length, edge + (key === "i" ? 0.75 : 0.25)),
      });
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [duration, recordingKey, region, start]);
}

// Short fades keep the cut points from clicking.
const PREVIEW_FADE_SECONDS = 0.01;

/**
 * Auditions a trim through the playback engine, which plays the range from
 * the recording itself. Stopping returns the player to where it was.
 */
export function useTrimAudition(
  recording: Recording | undefined,
  recordingKey: string | null,
  region: TrimRegion | null,
  isLooping: boolean,
) {
  const active = useRef<{
    mode: Mode;
    span: TrimRegion;
    resumeAt: number;
  } | null>(null);
  const loopPreference = useRef(isLooping);
  const [audition, setAudition] = useState<TrimAudition | null>(null);
  const [error, setError] = useState<string | null>(null);
  const filePath = recordingKey ? recording?.filePath : undefined;
  const durationSeconds = recording?.durationSeconds;

  const stop = useCallback((restore = true) => {
    const session = active.current;
    if (!session) return false;
    active.current = null;
    setAudition(null);
    void engine.setRange(null);
    void engine.setLoop(loopPreference.current);
    if (restore) {
      void engine.pause();
      void engine.seek(session.resumeAt);
    }
    return true;
  }, []);

  const start = useCallback(
    (mode: Mode, span: TrimRegion) => {
      if (!filePath || span.end <= span.start) return;
      const resumeAt =
        active.current?.resumeAt ?? playbackPosition.currentTime();
      active.current = { mode, span, resumeAt };
      setError(null);
      setAudition({ mode, currentTime: playbackPosition.currentTime });
      void engine.pause();
      void engine.setRange({ ...span, fadeSeconds: PREVIEW_FADE_SECONDS });
      void engine.setLoop(mode === "preview" && loopPreference.current);
      void engine.seek(span.start);
      void engine.play().catch((error: unknown) => {
        stop();
        setError(`Could not play the trim audition. ${String(error)}`);
      });
    },
    [filePath, stop],
  );

  const toggle = useCallback(() => {
    if (active.current?.mode === "preview") stop();
    else if (region) start("preview", region);
  }, [region, start, stop]);

  useLayoutEffect(() => {
    setError(null);
    // The next recording loads in its own place, so the old position is not restored.
    return () => void stop(false);
  }, [recordingKey, stop]);

  useEffect(() => {
    const unlisten = engine.onState((event) => {
      if (event.state === "ended") stop();
    });
    return () => void unlisten.then((stopListening) => stopListening());
  }, [stop]);

  useEffect(() => onTransport(() => void stop()), [stop]);

  useLayoutEffect(() => {
    loopPreference.current = isLooping;
    if (active.current?.mode === "preview") void engine.setLoop(isLooping);
  }, [isLooping]);

  useLayoutEffect(() => {
    const session = active.current;
    if (!session || session.mode !== "preview") return;
    if (region?.start === session.span.start && region.end === session.span.end)
      return;
    const time = playbackPosition.currentTime();
    if (!region || time < region.start || time >= region.end) {
      stop();
      return;
    }
    session.span = region;
    void engine.setRange({ ...region, fadeSeconds: PREVIEW_FADE_SECONDS });
  }, [region, stop]);

  const duration = useCallback(
    () => durationSeconds ?? getPlaybackState().duration ?? NaN,
    [durationSeconds],
  );
  useCutShortcuts(region, recordingKey, duration, start);

  return { audition, error, stop, toggle };
}
