import { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import { createPlaybackClock } from "@lib/playbackClock";

interface Props {
  height?: number;
  peaks: number[][];
  duration?: number;
  audioEl: HTMLAudioElement;
  onReady?: (ws: WaveSurfer) => void;
  channelCount?: number;
}

export function Waveform({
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
    setStatus("loading");

    // WaveSurfer compares against currentSrc, which can still point at the previous
    // file during a track change. Wait for the player's source to become current.
    function renderWaveform() {
      if (!containerRef.current || wsRef.current) return;
      const ws = WaveSurfer.create({
        container: containerRef.current,
        waveColor: "#71717a",
        progressColor: "#e4e4e7",
        cursorColor: "#a1a1aa",
        barWidth: 2,
        barGap: 1,
        height: Math.floor(heightRef.current / channelCount),
        normalize: true,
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

      // WaveSurfer draws the playhead from getCurrentTime on every frame.
      const clock = createPlaybackClock(audioEl);
      ws.getCurrentTime = clock.currentTime;
      ws.on("destroy", clock.dispose);

      ws.on("ready", () => {
        setStatus("ready");
        // The frame loop draws the position during playback, and seeking the
        // shared element mid-playback interrupts the audio.
        if (
          audioEl.paused &&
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
      wsRef.current = ws;
    }

    function handleError() {
      if (duration && audioEl.currentSrc === audioEl.src) renderWaveform();
      else setStatus((current) => (current === "ready" ? current : "error"));
    }
    if (audioEl.error) {
      handleError();
    } else if (audioEl.readyState >= 1 && audioEl.currentSrc === audioEl.src) {
      renderWaveform();
    } else {
      audioEl.addEventListener("loadedmetadata", renderWaveform, {
        once: true,
      });
    }
    audioEl.addEventListener("error", handleError);
    return () => {
      audioEl.removeEventListener("loadedmetadata", renderWaveform);
      audioEl.removeEventListener("error", handleError);
      wsRef.current?.destroy();
      wsRef.current = null;
    };
  }, [channelCount, peaks, duration, audioEl]);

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
