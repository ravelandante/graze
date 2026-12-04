import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TrimRegion } from "@hooks/useTrim";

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
  const bars = Math.ceil(width / 3);
  const columns = Math.min(4096, bars * 3);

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
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || bars === 0) return;
    const dpr = window.devicePixelRatio;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.scale(dpr, dpr);

    const ready = detail?.viewport === viewport;
    const peaks = ready ? detail.peaks : overview;
    const magnitudes = Array.from({ length: channelCount }, (_, channel) => {
      const source =
        channelCount === 1
          ? peaks.slice(0, 2)
          : peaks.slice(channel, channel + 1);
      const reference =
        channelCount === 1
          ? overview.slice(0, 2)
          : overview.slice(channel, channel + 1);
      let max = 0;
      for (const samples of reference) {
        for (const sample of samples) max = Math.max(max, Math.abs(sample));
      }
      return Array.from({ length: bars }, (_, bar) => {
        const from = Math.min(1, (bar * 3) / width);
        const to = Math.min(1, ((bar + 1) * 3) / width);
        const first = ready ? from : (start + from * span) / duration;
        const last = ready ? to : (start + to * span) / duration;
        let peak = 0;
        for (const samples of source) {
          const endIndex = Math.min(
            samples.length,
            Math.ceil(last * samples.length),
          );
          for (let i = Math.floor(first * samples.length); i < endIndex; i++) {
            peak = Math.max(peak, Math.abs(samples[i]));
          }
        }
        return Math.min(1, peak / (max || 1));
      });
    });

    const lane = height / channelCount;
    let frame = 0;
    let previous = NaN;
    const draw = () => {
      const cursor = Math.round(((currentTime() - start) / span) * width);
      const progress = Math.max(-1, Math.min(width + 1, cursor));
      if (progress !== previous) {
        previous = progress;
        ctx.fillStyle = "#18181b";
        ctx.fillRect(0, 0, width, height);
        magnitudes.forEach((channel, row) => {
          channel.forEach((magnitude, bar) => {
            const x = bar * 3;
            const barHeight = Math.max(1, magnitude * lane);
            ctx.fillStyle = x < progress ? "#e4e4e7" : "#71717a";
            ctx.fillRect(x, row * lane + (lane - barHeight) / 2, 2, barHeight);
          });
        });
        if (progress >= 0 && progress <= width) {
          ctx.fillStyle = "#a1a1aa";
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
