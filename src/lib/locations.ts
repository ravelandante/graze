import type { Point, Recording } from "@types";

// A recording's own point overrides its location's pin.
export function recordingPoint(
  recording: Recording,
  pins: Map<string, Point>,
): Point | null {
  if (recording.latitude !== null && recording.longitude !== null)
    return { latitude: recording.latitude, longitude: recording.longitude };
  return (recording.location && pins.get(recording.location)) || null;
}
