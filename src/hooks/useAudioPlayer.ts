import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { levelMatchGainDb } from "@lib/levelMatch";
import {
  engine,
  getPlaybackState,
  player,
  usePlaybackState,
} from "@lib/playback";
import { loadSetting, saveSetting } from "@lib/settings";
import { useStore, type AppState } from "@store";
import type { Recording } from "@types";

export function useAudioPlayer() {
  const selected = useStore((state) =>
    state.recordings.find(
      (recording) => recording.id === state.selectedRecordingId,
    ),
  );
  const { isPlaying } = usePlaybackState();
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
    let loadedKey: string | null = null;
    let loadedId: number | undefined;
    function sync(state: AppState) {
      if (
        seen?.recordings === state.recordings &&
        seen.selectedRecordingId === state.selectedRecordingId
      ) {
        return;
      }
      seen = state;
      const recording = state.recordings.find(
        (row) => row.id === state.selectedRecordingId,
      );
      const playable = isPlayable(recording) ? recording : undefined;
      const key = playable
        ? JSON.stringify([playable.id, playable.filePath, playable.fileVersion])
        : null;
      if (key === loadedKey) return;
      // A reloaded recording keeps playing or paused; a new one follows Autoplay.
      const shouldPlay =
        requestedId.current === recording?.id ||
        (loadedId !== undefined && loadedId === recording?.id
          ? getPlaybackState().isPlaying
          : autoplay.current);
      requestedId.current = null;
      loadedKey = key;
      loadedId = recording?.id;
      if (!playable) {
        void engine.pause();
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
    void (getPlaybackState().isPlaying ? engine.pause() : player.play()).catch(
      (error) => console.warn("Could not play:", error),
    );
  }, []);

  const stop = useCallback(() => {
    void engine.pause();
    void player.seek(0).catch(() => undefined);
  }, []);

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
