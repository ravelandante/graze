import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  engine,
  enginePosition,
  isNativePlayback,
  onTransport,
} from "@lib/nativePlayback";
import { shortcutsBlocked } from "@lib/shortcuts";
import { prepareAuditionClip, type AuditionClip } from "@lib/trimAudition";
import type { Recording } from "@types";
import type { TrimRegion } from "./useTrim";

type Mode = "preview" | "cut";

export interface TrimAudition {
  mode: Mode;
  currentTime(): number;
}

interface Session {
  mode: Mode;
  span: TrimRegion;
  filePath: string;
  channels: number;
  gainDb: number | null;
  context: AudioContext | null;
  time: number;
  clip?: AuditionClip;
  loading?: AbortController;
}

// Matches the fades the trim preview file is rendered with.
const PREVIEW_FADE_SECONDS = 0.01;

// The engine applies the level-match gain itself, so its version ignores `gainDb`.
export const useTrimAudition: typeof useMediaTrimAudition = isNativePlayback
  ? useEngineTrimAudition
  : useMediaTrimAudition;

function useMediaTrimAudition(
  audio: HTMLAudioElement,
  recording: Recording | undefined,
  recordingKey: string | null,
  region: TrimRegion | null,
  isLooping: boolean,
  gainDb: number | null,
) {
  const active = useRef<Session | null>(null);
  const loopPreference = useRef(isLooping);
  const [audition, setAudition] = useState<TrimAudition | null>(null);
  const [error, setError] = useState<string | null>(null);
  const filePath = recordingKey ? recording?.filePath : undefined;
  const channels = recording?.channels ?? 2;

  const stop = useCallback(() => {
    const session = active.current;
    if (!session) return false;
    active.current = null;
    session.loading?.abort();
    session.clip?.dispose();
    void session.context?.close().catch(console.error);
    setAudition(null);
    return true;
  }, []);

  const load = useCallback(
    async (session: Session, span: TrimRegion) => {
      session.loading?.abort();
      const request = new AbortController();
      session.loading = request;
      let clip: AuditionClip | undefined;

      function failed(error: unknown) {
        if (active.current !== session || request.signal.aborted) return;
        stop();
        setError(`Could not play the trim audition. ${String(error)}`);
      }

      try {
        clip = await prepareAuditionClip(
          session.filePath,
          span,
          session.context,
          session.channels,
          session.gainDb,
          request.signal,
          {
            ended() {
              if (active.current !== session || session.clip !== clip) return;
              if (!session.loading) stop();
            },
            failed(error) {
              if (session.clip === clip) failed(error);
            },
          },
        );
        if (active.current !== session || request.signal.aborted) {
          clip.dispose();
          return;
        }

        let time = session.clip?.currentTime() ?? session.time;
        const loop = session.mode === "preview" && loopPreference.current;
        if (time >= span.end && loop) time = span.start;
        if (time < span.start || time >= span.end) {
          clip.dispose();
          stop();
          return;
        }

        session.clip?.dispose();
        session.time = time;
        session.clip = clip;
        session.loading = undefined;
        await clip.play(time, loop);
      } catch (error) {
        failed(error);
      }
    },
    [stop],
  );

  const start = useCallback(
    (mode: Mode, span: TrimRegion) => {
      if (!filePath || span.end <= span.start) return;
      stop();
      audio.pause();
      setError(null);
      let context: AudioContext | null = null;
      try {
        context = new AudioContext();
        void context.resume().catch(() => undefined);
      } catch {
        // The clip can still play through the media element.
      }
      const session: Session = {
        mode,
        span,
        filePath,
        channels,
        gainDb,
        context,
        time: span.start,
      };
      active.current = session;
      setAudition({
        mode,
        currentTime: () => session.clip?.currentTime() ?? session.time,
      });
      void load(session, span);
    },
    [audio, channels, filePath, gainDb, load, stop],
  );

  const toggle = useCallback(() => {
    if (active.current?.mode === "preview") stop();
    else if (region) start("preview", region);
  }, [region, start, stop]);

  useLayoutEffect(() => {
    setError(null);
    return () => {
      stop();
    };
  }, [recordingKey, stop]);

  useLayoutEffect(() => {
    loopPreference.current = isLooping;
    const session = active.current;
    if (session?.mode === "preview" && !session.loading) {
      session.clip?.setLoop(isLooping);
    }
  }, [isLooping]);

  useLayoutEffect(() => {
    const session = active.current;
    if (!session || session.mode !== "preview") return;
    if (region?.start === session.span.start && region.end === session.span.end)
      return;
    const time = session.clip?.currentTime() ?? session.time;
    if (!region || time < region.start || time >= region.end) {
      stop();
      return;
    }

    session.clip?.limit(region.end);
    session.span = region;
    void load(session, region);
  }, [load, region, stop]);

  useEffect(() => {
    function onTransport() {
      stop();
    }
    audio.addEventListener("play", onTransport);
    audio.addEventListener("seeking", onTransport);
    return () => {
      audio.removeEventListener("play", onTransport);
      audio.removeEventListener("seeking", onTransport);
    };
  }, [audio, stop]);

  const duration = useCallback(() => audio.duration, [audio]);
  useCutShortcuts(region, recordingKey, duration, start);

  return { audition, error, stop, toggle };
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

/**
 * Auditions through the playback engine, which plays the range from the
 * recording itself. Stopping returns the player to where it was.
 */
function useEngineTrimAudition(
  audio: HTMLAudioElement,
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
      const resumeAt = active.current?.resumeAt ?? enginePosition.currentTime();
      active.current = { mode, span, resumeAt };
      setError(null);
      setAudition({ mode, currentTime: enginePosition.currentTime });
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
    const time = enginePosition.currentTime();
    if (!region || time < region.start || time >= region.end) {
      stop();
      return;
    }
    session.span = region;
    void engine.setRange({ ...region, fadeSeconds: PREVIEW_FADE_SECONDS });
  }, [region, stop]);

  const duration = useCallback(
    () => durationSeconds ?? audio.duration,
    [audio, durationSeconds],
  );
  useCutShortcuts(region, recordingKey, duration, start);

  return { audition, error, stop, toggle };
}
