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

function configureLimiter(limiter: DynamicsCompressorNode) {
  limiter.threshold.value = LIMIT_DB;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0;
  limiter.release.value = 0.1;
}

let makeupGain: Promise<number> | undefined;

// Web Audio's compressor applies a fixed makeup gain derived from its settings, which
// would lift everything below the threshold. Measure it once so it can be cancelled.
// The gain ramps in over about a second, so the measurement waits for it to settle.
function measureMakeupGain(): Promise<number> {
  return (makeupGain ??= (async () => {
    try {
      const context = new OfflineAudioContext(1, 2 * 48000, 48000);
      const level = 0.1;
      const source = new ConstantSourceNode(context, { offset: level });
      const limiter = new DynamicsCompressorNode(context);
      configureLimiter(limiter);
      source.connect(limiter).connect(context.destination);
      source.start();
      const rendered = await context.startRendering();
      const samples = rendered.getChannelData(0);
      const output = samples[samples.length - 1];
      return output > 0 ? output / level : 1;
    } catch {
      return 1;
    }
  })());
}

// The compressor reacts too slowly for single-sample clicks, which can still overshoot
// full scale. The shaper is linear up to the limit, bends towards a ceiling just under
// full scale, and holds the ceiling for anything beyond.
function createCeiling(context: BaseAudioContext) {
  const limit = 10 ** (LIMIT_DB / 20);
  const points = 65537;
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = (2 * i) / (points - 1) - 1;
    const over = Math.abs(x) - limit;
    curve[i] =
      over <= 0
        ? x
        : Math.sign(x) * (limit + (1 - limit) * Math.tanh(over / (1 - limit)));
  }
  return new WaveShaperNode(context, { curve, oversample: "none" });
}

export interface LevelChain {
  input: AudioNode;
  /** Null plays the file at its true level, bypassing the limiter. */
  setGain(db: number | null): void;
  dispose(): void;
}

export async function createLevelChain(
  context: BaseAudioContext,
  gainDb: number | null,
): Promise<LevelChain> {
  const makeup = await measureMakeupGain();
  const input = new GainNode(context);
  const limiter = new DynamicsCompressorNode(context);
  configureLimiter(limiter);
  const compensation = new GainNode(context, { gain: 1 / makeup });
  limiter
    .connect(compensation)
    .connect(createCeiling(context))
    .connect(context.destination);

  let limited: boolean | undefined;
  function setGain(db: number | null) {
    const linear = db == null ? 1 : 10 ** (db / 20);
    // Ramping avoids a click when loudness arrives or the target changes mid-playback.
    input.gain.setTargetAtTime(linear, context.currentTime, 0.02);
    if (limited === (db != null)) return;
    limited = db != null;
    input.disconnect();
    input.connect(limited ? limiter : context.destination);
  }
  input.gain.value = gainDb == null ? 1 : 10 ** (gainDb / 20);
  setGain(gainDb);

  return {
    input,
    setGain,
    dispose() {
      input.disconnect();
      compensation.disconnect();
    },
  };
}
