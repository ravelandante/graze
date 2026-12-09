// Bars are 2 px wide on a 3 px pitch, the layout WaveSurfer drew before Graze
// drew its own waveform.
const BAR_WIDTH = 2;
export const BAR_PITCH = 3;

export const WAVE_COLOR = "#71717a";
export const PROGRESS_COLOR = "#e4e4e7";
export const CURSOR_COLOR = "#a1a1aa";

export function barCount(width: number) {
  return Math.ceil(width / BAR_PITCH);
}

// Each lane is normalised to its own loudest peak in `reference`, so a quiet
// channel stays readable and zooming in does not rescale the bars. A mono lane
// takes both of the first two arrays, as WaveSurfer did.
function lanes(peaks: ArrayLike<number>[], channelCount: number) {
  return Array.from({ length: channelCount }, (_, channel) =>
    channelCount === 1 ? peaks.slice(0, 2) : peaks.slice(channel, channel + 1),
  );
}

/**
 * Bar magnitudes from 0 to 1 for each lane. `from` and `to` are the fractions
 * of the peak arrays that the canvas width spans.
 */
export function barMagnitudes(
  peaks: ArrayLike<number>[],
  reference: ArrayLike<number>[],
  channelCount: number,
  width: number,
  from = 0,
  to = 1,
): number[][] {
  const bars = barCount(width);
  const references = lanes(reference, channelCount);
  return lanes(peaks, channelCount).map((source, lane) => {
    let max = 0;
    for (const samples of references[lane]) {
      for (let i = 0; i < samples.length; i++) {
        max = Math.max(max, Math.abs(samples[i]));
      }
    }
    return Array.from({ length: bars }, (_, bar) => {
      const first = from + (to - from) * Math.min(1, (bar * BAR_PITCH) / width);
      const last =
        from + (to - from) * Math.min(1, ((bar + 1) * BAR_PITCH) / width);
      let peak = 0;
      for (const samples of source) {
        const end = Math.min(samples.length, Math.ceil(last * samples.length));
        for (let i = Math.floor(first * samples.length); i < end; i++) {
          peak = Math.max(peak, Math.abs(samples[i]));
        }
      }
      return Math.min(1, peak / (max || 1));
    });
  });
}

/** Sizes the canvas for the display's pixel ratio and clears it. */
export function prepareCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const dpr = window.devicePixelRatio;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.scale(dpr, dpr);
  return ctx;
}

export function drawBars(
  ctx: CanvasRenderingContext2D,
  magnitudes: number[][],
  height: number,
  color: (x: number) => string,
) {
  const lane = height / Math.max(1, magnitudes.length);
  magnitudes.forEach((bars, row) => {
    bars.forEach((magnitude, bar) => {
      const x = bar * BAR_PITCH;
      const barHeight = Math.max(1, magnitude * lane);
      ctx.fillStyle = color(x);
      ctx.fillRect(
        x,
        row * lane + (lane - barHeight) / 2,
        BAR_WIDTH,
        barHeight,
      );
    });
  });
}
