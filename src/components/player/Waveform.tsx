import { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import { convertFileSrc } from "@tauri-apps/api/core";

interface Props {
  filePath: string;
  height?: number;
  peaks?: number[][];
  duration?: number;
  audioEl?: HTMLAudioElement;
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
  const peaksRef = useRef(peaks);
  const durationRef = useRef(duration);
  const audioElRef = useRef(audioEl);
  const heightRef = useRef(height);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);
  peaksRef.current = peaks;
  durationRef.current = duration;
  audioElRef.current = audioEl;
  heightRef.current = height;

  useEffect(() => {
    if (!containerRef.current) return;
    wsRef.current?.destroy();
    setLoading(true);

    const peaks = peaksRef.current;
    const duration = durationRef.current;
    const media = audioElRef.current;
    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: "#71717a",
      progressColor: "#e4e4e7",
      cursorColor: "#a1a1aa",
      barWidth: 2,
      barGap: 1,
      height: Math.floor(heightRef.current / channelCount),
      normalize: true,
      url: convertFileSrc(filePath),
      ...(media ? { media } : {}),
      ...(peaks && duration != null ? { peaks, duration } : {}),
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
      setLoading(false);
      const el = audioElRef.current;
      if (el?.duration && el.currentTime > 0) {
        ws.seekTo(el.currentTime / el.duration);
      }
      onReadyRef.current?.(ws);
    });

    wsRef.current = ws;
    return () => {
      ws.destroy();
      wsRef.current = null;
    };
  }, [filePath, channelCount]);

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
      {loading && (
        <div className="absolute inset-0 animate-pulse rounded bg-zinc-800" />
      )}
      <div ref={containerRef} className="w-full" />
    </div>
  );
}
