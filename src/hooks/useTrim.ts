import { useCallback, useEffect, useState } from "react";
import { shortcutsBlocked } from "@lib/shortcuts";
import type { Recording } from "@types";

export interface TrimRegion {
  start: number;
  end: number;
}

export function useTrim(audio: HTMLAudioElement, recording: Recording | null) {
  const source =
    recording?.presence === "present"
      ? JSON.stringify([
          recording.id,
          recording.filePath,
          recording.fileVersion,
        ])
      : null;
  const [pending, setPending] = useState<{
    source: string | null;
    regions: TrimRegion[];
  }>(() => ({ source, regions: [] }));
  if (pending.source !== source) {
    setPending({ source, regions: [] });
  }

  const setRegion = useCallback(
    (region: TrimRegion | null) => {
      if (source !== null)
        setPending({ source, regions: region ? [region] : [] });
    },
    [source],
  );

  const setPoint = useCallback(
    (edge: "start" | "end") => {
      const duration = audio.duration;
      if (
        source === null ||
        audio.readyState < HTMLMediaElement.HAVE_METADATA ||
        audio.currentSrc !== audio.src ||
        !Number.isFinite(duration) ||
        duration <= 0
      ) {
        return;
      }

      const time = Math.max(0, Math.min(audio.currentTime, duration));
      setPending((current) => {
        const previous =
          current.source === source ? current.regions[0] : undefined;
        const other =
          edge === "start"
            ? (previous?.end ?? duration)
            : (previous?.start ?? 0);
        return {
          source,
          regions: [
            { start: Math.min(time, other), end: Math.max(time, other) },
          ],
        };
      });
    },
    [audio, source],
  );

  useEffect(() => {
    if (source === null) return;
    function handleKey(event: KeyboardEvent) {
      if (event.repeat || event.shiftKey || shortcutsBlocked(event)) return;
      const key = event.key.toLowerCase();
      if (key !== "i" && key !== "o") return;
      event.preventDefault();
      setPoint(key === "i" ? "start" : "end");
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [setPoint, source]);

  return {
    recordingKey: source,
    region: pending.source === source ? (pending.regions[0] ?? null) : null,
    setRegion,
    setPoint,
  };
}
