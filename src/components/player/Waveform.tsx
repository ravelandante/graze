import { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import { convertFileSrc } from "@tauri-apps/api/core";

interface Props {
  filePath: string;
  height?: number;
  peaks: number[][];
  duration?: number;
  audioEl: HTMLAudioElement;
  onReady?: (ws: WaveSurfer) => void;
  channelCount?: number;
}

export function Waveform({
  filePath,
  height = 64,
  peaks,
  duration,
  audioEl,
  onReady,
  channelCount = 1,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const onReadyRef = useRef(onReady);
  const heightRef = useRef(height);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);
  heightRef.current = height;

  useEffect(() => {
    if (!containerRef.current) return;
    wsRef.current?.destroy();
    setStatus("loading");

    const url = convertFileSrc(filePath);
    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: "#71717a",
      progressColor: "#e4e4e7",
      cursorColor: "#a1a1aa",
      barWidth: 2,
      barGap: 1,
      height: Math.floor(heightRef.current / channelCount),
      normalize: true,
      url,
      media: audioEl,
      peaks,
      duration,
      ...(channelCount > 1
        ? {
            splitChannels: Array.from({ length: channelCount }, () => ({
              waveColor: "#71717a",
              progressColor: "#e4e4e7",
              cursorColor: "#a1a1aa",
            })),
          }
        : {}),
    });

    ws.on("ready", () => {
      setStatus("ready");
      if (
        Number.isFinite(audioEl.duration) &&
        audioEl.duration > 0 &&
        audioEl.currentTime > 0
      ) {
        ws.seekTo(audioEl.currentTime / audioEl.duration);
      }
      onReadyRef.current?.(ws);
    });
    ws.on("error", () =>
      setStatus((current) => (current === "ready" ? current : "error")),
    );
    if (!duration && audioEl.src === url && audioEl.error) setStatus("error");

    wsRef.current = ws;
    return () => {
      ws.destroy();
      wsRef.current = null;
    };
  }, [filePath, channelCount, peaks, duration, audioEl]);

  // Height changes re-render the existing instance instead of rebuilding it;
  // rAF-throttled so drag-resizing costs at most one redraw per frame.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      wsRef.current?.setOptions({ height: Math.floor(height / channelCount) });
    });
    return () => cancelAnimationFrame(frame);
  }, [height, channelCount]);

  return (
    <div className="relative w-full" style={{ height }}>
      {status === "loading" && (
        <div className="absolute inset-0 animate-pulse rounded bg-zinc-800" />
      )}
      {status === "error" && (
        <p
          role="status"
          className="absolute inset-0 grid place-items-center text-xs text-zinc-400"
        >
          Waveform unavailable
        </p>
      )}
      <div ref={containerRef} className="w-full" />
    </div>
  );
}
