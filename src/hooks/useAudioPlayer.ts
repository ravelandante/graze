import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { levelMatchGainDb } from "@lib/levelMatch";
import { hasSameAudio } from "@lib/metadataRewrites";
import {
  engine,
  getPlaybackState,
  isRecordingLoaded,
  player,
  usePlaybackState,
} from "@lib/playback";
import { loadSetting, saveSetting } from "@lib/settings";
import { useStore, type AppState } from "@store";
import type { Recording } from "@types";

function selectedRecording(state: AppState) {
  return state.recordings.find(
    (recording) => recording.id === state.selectedRecordingId,
  );
}

export function useAudioPlayer() {
  const selected = useStore(selectedRecording);
  const playback = usePlaybackState();
  const canPlay = isRecordingLoaded(selected, playback);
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

  const queue = useRef<number[]>([]);
  const autoplay = useRef(isAutoplay);
  const requestedId = useRef<number | null>(null);

  useLayoutEffect(() => {
    autoplay.current = isAutoplay;
  }, [isAutoplay]);

  const setPlaybackQueue = useCallback((ids: number[]) => {
    queue.current = ids;
  }, []);

  useLayoutEffect(() => {
    void engine.setGain(playbackGainDb);
  }, [playbackGainDb]);

  useLayoutEffect(() => {
    void engine.setLoop(isLooping);
  }, [isLooping]);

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

  // Loading straight from the store, before React renders the selection,
  // saves the 20–40 ms that rendering takes.
  useLayoutEffect(() => {
    let seen: Pick<AppState, "recordings" | "selectedRecordingId"> | null =
      null;
    let previous: (Recording & { fileVersion: string }) | undefined;
    let previousShouldPlay = false;
    function sync(state: AppState) {
      if (
        seen?.recordings === state.recordings &&
        seen.selectedRecordingId === state.selectedRecordingId
      ) {
        return;
      }
      const firstSync = seen === null;
      seen = state;
      const recording = selectedRecording(state);
      const playable = isPlayable(recording) ? recording : undefined;
      const forcePlay =
        requestedId.current !== null && requestedId.current === recording?.id;
      requestedId.current = null;
      if (
        !firstSync &&
        previous?.id === playable?.id &&
        previous?.filePath === playable?.filePath &&
        previous?.fileVersion === playable?.fileVersion
      ) {
        return;
      }
      if (
        !firstSync &&
        previous &&
        playable &&
        previous.id === playable.id &&
        previous.filePath === playable.filePath &&
        hasSameAudio(previous.fileVersion, playable.fileVersion) &&
        engine.adoptVersion(
          playable.filePath,
          previous.fileVersion,
          playable.fileVersion,
        )
      ) {
        previous = playable;
        return;
      }
      const { isPlaying, loaded, error } = getPlaybackState();
      // A reloaded recording keeps playing or paused; a new one follows Autoplay.
      const shouldPlay =
        forcePlay ||
        (previous && previous.id === playable?.id
          ? isPlaying || (!loaded && !error && previousShouldPlay)
          : autoplay.current);
      previous = playable;
      previousShouldPlay = shouldPlay;
      if (!playable) {
        void engine
          .unload()
          .catch((error) => console.warn("Could not unload:", error));
        return;
      }
      void engine
        .load(playable.filePath, playable.fileVersion, shouldPlay)
        .catch((error) => console.warn("Could not play:", error));
    }
    sync(useStore.getState());
    return useStore.subscribe(sync);
  }, []);

  const togglePlay = useCallback(() => {
    const recording = selectedRecording(useStore.getState());
    if (!isRecordingLoaded(recording)) return;
    void (
      getPlaybackState().isPlaying ? engine.pause() : player.play(recording)
    ).catch((error) => console.warn("Could not play:", error));
  }, []);

  const stop = useCallback(() => {
    const recording = selectedRecording(useStore.getState());
    if (!isRecordingLoaded(recording)) return;
    void engine.pause();
    void player.seek(recording, 0).catch(() => undefined);
  }, []);

  function retryPlayback() {
    const recording = selectedRecording(useStore.getState());
    if (
      !isPlayable(recording) ||
      recording.id !== selected?.id ||
      recording.filePath !== selected.filePath ||
      recording.fileVersion !== selected.fileVersion ||
      !getPlaybackState().error
    ) {
      return;
    }
    void engine
      .load(recording.filePath, recording.fileVersion, autoplay.current)
      .catch((error) => console.warn("Could not retry playback:", error));
  }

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
    canPlay,
    isPlaying: canPlay && playback.isPlaying,
    playbackError: isPlayable(selected) ? playback.error : null,
    retryPlayback,
    isLooping,
    isAutoplay,
    isLevelMatching,
    levelGainDb,
    togglePlay,
    stop,
    playNext,
    toggleLoop,
    toggleAutoplay,
    toggleLevelMatch,
    setPlaybackQueue,
  };
}

function isPlayable(
  recording: Recording | undefined,
): recording is Recording & { fileVersion: string } {
  return recording?.presence === "present" && recording.fileVersion != null;
}
