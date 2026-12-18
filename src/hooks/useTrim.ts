import { useCallback, useState } from "react";
import {
  getPlaybackState,
  isRecordingLoaded,
  playbackPosition,
} from "@lib/playback";
import { audioVersion } from "@lib/metadataRewrites";
import type { Recording } from "@types";

export interface TrimRegion {
  start: number;
  end: number;
}

export function useTrim(recording: Recording | null) {
  // A metadata save leaves the audio, and so a pending region, as it was.
  const source =
    recording?.presence === "present"
      ? JSON.stringify([
          recording.id,
          recording.filePath,
          recording.fileVersion && audioVersion(recording.fileVersion),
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
      position = playbackPosition.currentTime(),
      keepOrder = false,
    ) => {
      const playback = getPlaybackState();
      const duration = recording?.durationSeconds ?? playback.duration;
      if (
        source === null ||
        !isRecordingLoaded(recording, playback) ||
        duration == null ||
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
    [recording, source],
  );

  return {
    recordingKey: source,
    region: pending.source === source ? (pending.regions[0] ?? null) : null,
    setRegion,
    setPoint,
  };
}
