import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import WaveSurfer from "wavesurfer.js";
import type { TrimAudition } from "@hooks/useTrimAudition";
import type { TrimRegion } from "@hooks/useTrim";
import { WaveformTrimRegion } from "./WaveformTrimRegion";
import { createPlaybackClock } from "@lib/playbackClock";
import { useWaveformViewport } from "./useWaveformViewport";
import { ZoomedWaveform } from "./ZoomedWaveform";

interface Props {
  height?: number;
  peaks: number[][];
  filePath: string;
  fileVersion: string | null;
  duration?: number;
  audioEl: HTMLAudioElement;
  trimRegion: TrimRegion | null;
  trimEditable: boolean;
  audition: TrimAudition | null;
  onSetTrimRegion: (region: TrimRegion) => void;
  onEditPoint: (edge: keyof TrimRegion, time: number) => void;
  channelCount?: number;
  nudgeStepRef: Ref<() => number>;
}

export function Waveform({
  height = 64,
  peaks,
  filePath,
  fileVersion,
  duration,
  audioEl,
  trimRegion,
  trimEditable,
  audition,
  onSetTrimRegion,
  onEditPoint,
  channelCount = 1,
  nudgeStepRef,
}: Props) {
  const waveformRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const heightRef = useRef(height);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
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

  const trimDuration =
    status === "ready" ? (wsRef.current?.getDuration() ?? 0) : 0;
  const editable = trimEditable && !audioEl.error;
  const viewport = useWaveformViewport(waveformRef, trimDuration, editable);
  const visibleSpan = viewport ? viewport.end - viewport.start : trimDuration;
  const getNudgeStep = useCallback(() => {
    const width = waveformRef.current?.clientWidth || 1;
    return Math.max(1, Math.round((visibleSpan * 1000) / width)) / 1000;
  }, [visibleSpan]);
  useImperativeHandle(nudgeStepRef, () => getNudgeStep, [getNudgeStep]);
  const currentTime = useCallback(
    () => audition?.currentTime() ?? wsRef.current?.getCurrentTime() ?? 0,
    [audition],
  );

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !audition || trimDuration <= 0) return;
    let frame = 0;
    function draw() {
      if (!container || !audition) return;
      const progress = Math.min(
        100,
        (100 * audition.currentTime()) / trimDuration,
      );
      container.style.setProperty("--audition-progress", `${progress}%`);
      frame = requestAnimationFrame(draw);
    }
    draw();
    return () => {
      cancelAnimationFrame(frame);
      container.style.removeProperty("--audition-progress");
    };
  }, [audition, trimDuration]);

  return (
    <div
      ref={waveformRef}
      className="relative w-full"
      style={{ height }}
      data-waveform-zoomed={viewport ? "" : undefined}
    >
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
      <div
        ref={containerRef}
        className={viewport ? "invisible w-full" : "w-full"}
        data-audition={audition ? "" : undefined}
      />
      {viewport && (
        <ZoomedWaveform
          filePath={filePath}
          version={fileVersion}
          viewport={viewport}
          overview={peaks}
          duration={trimDuration}
          height={height}
          channelCount={channelCount}
          currentTime={currentTime}
        />
      )}
      {Number.isFinite(trimDuration) && trimDuration > 0 && (
        <WaveformTrimRegion
          duration={trimDuration}
          viewport={viewport ?? { start: 0, end: trimDuration }}
          region={trimRegion}
          editable={editable}
          onSetRegion={onSetTrimRegion}
          onEditPoint={onEditPoint}
          getNudgeStep={getNudgeStep}
          onSeek={(fraction) => wsRef.current?.seekTo(fraction)}
        />
      )}
    </div>
  );
}
