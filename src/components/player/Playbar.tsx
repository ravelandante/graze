import { useState, useEffect, useRef } from "react";
import {
  AudioWaveform,
  ChevronDown,
  ChevronUp,
  Layers,
  Minus,
  Equal,
} from "lucide-react";
import { loadSetting, saveSetting } from "@lib/settings";
import { Waveform } from "./Waveform";
import { Spectrogram } from "./Spectrogram";
import { PlayControls } from "./PlayControls";
import { TrimStrip } from "./TrimStrip";
import type { TrimRegion, useTrim } from "@hooks/useTrim";
import type { useTrimAudition } from "@hooks/useTrimAudition";
import type { Recording } from "@types";
import { useStore } from "@store";

interface Props {
  recording: Recording | null;
  trim: ReturnType<typeof useTrim>;
  onSetTrimPoint: (edge: "start" | "end") => void;
  applyingTrim: boolean;
  onApplyTrim: () => void;
  trimAudition: ReturnType<typeof useTrimAudition>;
  audioEl: HTMLAudioElement;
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

const COMPACT_HEIGHT = 32;

export function Playbar({
  recording,
  trim,
  onSetTrimPoint,
  applyingTrim,
  onApplyTrim,
  trimAudition,
  audioEl,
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
  const peaks = useStore((s) =>
    s.selectedRecordingId != null && s.selectedRecordingId === s.verifiedPeakId
      ? (s.peaksCache.get(s.selectedRecordingId) ?? undefined)
      : undefined,
  );
  const loadPeaks = useStore((s) => s.loadPeaks);
  const selectedId = recording?.id ?? null;
  const peakVersion = useStore((s) =>
    selectedId === null ? null : (s.peakVersions.get(selectedId) ?? null),
  );
  const recordingPresence = recording?.presence;
  const peakError = useStore(
    (s) => selectedId != null && s.peakErrorId === selectedId,
  );
  useEffect(() => {
    if (selectedId != null && recordingPresence === "present") {
      void loadPeaks(selectedId);
    }
  }, [selectedId, recordingPresence, recording?.fileVersion, loadPeaks]);
  const [isExpandedChoice, setExpanded] = useState(false);
  const scope = useStore((s) => s.scope.kind);
  const isInbox = scope === "inbox";
  const expanded = isInbox || isExpandedChoice;
  const [playbarMode, setPlaybarMode] = useState<"waveform" | "spectrogram">(
    () => loadSetting("playbarMode", "waveform"),
  );
  const [stereo, setStereo] = useState(true);
  // The spectrogram mounts the first time it is shown for a recording, then
  // stays mounted so switching back to it is instant.
  const [keptSpectrogram, setKeptSpectrogram] = useState<string | null>(null);
  if (
    playbarMode === "spectrogram" &&
    recording &&
    keptSpectrogram !== recording.filePath
  ) {
    setKeptSpectrogram(recording.filePath);
  }
  const isStereo = (recording?.channels ?? 1) > 1;
  const [waveformHeight, setWaveformHeight] = useState(() =>
    loadSetting("waveformHeight", 128),
  );
  const [maxWaveformHeight, setMaxWaveformHeight] = useState(() =>
    Math.floor(window.innerHeight / 2),
  );
  useEffect(() => {
    let timeout: number | undefined;
    function onResize() {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => {
        setMaxWaveformHeight(Math.floor(window.innerHeight / 2));
      }, 150);
    }
    window.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  const [isHeightDragging, setIsHeightDragging] = useState(false);
  const [dragHeight, setDragHeight] = useState<number | null>(null);

  function startHeightResize(e: React.MouseEvent) {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = waveformHeight;
    let lastHeight = startHeight;

    setIsHeightDragging(true);
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";

    function onMouseMove(ev: MouseEvent) {
      lastHeight = Math.max(
        64,
        Math.min(maxWaveformHeight, startHeight + startY - ev.clientY),
      );
      setDragHeight(lastHeight);
    }

    function onMouseUp() {
      setIsHeightDragging(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setWaveformHeight(lastHeight);
      setDragHeight(null);
      saveSetting("waveformHeight", lastHeight);
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
    }

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  }

  const showTrim = expanded && recordingPresence === "present";
  const trimEditable = showTrim && playbarMode === "waveform" && !applyingTrim;
  const editTrimPoint = (edge: keyof TrimRegion, time: number) =>
    trim.setPoint(edge, time, true);
  const nudgeStepRef = useRef<(() => number) | null>(null);

  const displayHeight = expanded
    ? (dragHeight ?? waveformHeight)
    : COMPACT_HEIGHT;
  const waveScale = displayHeight / waveformHeight;
  const easing = isHeightDragging ? undefined : "0.15s ease";
  // The render that commits the drag height resets the scale to 1 in the same
  // frame the layout height changes; transitioning that reset would animate a
  // visible stretch-settle, so suppress it for exactly that render.
  const prevDragHeightRef = useRef<number | null>(null);
  const justCommittedDrag =
    prevDragHeightRef.current !== null && dragHeight === null;
  useEffect(() => {
    prevDragHeightRef.current = dragHeight;
  });

  return (
    <div className="shrink-0 bg-zinc-900 relative" data-playbar>
      {expanded ? (
        <div
          onMouseDown={startHeightResize}
          className="h-1 bg-zinc-800 hover:bg-zinc-600 cursor-row-resize transition-colors"
        />
      ) : (
        <div className="h-px bg-zinc-800" />
      )}

      {/* Tabs above playbar */}
      <div className="absolute bottom-full right-2 flex items-end gap-1">
        <button
          onClick={(e) => {
            e.stopPropagation();
            setStereo((v) => !v);
          }}
          disabled={!isStereo}
          className="bg-zinc-900 border border-b-0 border-zinc-800 rounded-t px-2 py-0.5 flex items-center text-zinc-600 hover:text-zinc-400 disabled:opacity-30 disabled:cursor-not-allowed"
          title={
            !isStereo
              ? "Mono recording"
              : stereo
                ? "Switch to mono"
                : "Switch to stereo"
          }
        >
          {stereo && isStereo ? (
            <Equal size={12} strokeWidth={1.5} />
          ) : (
            <Minus size={12} strokeWidth={1.5} />
          )}
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            const next =
              playbarMode === "waveform" ? "spectrogram" : "waveform";
            setPlaybarMode(next);
            saveSetting("playbarMode", next);
          }}
          className="bg-zinc-900 border border-b-0 border-zinc-800 rounded-t px-2 py-0.5 flex items-center text-zinc-600 hover:text-zinc-400"
          title={
            playbarMode === "waveform"
              ? "Switch to spectrogram"
              : "Switch to waveform"
          }
        >
          {playbarMode === "waveform" ? (
            <Layers size={12} strokeWidth={1.5} />
          ) : (
            <AudioWaveform size={12} strokeWidth={1.5} />
          )}
        </button>
        {!isInbox && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
            className="bg-zinc-900 border border-b-0 border-zinc-800 rounded-t px-2 py-0.5 text-zinc-600 hover:text-zinc-400 flex items-center"
            title={expanded ? "Collapse waveform" : "Expand waveform"}
          >
            {expanded ? (
              <ChevronDown size={12} strokeWidth={1.5} />
            ) : (
              <ChevronUp size={12} strokeWidth={1.5} />
            )}
          </button>
        )}
      </div>

      {/* Waveform row */}
      <div
        className="overflow-hidden"
        style={{
          height: displayHeight,
          transition: easing ? `height ${easing}` : undefined,
        }}
      >
        {recording ? (
          // Both views stay mounted once shown and the inactive one is only
          // hidden: mounting a waveform costs WebKit a 100–300 ms paint, and
          // display: none would make WaveSurfer redraw on its return.
          <div className="relative h-full">
            <div
              className="h-full"
              style={{
                visibility: playbarMode === "waveform" ? "visible" : "hidden",
              }}
            >
              {recording.presence !== "present" ? (
                <p
                  role="status"
                  className="grid h-full place-items-center text-xs text-zinc-400"
                >
                  {recording.presence === "offline"
                    ? "Library folder offline"
                    : "File missing"}
                </p>
              ) : peaks ? (
                <div
                  style={{
                    height: waveformHeight,
                    transform: `scaleY(${waveScale})`,
                    transformOrigin: "top",
                    transition:
                      easing && !justCommittedDrag
                        ? `transform ${easing}`
                        : undefined,
                  }}
                >
                  <Waveform
                    key={trim.recordingKey ?? recording.filePath}
                    height={waveformHeight}
                    peaks={peaks}
                    filePath={recording.filePath}
                    fileVersion={peakVersion}
                    duration={recording.durationSeconds ?? undefined}
                    audioEl={audioEl}
                    trimRegion={trim.region}
                    trimEditable={trimEditable}
                    audition={trimAudition.audition}
                    onSetTrimRegion={trim.setRegion}
                    onEditPoint={editTrimPoint}
                    nudgeStepRef={nudgeStepRef}
                    channelCount={
                      stereo && isStereo ? (recording.channels ?? 1) : 1
                    }
                  />
                </div>
              ) : peakError ? (
                <div className="grid h-full place-items-center">
                  <button
                    type="button"
                    onClick={() => void loadPeaks(recording.id)}
                    className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700"
                  >
                    Retry waveform
                  </button>
                </div>
              ) : (
                <div
                  role="status"
                  className="h-full animate-pulse rounded bg-zinc-800"
                >
                  <span className="sr-only">Preparing waveform</span>
                </div>
              )}
            </div>
            {keptSpectrogram === recording.filePath && (
              <div
                className="absolute inset-0"
                style={{
                  visibility:
                    playbarMode === "spectrogram" ? "visible" : "hidden",
                }}
              >
                <Spectrogram
                  key={recording.filePath}
                  recording={recording}
                  height={displayHeight}
                  audioEl={audioEl}
                  audition={trimAudition.audition}
                />
              </div>
            )}
          </div>
        ) : (
          <div
            style={{ height: displayHeight }}
            className="flex items-center px-4"
          >
            <div className="w-full h-px bg-zinc-800" />
          </div>
        )}
      </div>

      {showTrim && (
        <TrimStrip
          key={trim.recordingKey}
          region={trim.region}
          disabled={!trimEditable}
          onSetPoint={onSetTrimPoint}
          onEditPoint={editTrimPoint}
          getNudgeStep={() => nudgeStepRef.current?.() ?? 0.001}
          onClear={() => trim.setRegion(null)}
          onApply={scope === "rejected" ? undefined : onApplyTrim}
          isPreviewing={trimAudition.audition?.mode === "preview"}
          onPreview={trimAudition.toggle}
        />
      )}

      {trimAudition.error && (
        <p role="status" className="px-3 py-1 text-xs text-red-300">
          {trimAudition.error}
        </p>
      )}

      <PlayControls
        recording={recording}
        audioEl={audioEl}
        audition={trimAudition.audition}
        isPlaying={isPlaying || trimAudition.audition !== null}
        isLooping={isLooping}
        isAutoplay={isAutoplay}
        isLevelMatching={isLevelMatching}
        levelGainDb={levelGainDb}
        onTogglePlay={onTogglePlay}
        onStop={onStop}
        onNext={onNext}
        onToggleLoop={onToggleLoop}
        onToggleAutoplay={onToggleAutoplay}
        onToggleLevelMatch={onToggleLevelMatch}
      />
    </div>
  );
}
