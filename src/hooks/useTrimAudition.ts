import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { convertFileSrc, invoke, Resource } from "@tauri-apps/api/core";
import { shortcutsBlocked } from "@lib/shortcuts";
import type { TrimRegion } from "./useTrim";

type Mode = "preview" | "loop" | "cut";

export interface TrimAudition {
  mode: Mode;
  span: TrimRegion;
  player: HTMLAudioElement;
}

export function useTrimAudition(
  audio: HTMLAudioElement,
  filePath: string | null,
  recordingKey: string | null,
  region: TrimRegion | null,
) {
  const active = useRef<{ audition: TrimAudition; file?: Resource } | null>(
    null,
  );
  const [audition, setAudition] = useState<TrimAudition | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    const current = active.current;
    if (!current) return false;
    active.current = null;
    const { player } = current.audition;
    player.pause();
    player.removeAttribute("src");
    player.load();
    void current.file?.close().catch(console.error);
    setAudition(null);
    return true;
  }, []);

  const start = useCallback(
    async (mode: Mode, span: TrimRegion) => {
      if (!filePath || span.end <= span.start) return;
      stop();
      audio.pause();
      setError(null);
      const player = new Audio();
      const current = {
        audition: { mode, span, player },
        file: undefined as Resource | undefined,
      };
      active.current = current;
      setAudition(current.audition);

      function fail(message: string) {
        if (active.current !== current) return;
        stop();
        setError(message);
      }

      function reportFailure(error: unknown) {
        fail(`Could not play the trim audition. ${String(error)}`);
      }

      player.addEventListener("ended", () => {
        if (active.current !== current) return;
        if (mode !== "loop") {
          stop();
          return;
        }
        // Reload the clip because WebKit's native loop can stall on asset URLs.
        player.load();
        void player.play().catch(reportFailure);
      });
      player.addEventListener("error", () => {
        fail("Could not play the trim audition.");
      });
      try {
        const { path, rid } = await invoke<{ path: string; rid: number }>(
          "prepare_trim_preview",
          { filePath, start: span.start, end: span.end },
        );
        const file = new Resource(rid);
        if (active.current !== current) {
          await file.close();
          return;
        }
        current.file = file;
        player.src = convertFileSrc(path);
        await player.play();
      } catch (error) {
        reportFailure(error);
      }
    },
    [audio, filePath, stop],
  );

  const toggle = useCallback(
    (mode: "preview" | "loop") => {
      if (active.current?.audition.mode === mode) {
        stop();
      } else if (region) {
        void start(mode, region);
      }
    },
    [region, start, stop],
  );

  useLayoutEffect(() => {
    setError(null);
    return () => {
      stop();
    };
  }, [recordingKey, region, stop]);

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

  useEffect(() => {
    if (!region || !recordingKey) return;
    const { start: inPoint, end: outPoint } = region;
    function handleKey(event: KeyboardEvent) {
      if (event.repeat || shortcutsBlocked(event)) return;
      const key = event.key.toLowerCase();
      if (!event.shiftKey && key === "l") {
        event.preventDefault();
        toggle("loop");
      } else if (
        event.shiftKey &&
        (key === "i" || key === "o") &&
        Number.isFinite(audio.duration)
      ) {
        const edge = key === "i" ? inPoint : outPoint;
        event.preventDefault();
        void start("cut", {
          start: Math.max(0, edge - (key === "i" ? 0.25 : 0.75)),
          end: Math.min(audio.duration, edge + (key === "i" ? 0.75 : 0.25)),
        });
      }
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [audio, recordingKey, region, start, toggle]);

  return { audition, error, stop, toggle };
}
