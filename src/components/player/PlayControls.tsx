import { useEffect, useState } from "react";
import {
  CirclePlay,
  Gauge,
  Pause,
  Play,
  Repeat,
  SkipForward,
  Square,
} from "lucide-react";
import type { Recording } from "@types";
import { formatTime } from "@lib/format";
import { formatGain } from "@lib/levelMatch";
import { useAudioTime } from "@hooks/useAudioTime";
import type { TrimAudition } from "@hooks/useTrimAudition";

interface Props {
  recording: Recording | null;
  audioEl: HTMLAudioElement;
  audition: TrimAudition | null;
  isPlaying: boolean;
  isLooping: boolean;
  isAutoplay: boolean;
  isLevelMatching: boolean;
  levelGainDb: number | null;
  onTogglePlay: () => void;
  onStop: () => void;
  onNext: () => void;
  onToggleLoop: () => void;
  onToggleAutoplay: () => void;
  onToggleLevelMatch: () => void;
}

export function PlayControls({
  recording,
  audioEl,
  audition,
  isPlaying,
  isLooping,
  isAutoplay,
  isLevelMatching,
  levelGainDb,
  onTogglePlay,
  onStop,
  onNext,
  onToggleLoop,
  onToggleAutoplay,
  onToggleLevelMatch,
}: Props) {
  const recordingTime = useAudioTime(audioEl);
  const [auditionTime, setAuditionTime] = useState(0);
  useEffect(() => {
    if (!audition) return;
    const update = () => setAuditionTime(audition.currentTime());
    update();
    const timer = window.setInterval(update, 100);
    return () => window.clearInterval(timer);
  }, [audition]);
  const currentTime = audition ? auditionTime : recordingTime;
  return (
    <div className="h-12 flex items-center px-4 gap-4 border-t border-zinc-800">
      {/* Track info + timer */}
      <div className="flex-1 min-w-0 flex items-center gap-3">
        <div className="flex-1 min-w-0">
          {recording ? (
            <>
              <p
                className={`text-sm font-medium truncate ${recording.title ? "text-white" : "text-zinc-500"}`}
              >
                {recording.title ?? "No title"}
              </p>
              <p className="text-xs text-zinc-500 truncate">
                {recording.fileName}
              </p>
            </>
          ) : (
            <p className="text-sm text-zinc-600">No recording selected</p>
          )}
        </div>
        <span className="text-xs tabular-nums text-zinc-500 shrink-0">
          {recording
            ? `${formatTime(currentTime)} / ${formatTime(recording.durationSeconds ?? 0)}`
            : "0:00 / 0:00"}
        </span>
      </div>

      {/* Stop / Play / Next */}
      <div className="flex items-center gap-3">
        <button
          onClick={onStop}
          disabled={!recording}
          className="text-zinc-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed"
          title="Stop"
        >
          <Square size={16} strokeWidth={1.5} />
        </button>

        <button
          onClick={onTogglePlay}
          disabled={!recording}
          aria-label={isPlaying ? "Pause" : "Play"}
          className="w-9 h-9 flex items-center justify-center rounded-full bg-white text-zinc-900 hover:bg-zinc-200 disabled:opacity-30 disabled:cursor-not-allowed"
        >
          {isPlaying ? (
            <Pause size={16} fill="currentColor" strokeWidth={0} />
          ) : (
            <Play size={16} fill="currentColor" strokeWidth={0} />
          )}
        </button>

        <button
          onClick={onNext}
          disabled={!recording}
          className="text-zinc-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed"
          title="Next"
        >
          <SkipForward size={16} strokeWidth={1.5} />
        </button>
      </div>

      {/* Autoplay + Loop + Level match */}
      <div className="flex-1 flex justify-end gap-1">
        <button
          onClick={onToggleAutoplay}
          className={`p-1.5 rounded ${isAutoplay ? "text-white" : "text-zinc-600 hover:text-zinc-400"}`}
          title="Autoplay"
        >
          <CirclePlay size={16} strokeWidth={1.5} />
        </button>
        <button
          onClick={onToggleLoop}
          className={`p-1.5 rounded ${isLooping ? "text-white" : "text-zinc-600 hover:text-zinc-400"}`}
          aria-pressed={isLooping}
          aria-label="Loop"
          title="Loop (L)"
        >
          <Repeat size={16} strokeWidth={1.5} />
        </button>
        <button
          onClick={onToggleLevelMatch}
          className={`p-1.5 rounded ${isLevelMatching ? "text-white" : "text-zinc-600 hover:text-zinc-400"}`}
          aria-pressed={isLevelMatching}
          aria-label="Level match"
          title={
            !isLevelMatching
              ? "Level match (off: true level)"
              : levelGainDb != null
                ? `Level match (${formatGain(levelGainDb)})`
                : !recording
                  ? "Level match"
                  : recording.samplePeak != null
                    ? "Level match (too short or quiet to measure)"
                    : "Level match (measuring…)"
          }
        >
          <Gauge size={16} strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
