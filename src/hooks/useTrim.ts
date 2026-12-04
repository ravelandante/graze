import { useCallback, useState } from "react";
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
      setPending((current) =>
        source !== null && current.source === source
          ? { source, regions: region ? [region] : [] }
          : current,
      );
    },
    [source],
  );

  const setPoint = useCallback(
    (
      edge: keyof TrimRegion,
      position = audio.currentTime,
      keepOrder = false,
    ) => {
      const duration = audio.duration;
      if (
        source === null ||
        audio.readyState < HTMLMediaElement.HAVE_METADATA ||
        audio.currentSrc !== audio.src ||
        !Number.isFinite(duration) ||
        !Number.isFinite(position) ||
        duration <= 0
      ) {
        return;
      }

      const time = Math.max(0, Math.min(position, duration));
      setPending((current) => {
        const previous =
          current.source === source ? current.regions[0] : undefined;
        const other =
          edge === "start"
            ? (previous?.end ?? duration)
            : (previous?.start ?? 0);
        const next = keepOrder
          ? edge === "start"
            ? { start: Math.min(time, other), end: other }
            : { start: other, end: Math.max(time, other) }
          : { start: Math.min(time, other), end: Math.max(time, other) };
        if (previous?.start === next.start && previous.end === next.end) {
          return current;
        }
        return {
          source,
          regions: [next],
        };
      });
    },
    [audio, source],
  );

  return {
    recordingKey: source,
    region: pending.source === source ? (pending.regions[0] ?? null) : null,
    setRegion,
    setPoint,
  };
}
