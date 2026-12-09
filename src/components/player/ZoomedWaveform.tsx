import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TrimRegion } from "@hooks/useTrim";
import {
  BAR_PITCH,
  CURSOR_COLOR,
  PROGRESS_COLOR,
  WAVE_COLOR,
  barCount,
  barMagnitudes,
  drawBars,
  prepareCanvas,
} from "./waveformBars";

interface Props {
  filePath: string;
  version: string | null;
  viewport: TrimRegion;
  overview: number[][];
  duration: number;
  height: number;
  channelCount: number;
  currentTime: () => number;
}

export function ZoomedWaveform({
  filePath,
  version,
  viewport,
  overview,
  duration,
  height,
  channelCount,
  currentTime,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [detail, setDetail] = useState<{
    viewport: TrimRegion;
    peaks: number[][];
  } | null>(null);
  const { start, end } = viewport;
  const span = end - start;
  const bars = barCount(width);
  const columns = Math.min(4096, bars * BAR_PITCH);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => setWidth(canvas.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (
      !version ||
      columns <= 0 ||
      span > 60 ||
      (overview[0].length * span) / duration >= columns
    )
      return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void invoke<number[][] | null>("compute_waveform_detail", {
        filePath,
        version,
        start,
        end,
        columns,
      })
        .then((peaks) => {
          if (peaks && !cancelled) setDetail({ viewport, peaks });
        })
        .catch((error) => {
          if (!cancelled)
            console.warn("Could not load waveform detail:", error);
        });
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    filePath,
    version,
    viewport,
    overview,
    duration,
    span,
    start,
    end,
    columns,
  ]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || bars === 0) return;
    const ctx = prepareCanvas(canvas, width, height);
    if (!ctx) return;
    const ready = detail?.viewport === viewport;
    const magnitudes = ready
      ? barMagnitudes(detail.peaks, overview, channelCount, width)
      : barMagnitudes(
          overview,
          overview,
          channelCount,
          width,
          start / duration,
          end / duration,
        );

    let frame = 0;
    let previous = NaN;
    const draw = () => {
      const cursor = Math.round(((currentTime() - start) / span) * width);
      const progress = Math.max(-1, Math.min(width + 1, cursor));
      if (progress !== previous) {
        previous = progress;
        ctx.fillStyle = "#18181b";
        ctx.fillRect(0, 0, width, height);
        drawBars(ctx, magnitudes, height, (x) =>
          x < progress ? PROGRESS_COLOR : WAVE_COLOR,
        );
        if (progress >= 0 && progress <= width) {
          ctx.fillStyle = CURSOR_COLOR;
          ctx.fillRect(Math.min(progress, width - 1), 0, 1, height);
        }
      }
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [
    width,
    height,
    bars,
    channelCount,
    currentTime,
    detail,
    duration,
    end,
    overview,
    span,
    start,
    viewport,
  ]);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden="true"
    />
  );
}
