import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Recording } from "@types";
import { loadSetting, saveSetting } from "@lib/settings";
import { useStore } from "@store";

type Trim = Pick<Recording, "trimStart" | "trimEnd">;

// Seeking rounds the position, so a stop at the trim end can read just short of it.
const END_TOLERANCE = 0.01;

function playbackBounds(audio: HTMLAudioElement, { trimStart, trimEnd }: Trim) {
  const duration = Number.isFinite(audio.duration) ? audio.duration : Infinity;
  if (
    trimStart == null ||
    trimEnd == null ||
    !Number.isFinite(trimStart) ||
    !Number.isFinite(trimEnd) ||
    trimStart < 0 ||
    trimStart >= duration ||
    trimStart >= trimEnd
  ) {
    return { start: 0, end: null };
  }
  return { start: trimStart, end: Math.min(trimEnd, duration) };
}

export function useAudioPlayer() {
  const selected = useStore((state) =>
    state.recordings.find(
      (recording) => recording.id === state.selectedRecordingId,
    ),
  );
  const filePath =
    selected?.status === "present" ? selected.filePath : undefined;
  const selectedId = selected?.id;
  const trimStart = selected?.trimStart ?? null;
  const trimEnd = selected?.trimEnd ?? null;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  audioRef.current ??= new Audio();
  const audio = audioRef.current;
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLooping, setIsLooping] = useState(() =>
    loadSetting("isLooping", false),
  );
  const [isAutoAdvance, setIsAutoAdvance] = useState(() =>
    loadSetting("isAutoAdvance", false),
  );
  const [isAutoplay, setIsAutoplay] = useState(() =>
    loadSetting("isAutoplay", true),
  );

  const queue = useRef<number[]>([]);
  const trim = useRef({ trimStart, trimEnd });
  const autoplay = useRef(isAutoplay);
  const requestedId = useRef<number | null>(null);

  useLayoutEffect(() => {
    trim.current = { trimStart, trimEnd };
    autoplay.current = isAutoplay;
  }, [trimStart, trimEnd, isAutoplay]);

  const setPlaybackQueue = useCallback((ids: number[]) => {
    queue.current = ids;
  }, []);

  const startPlayback = useCallback(() => {
    if (!audio.getAttribute("src")) return;
    const { start, end } = playbackBounds(audio, trim.current);
    if (
      audio.ended ||
      audio.currentTime < start ||
      (end != null && audio.currentTime >= end - END_TOLERANCE)
    ) {
      audio.currentTime = start;
    }
    // Changing tracks or stopping can interrupt a pending play request.
    void audio.play().catch(() => undefined);
  }, [audio]);

  const playNext = useCallback(() => {
    const { selectedRecordingId, setSelectedRecordingId } = useStore.getState();
    const index =
      selectedRecordingId == null
        ? -1
        : queue.current.indexOf(selectedRecordingId);
    const next = queue.current[index + 1];
    if (next == null) return;
    requestedId.current = next;
    setSelectedRecordingId(next);
  }, []);

  useLayoutEffect(() => {
    let endTimer: ReturnType<typeof setTimeout> | undefined;

    function clampPosition() {
      const { start, end } = playbackBounds(audio, { trimStart, trimEnd });
      if (audio.currentTime < start) {
        audio.currentTime = start;
      } else if (end != null && audio.currentTime > end) {
        audio.pause();
        audio.currentTime = end;
      }
    }

    function updateBounds() {
      const { start, end } = playbackBounds(audio, { trimStart, trimEnd });
      audio.loop =
        isLooping && start === 0 && (end == null || end === audio.duration);
      clampPosition();
      checkTrimEnd();
    }

    function finishPlayback() {
      const { start, end } = playbackBounds(audio, { trimStart, trimEnd });
      if (isLooping) {
        audio.currentTime = start;
        if (audio.paused) startPlayback();
        return;
      }
      audio.pause();
      if (end != null && audio.currentTime !== end) audio.currentTime = end;
      if (isAutoAdvance) playNext();
    }

    function checkTrimEnd() {
      clearTimeout(endTimer);
      const { end } = playbackBounds(audio, { trimStart, trimEnd });
      if (
        audio.paused ||
        audio.seeking ||
        end == null ||
        end >= audio.duration ||
        audio.playbackRate <= 0
      )
        return;
      const remaining = end - audio.currentTime;
      if (remaining <= END_TOLERANCE) {
        finishPlayback();
      } else {
        endTimer = setTimeout(
          checkTrimEnd,
          Math.max(10, (remaining * 1000) / audio.playbackRate),
        );
      }
    }

    function handlePlaying() {
      setIsPlaying(true);
      checkTrimEnd();
    }

    function handlePause() {
      clearTimeout(endTimer);
      setIsPlaying(false);
    }

    const handlers = {
      loadedmetadata: updateBounds,
      durationchange: updateBounds,
      seeking: clampPosition,
      seeked: checkTrimEnd,
      timeupdate: checkTrimEnd,
      ratechange: checkTrimEnd,
      playing: handlePlaying,
      waiting: () => clearTimeout(endTimer),
      pause: handlePause,
      ended: () => {
        handlePause();
        finishPlayback();
      },
      error: handlePause,
      emptied: handlePause,
    };
    for (const [event, handler] of Object.entries(handlers)) {
      audio.addEventListener(event, handler);
    }
    if (audio.readyState > 0) updateBounds();
    return () => {
      clearTimeout(endTimer);
      for (const [event, handler] of Object.entries(handlers)) {
        audio.removeEventListener(event, handler);
      }
    };
  }, [
    audio,
    isAutoAdvance,
    isLooping,
    playNext,
    startPlayback,
    trimEnd,
    trimStart,
  ]);

  useLayoutEffect(() => {
    const shouldPlay = requestedId.current === selectedId || autoplay.current;
    requestedId.current = null;
    if (!filePath) return;
    audio.src = convertFileSrc(filePath);
    if (shouldPlay) startPlayback();

    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    };
  }, [audio, filePath, selectedId, startPlayback]);

  const togglePlay = useCallback(() => {
    if (audio.paused) startPlayback();
    else audio.pause();
  }, [audio, startPlayback]);

  const stop = useCallback(() => {
    audio.pause();
    audio.currentTime = playbackBounds(audio, trim.current).start;
  }, [audio]);

  function toggleLoop() {
    setIsLooping(!isLooping);
    saveSetting("isLooping", !isLooping);
  }

  function toggleAutoAdvance() {
    setIsAutoAdvance(!isAutoAdvance);
    saveSetting("isAutoAdvance", !isAutoAdvance);
  }

  function toggleAutoplay() {
    setIsAutoplay(!isAutoplay);
    saveSetting("isAutoplay", !isAutoplay);
  }

  return {
    isPlaying,
    isLooping,
    isAutoAdvance,
    isAutoplay,
    togglePlay,
    stop,
    playNext,
    toggleLoop,
    toggleAutoAdvance,
    toggleAutoplay,
    setPlaybackQueue,
    audioEl: audio,
  };
}
