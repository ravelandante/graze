import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import type { TrimAudition } from "@hooks/useTrimAudition";
import type { TrimRegion } from "@hooks/useTrim";
import { WaveformTrimRegion } from "./WaveformTrimRegion";
import { createPlaybackClock } from "@lib/playbackClock";
import { enginePosition, isNativePlayback, player } from "@lib/nativePlayback";
import type { PlaybackPosition } from "@lib/playbackPosition";
import { useWaveformViewport } from "./useWaveformViewport";
import { ZoomedWaveform } from "./ZoomedWaveform";
import {
  CURSOR_COLOR,
  PROGRESS_COLOR,
  WAVE_COLOR,
  barMagnitudes,
  drawBars,
  prepareCanvas,
} from "./waveformBars";

interface Props {
  height?: number;
  peaks: number[][];
  /** Identifies the recording shown, so per-recording state resets when it changes. */
  sourceKey: string;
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

// The recording's metadata gives its duration; the media element's stands in
// only when the metadata lacked one.
function useTimelineDuration(audioEl: HTMLAudioElement, duration?: number) {
  const [mediaDuration, setMediaDuration] = useState(NaN);
  useEffect(() => {
    if (duration) return;
    const update = () =>
      setMediaDuration(
        audioEl.currentSrc === audioEl.src ? audioEl.duration : NaN,
      );
    update();
    audioEl.addEventListener("durationchange", update);
    return () => audioEl.removeEventListener("durationchange", update);
  }, [audioEl, duration]);
  return duration || (Number.isFinite(mediaDuration) ? mediaDuration : 0);
}

function seek(media: HTMLMediaElement, time: number) {
  if (isNativePlayback) void player.seek(time);
  else media.currentTime = time;
}

export function Waveform({
  height = 64,
  peaks,
  sourceKey,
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
  const waveRef = useRef<HTMLCanvasElement>(null);
  const progressRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const clockRef = useRef<ReturnType<typeof createPlaybackClock> | null>(null);
  const drawn = useRef<{ peaks: number[][]; channelCount: number } | null>(
    null,
  );
  const [width, setWidth] = useState(0);
  const timelineDuration = useTimelineDuration(audioEl, duration);

  useLayoutEffect(() => {
    const element = waveformRef.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const clock = createPlaybackClock(audioEl);
    clockRef.current = clock;
    return () => {
      clock.dispose();
      clockRef.current = null;
    };
  }, [audioEl]);

  const position = useMemo<PlaybackPosition>(
    () => ({
      currentTime: () =>
        audition?.currentTime() ??
        (isNativePlayback
          ? enginePosition.currentTime()
          : clockRef.current?.currentTime()) ??
        0,
    }),
    [audition],
  );

  // The played and unplayed waveforms are drawn once each; playback only
  // moves the clip between them. New peaks draw before the next paint, while
  // resizing redraws at most once per frame.
  useLayoutEffect(() => {
    if (width <= 0) return;
    const draw = () => {
      const magnitudes = barMagnitudes(peaks, peaks, channelCount, width);
      for (const [canvas, color] of [
        [waveRef.current, WAVE_COLOR],
        [progressRef.current, PROGRESS_COLOR],
      ] as const) {
        const ctx = canvas && prepareCanvas(canvas, width, height);
        if (ctx) drawBars(ctx, magnitudes, height, () => color);
      }
      drawn.current = { peaks, channelCount };
    };
    if (
      drawn.current?.peaks !== peaks ||
      drawn.current.channelCount !== channelCount
    ) {
      draw();
      return;
    }
    const frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [peaks, channelCount, width, height]);

  useLayoutEffect(() => {
    const progress = progressRef.current;
    const cursor = cursorRef.current;
    if (!progress || !cursor || timelineDuration <= 0) return;
    let frame = 0;
    let previous = NaN;
    const draw = () => {
      const fraction = Math.max(
        0,
        Math.min(1, position.currentTime() / timelineDuration),
      );
      if (fraction !== previous) {
        previous = fraction;
        progress.style.clipPath = `inset(0 ${(1 - fraction) * 100}% 0 0)`;
        cursor.style.left = `${fraction * 100}%`;
      }
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [position, timelineDuration]);

  const editable = trimEditable && !audioEl.error;
  const viewport = useWaveformViewport(
    waveformRef,
    sourceKey,
    timelineDuration,
    editable,
  );
  const visibleSpan = viewport
    ? viewport.end - viewport.start
    : timelineDuration;
  const getNudgeStep = useCallback(() => {
    const width = waveformRef.current?.clientWidth || 1;
    return Math.max(1, Math.round((visibleSpan * 1000) / width)) / 1000;
  }, [visibleSpan]);
  useImperativeHandle(nudgeStepRef, () => getNudgeStep, [getNudgeStep]);

  return (
    <div
      ref={waveformRef}
      className="relative w-full"
      style={{ height }}
      data-waveform-zoomed={viewport ? "" : undefined}
      // The trim layer handles clicks while it is editable.
      onClick={
        editable || timelineDuration <= 0
          ? undefined
          : (event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              const fraction = (event.clientX - rect.left) / rect.width;
              seek(
                audioEl,
                Math.max(0, Math.min(1, fraction)) * timelineDuration,
              );
            }
      }
    >
      <div className={viewport ? "invisible" : undefined}>
        <canvas
          ref={waveRef}
          className="absolute inset-0 h-full w-full"
          aria-hidden="true"
        />
        <canvas
          ref={progressRef}
          className="absolute inset-0 h-full w-full"
          style={{ clipPath: "inset(0 100% 0 0)" }}
          aria-hidden="true"
        />
        <div
          ref={cursorRef}
          className="absolute inset-y-0 w-px"
          style={{ left: 0, backgroundColor: CURSOR_COLOR }}
        />
      </div>
      {viewport && (
        <ZoomedWaveform
          key={sourceKey}
          filePath={filePath}
          version={fileVersion}
          viewport={viewport}
          overview={peaks}
          duration={timelineDuration}
          height={height}
          channelCount={channelCount}
          currentTime={position.currentTime}
        />
      )}
      {timelineDuration > 0 && (
        <WaveformTrimRegion
          key={sourceKey}
          duration={timelineDuration}
          viewport={viewport ?? { start: 0, end: timelineDuration }}
          region={trimRegion}
          editable={editable}
          onSetRegion={onSetTrimRegion}
          onEditPoint={onEditPoint}
          getNudgeStep={getNudgeStep}
          onSeek={(fraction) => seek(audioEl, fraction * timelineDuration)}
        />
      )}
    </div>
  );
}
