import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  createLevelChain,
  levelMatchGainDb,
  type LevelChain,
} from "@lib/levelMatch";
import { engine, isNativePlayback, player } from "@lib/nativePlayback";
import { loadSetting, saveSetting } from "@lib/settings";
import { useStore } from "@store";

export function useAudioPlayer() {
  const selected = useStore((state) =>
    state.recordings.find(
      (recording) => recording.id === state.selectedRecordingId,
    ),
  );
  const filePath =
    selected?.presence === "present" ? selected.filePath : undefined;
  const selectedId = selected?.id;
  const fileVersion = selected?.fileVersion;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  audioRef.current ??= Object.assign(new Audio(), {
    // Web Audio receives silence from a cross-origin element unless it is fetched with CORS.
    crossOrigin: "anonymous",
  });
  const audio = audioRef.current;
  const [isPlaying, setIsPlaying] = useState(false);
  const isPlayingRef = useRef(false);
  useLayoutEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);
  const [isLooping, setIsLooping] = useState(() =>
    loadSetting("isLooping", false),
  );
  const isInbox = useStore((state) => state.scope.kind === "inbox");
  const [isLibraryAutoplay, setIsLibraryAutoplay] = useState(() =>
    loadSetting("isAutoplay", true),
  );
  // Triage plays each selection by default, separately from the Library.
  const [isInboxAutoplay, setIsInboxAutoplay] = useState(() =>
    loadSetting("isInboxAutoplay", true),
  );
  const isAutoplay = isInbox ? isInboxAutoplay : isLibraryAutoplay;
  const [isLevelMatching, setIsLevelMatching] = useState(() =>
    loadSetting("isLevelMatching", true),
  );
  const levelMatchTarget = useStore((state) => state.levelMatchTarget);
  const levelGainDb = selected
    ? levelMatchGainDb(selected, levelMatchTarget)
    : null;
  // Until a recording is measured it plays at unity gain, still through the limiter.
  const playbackGainDb = isLevelMatching ? (levelGainDb ?? 0) : null;
  const playbackGain = useRef(playbackGainDb);
  const level = useRef<LevelChain | null>(null);
  const levelContext = useRef<Promise<AudioContext | null> | null>(null);

  const queue = useRef<number[]>([]);
  const autoplay = useRef(isAutoplay);
  const requestedId = useRef<number | null>(null);
  const previousSource = useRef<{
    id: number | undefined;
    wasPlaying: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    autoplay.current = isAutoplay;
  }, [isAutoplay]);

  const setPlaybackQueue = useCallback((ids: number[]) => {
    queue.current = ids;
  }, []);

  useLayoutEffect(() => {
    playbackGain.current = playbackGainDb;
    if (isNativePlayback) void engine.setGain(playbackGainDb);
    else level.current?.setGain(playbackGainDb);
  }, [playbackGainDb]);

  // An element routed into a suspended context is silent, so routing waits until the
  // context runs. Until then, or if it never does, playback stays at the true level.
  const connectLevelChain = useCallback(() => {
    levelContext.current ??= (async () => {
      try {
        const context = new AudioContext();
        await context.resume();
        if (context.state !== "running") {
          void context.close();
          return null;
        }
        const chain = await createLevelChain(context, playbackGain.current);
        context.createMediaElementSource(audio).connect(chain.input);
        chain.setGain(playbackGain.current);
        level.current = chain;
        return context;
      } catch (error) {
        console.warn("Could not route playback for level matching:", error);
        return null;
      }
    })().then((context) => {
      if (!context) levelContext.current = null;
      return context;
    });
    void levelContext.current.then((context) =>
      context?.resume().catch(() => undefined),
    );
  }, [audio]);

  const startPlayback = useCallback(() => {
    if (!audio.getAttribute("src")) return;
    connectLevelChain();
    // Changing tracks or stopping can interrupt a pending play request.
    void audio.play().catch(() => undefined);
  }, [audio, connectLevelChain]);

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
    if (isNativePlayback) void engine.setLoop(isLooping);
    else audio.loop = isLooping;
  }, [audio, isLooping]);

  useLayoutEffect(() => {
    if (!isNativePlayback) return;
    const unlisten = engine.onState((event) => {
      setIsPlaying(event.state === "playing");
      if (event.state === "error") console.warn(event.message);
    });
    return () => void unlisten.then((stop) => stop());
  }, []);

  useLayoutEffect(() => {
    if (isNativePlayback) return;
    function handlePause() {
      setIsPlaying(false);
    }

    const handlers = {
      playing: () => setIsPlaying(true),
      pause: handlePause,
      ended: handlePause,
      error: handlePause,
      emptied: handlePause,
    };
    for (const [event, handler] of Object.entries(handlers)) {
      audio.addEventListener(event, handler);
    }
    return () => {
      for (const [event, handler] of Object.entries(handlers)) {
        audio.removeEventListener(event, handler);
      }
    };
  }, [audio]);

  useLayoutEffect(() => {
    const previous = previousSource.current;
    const shouldPlay =
      requestedId.current === selectedId ||
      (previous && previous.id === selectedId
        ? previous.wasPlaying
        : autoplay.current);
    requestedId.current = null;
    previousSource.current = null;
    if (isNativePlayback) {
      if (!filePath || !fileVersion) {
        void engine.pause();
        return;
      }
      // The engine stops the previous recording itself, and keeps its output
      // running when the next one plays straight away.
      void engine
        .load(filePath, fileVersion, shouldPlay)
        .catch((error) => console.warn("Could not play:", error));
      return () => {
        previousSource.current = {
          id: selectedId,
          wasPlaying: isPlayingRef.current,
        };
      };
    }
    if (!filePath) return;
    const url = convertFileSrc(filePath);
    audio.src = fileVersion
      ? `${url}?version=${encodeURIComponent(fileVersion)}`
      : url;
    if (shouldPlay) startPlayback();

    return () => {
      previousSource.current = {
        id: selectedId,
        wasPlaying: !audio.paused,
      };
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    };
  }, [audio, filePath, fileVersion, selectedId, startPlayback]);

  const togglePlay = useCallback(() => {
    if (isNativePlayback)
      void (isPlayingRef.current ? engine.pause() : player.play());
    else if (audio.paused) startPlayback();
    else audio.pause();
  }, [audio, startPlayback]);

  const stop = useCallback(() => {
    if (isNativePlayback) {
      void engine.pause();
      void player.seek(0);
      return;
    }
    audio.pause();
    audio.currentTime = 0;
  }, [audio]);

  function toggleLoop() {
    setIsLooping(!isLooping);
    saveSetting("isLooping", !isLooping);
  }

  function toggleLevelMatch() {
    setIsLevelMatching(!isLevelMatching);
    saveSetting("isLevelMatching", !isLevelMatching);
  }

  function toggleAutoplay() {
    if (isInbox) {
      setIsInboxAutoplay(!isInboxAutoplay);
      saveSetting("isInboxAutoplay", !isInboxAutoplay);
    } else {
      setIsLibraryAutoplay(!isLibraryAutoplay);
      saveSetting("isAutoplay", !isLibraryAutoplay);
    }
  }

  return {
    selected,
    isPlaying,
    isLooping,
    isAutoplay,
    isLevelMatching,
    levelGainDb,
    playbackGainDb,
    togglePlay,
    stop,
    playNext,
    toggleLoop,
    toggleAutoplay,
    toggleLevelMatch,
    setPlaybackQueue,
    audioEl: audio,
  };
}
