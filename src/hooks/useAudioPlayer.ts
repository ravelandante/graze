import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Recording } from "@types";
import { loadSetting, saveSetting } from "@lib/settings";
import { useStore } from "@store";

export function useAudioPlayer(recordings: Recording[]) {
  const selectedId = useStore((s) => s.selectedRecordingId);
  const setSelectedId = useStore((s) => s.setSelectedRecordingId);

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

  const recordingsRef = useRef(recordings);
  const isAutoAdvanceRef = useRef(isAutoAdvance);
  const isAutoplayRef = useRef(isAutoplay);
  const selectedIdRef = useRef(selectedId);
  const setSelectedIdRef = useRef(setSelectedId);
  selectedIdRef.current = selectedId;
  setSelectedIdRef.current = setSelectedId;

  // Playback follows the queue from the committed search results.
  useLayoutEffect(() => {
    recordingsRef.current = recordings;
  }, [recordings]);

  useEffect(() => {
    audio.loop = isLooping;

    function handleEnded() {
      if (!isAutoAdvanceRef.current) {
        setIsPlaying(false);
        return;
      }
      const recs = recordingsRef.current;
      const idx = recs.findIndex((r) => r.id === selectedIdRef.current);
      const next = recs[idx + 1];
      if (next) setSelectedIdRef.current(next.id);
      else setIsPlaying(false);
    }
    audio.addEventListener("ended", handleEnded);
    return () => {
      audio.removeEventListener("ended", handleEnded);
      audio.pause();
      audio.src = "";
    };
  }, [audio]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selectedId) {
      audio.pause();
      setIsPlaying(false);
      return;
    }
    const recording = recordingsRef.current.find((r) => r.id === selectedId);
    if (!recording) return;
    audio.src = convertFileSrc(recording.filePath);
    if (isAutoplayRef.current) {
      void (async () => {
        try {
          await audio.play();
          setIsPlaying(true);
        } catch {
          setIsPlaying(false);
        }
      })();
    } else {
      setIsPlaying(false);
    }
  }, [audio, selectedId]);

  const togglePlay = useCallback(() => {
    if (audio.paused) {
      void (async () => {
        await audio.play();
        setIsPlaying(true);
      })();
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [audio]);

  const stop = useCallback(() => {
    audio.pause();
    audio.currentTime = 0;
    setIsPlaying(false);
  }, [audio]);

  const playNext = useCallback(() => {
    const recs = recordingsRef.current;
    const idx = recs.findIndex((r) => r.id === selectedIdRef.current);
    const next = recs[idx + 1];
    if (next) setSelectedIdRef.current(next.id);
  }, []);

  const toggleLoop = useCallback(() => {
    setIsLooping((prev) => {
      const next = !prev;
      audio.loop = next;
      saveSetting("isLooping", next);
      return next;
    });
  }, [audio]);

  const toggleAutoAdvance = useCallback(() => {
    setIsAutoAdvance((prev) => {
      const next = !prev;
      isAutoAdvanceRef.current = next;
      saveSetting("isAutoAdvance", next);
      return next;
    });
  }, []);

  const toggleAutoplay = useCallback(() => {
    setIsAutoplay((prev) => {
      const next = !prev;
      isAutoplayRef.current = next;
      saveSetting("isAutoplay", next);
      return next;
    });
  }, []);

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
    audioEl: audio,
  };
}
