import type { Recording } from "@types";

export const LEVEL_MATCH_TARGET = { default: -23, min: -30, max: -14 };
const MAX_BOOST_DB = 12;
const LIMIT_DB = -1;
// Transients may drive the limiter this far before gain is reduced instead, so a
// single click does not hold back a quiet ambience but is not flattened either.
const MAX_LIMITING_DB = 6;

/** The playback gain that brings a recording to the target, or null while unmeasured. */
export function levelMatchGainDb(
  recording: Pick<Recording, "loudnessLufs" | "samplePeak">,
  targetLufs: number,
): number | null {
  const { loudnessLufs, samplePeak } = recording;
  if (loudnessLufs == null) return null;
  const peakDb = samplePeak ? 20 * Math.log10(samplePeak) : -Infinity;
  return Math.min(
    targetLufs - loudnessLufs,
    MAX_BOOST_DB,
    LIMIT_DB + MAX_LIMITING_DB - peakDb,
  );
}

export function formatGain(db: number): string {
  return `${db >= 0 ? "+" : "−"}${Math.abs(db).toFixed(1)} dB`;
}
