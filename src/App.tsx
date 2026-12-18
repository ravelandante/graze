import {
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  usePanelRef,
} from "react-resizable-panels";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useStore } from "./store";
import { registerWatcherListener } from "./lib/watcher";
import { filterRecordings, recordingsInScope } from "./lib/recordingViews";
import { shortcutsBlocked } from "./lib/shortcuts";
import { neighbourIds } from "./lib/neighbours";
import { engine } from "./lib/playback";
import { loadSetting } from "./lib/settings";
import { CollectionSidebar } from "@components/collections/CollectionSidebar";
import { MapBoundary, MapUnavailable } from "@components/map/MapBoundary";
import { RecordingList } from "@components/recordings/RecordingList";
import { RecordingDetail } from "@components/recordings/RecordingDetail";
import { Playbar } from "@components/player/Playbar";
import { FirstRunSetup } from "@components/setup/FirstRunSetup";
import { SettingsModal } from "@components/settings/SettingsModal";
import { useAudioPlayer } from "./hooks/useAudioPlayer";
import { useTriageKeys } from "./hooks/useTriageKeys";
import { useTrim } from "./hooks/useTrim";
import { useTrimAudition } from "./hooks/useTrimAudition";

// MapLibre is large, so it loads only when the map is first opened.
const MapView = lazy(() => import("@components/map/MapView"));

function MapViewUnavailable({
  onDisplayedIdsChange,
}: {
  onDisplayedIdsChange: (ids: number[]) => void;
}) {
  useEffect(() => {
    onDisplayedIdsChange([]);
  }, [onDisplayedIdsChange]);

  return <MapUnavailable hint="Open Library to browse recordings." />;
}

export default function App() {
  const recordings = useStore((s) => s.recordings);
  const memberships = useStore((s) => s.memberships);
  const scope = useStore((s) => s.scope);
  const filterCollectionIds = useStore((s) => s.filterCollectionIds);
  const columnFilters = useStore((s) => s.columnFilters);
  const searchQuery = useStore((s) => s.searchQuery);
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const status = useStore((s) => s.status);
  const loadAll = useStore((s) => s.loadAll);
  const preloadPeaks = useStore((s) => s.preloadPeaks);
  const selectedRecordingId = useStore((s) => s.selectedRecordingId);
  const reconcileLibrary = useStore((s) => s.reconcileLibrary);
  const checkLibraryFolders = useStore((s) => s.checkLibraryFolders);
  const reconcileWatchPaths = useStore((s) => s.reconcileWatchPaths);
  const isSettingsOpen = useStore((s) => s.isSettingsOpen);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const setStatus = useStore((s) => s.setStatus);
  const needsSetup = useStore(
    (s) => s.libraryLoaded && s.libraryFolders.length === 0,
  );
  const [startupAttempt, setStartupAttempt] = useState(0);
  const [startupError, setStartupError] = useState<string | null>(null);
  const detailPanelRef = usePanelRef();
  const tagInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    let folderCheck: number;
    async function checkFolders() {
      try {
        await checkLibraryFolders();
      } catch (error) {
        console.error("Could not check library folders:", error);
      } finally {
        if (active) folderCheck = window.setTimeout(checkFolders, 2000);
      }
    }
    async function setup() {
      try {
        const stop = await registerWatcherListener(reconcileWatchPaths);
        if (!active) {
          stop();
          return;
        }
        unlisten = stop;
        await loadAll();
        if (active) await reconcileLibrary();
        if (active) folderCheck = window.setTimeout(checkFolders, 2000);
      } catch (error) {
        if (active) setStartupError(String(error));
      }
    }
    void setup();
    return () => {
      active = false;
      window.clearTimeout(folderCheck);
      unlisten?.();
    };
  }, [
    checkLibraryFolders,
    loadAll,
    reconcileLibrary,
    reconcileWatchPaths,
    startupAttempt,
  ]);

  useEffect(() => {
    const unlisten = engine.onOutputLost(() => {
      const name = loadSetting("outputDevice", null)?.name ?? "The output";
      setStatus(`${name} disconnected. Playing through the system default.`);
    });
    return () => void unlisten.then((stop) => stop());
  }, [setStatus]);

  useEffect(() => {
    // The conventional settings shortcut on both macOS and Windows.
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "," && (e.metaKey || e.ctrlKey) && !e.altKey) {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (
        e.key.toLowerCase() === "t" &&
        !e.repeat &&
        !shortcutsBlocked(e)
      ) {
        const input = tagInputRef.current;
        if (!input) return;
        e.preventDefault();
        detailPanelRef.current?.expand();
        input.focus();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [detailPanelRef, setSettingsOpen]);

  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "graze-main",
    storage: localStorage,
  });
  const [isDetailCollapsed, setIsDetailCollapsed] = useState(false);

  const scopeRecordings = useMemo(
    () => recordingsInScope(recordings, scope, memberships),
    [recordings, memberships, scope],
  );
  const visibleRecordings = useMemo(
    () =>
      filterRecordings(
        scopeRecordings,
        memberships,
        filterCollectionIds,
        columnFilters,
        deferredSearchQuery,
      ),
    [
      scopeRecordings,
      memberships,
      filterCollectionIds,
      columnFilters,
      deferredSearchQuery,
    ],
  );

  const {
    selected: playingRecording,
    canPlay,
    playbackError,
    retryPlayback,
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
  } = useAudioPlayer();

  const trim = useTrim(playingRecording ?? null);
  const audition = useTrimAudition(
    playingRecording,
    trim.recordingKey,
    trim.region,
    isLooping,
  );
  const stopAudition = audition.stop;
  const trimmingRecordingId = useStore((s) => s.trimmingRecordingId);
  const { region, setRegion } = trim;
  const applyTrim = useCallback(
    (id: number | null) => {
      if (!region || !playingRecording || playingRecording.id !== id)
        return null;
      const state = useStore.getState();
      if (state.trimmingRecordingId !== null) return Promise.resolve(false);
      stopAudition();
      stop();
      return state
        .trimRecording(playingRecording, region.start, region.end)
        .then((applied) => {
          if (applied) setRegion(null);
          return applied;
        });
    },
    [playingRecording, region, setRegion, stop, stopAudition],
  );
  const toggleTransport = useCallback(() => {
    if (!stopAudition()) togglePlay();
  }, [stopAudition, togglePlay]);

  const displayedIds = useRef<number[]>([]);
  const preloadNeighbours = useCallback(
    (ids: number[]) => {
      const { selectedRecordingId, recordings } = useStore.getState();
      const neighbours = neighbourIds(ids, selectedRecordingId);
      void preloadPeaks(neighbours);
      void engine.preload(
        recordings.flatMap((recording) =>
          neighbours.includes(recording.id) &&
          recording.presence === "present" &&
          recording.fileVersion
            ? [{ filePath: recording.filePath, version: recording.fileVersion }]
            : [],
        ),
      );
    },
    [preloadPeaks],
  );
  const handleDisplayedIdsChange = useCallback(
    (ids: number[]) => {
      displayedIds.current = ids;
      setPlaybackQueue(ids);
      preloadNeighbours(ids);
    },
    [setPlaybackQueue, preloadNeighbours],
  );
  useEffect(() => {
    preloadNeighbours(displayedIds.current);
  }, [selectedRecordingId, preloadNeighbours]);
  const isMap = scope.kind === "map";
  const setPoint = trim.setPoint;
  const currentAudition = audition.audition;
  const setTrimPoint = useCallback(
    (edge: "start" | "end") => {
      if (trimmingRecordingId !== playingRecording?.id)
        setPoint(edge, currentAudition?.currentTime());
    },
    [currentAudition, playingRecording?.id, setPoint, trimmingRecordingId],
  );
  useTriageKeys(
    displayedIds,
    toggleTransport,
    toggleLoop,
    setTrimPoint,
    applyTrim,
  );

  if (needsSetup) return <FirstRunSetup />;

  return (
    <div className="flex flex-col h-screen bg-zinc-900 text-white overflow-hidden">
      {startupError !== null && (
        <div className="flex items-center justify-between gap-3 bg-red-950 px-4 py-2 text-sm text-red-200">
          <p role="alert" className="min-w-0 break-words">
            Could not load the library. {startupError}
          </p>
          <button
            type="button"
            className="shrink-0 rounded bg-red-900 px-3 py-1 hover:bg-red-800"
            onClick={() => {
              setStartupError(null);
              setStartupAttempt((attempt) => attempt + 1);
            }}
          >
            Retry
          </button>
        </div>
      )}
      <div className="flex flex-1 min-h-0">
        <CollectionSidebar />
        <Group
          orientation="horizontal"
          defaultLayout={defaultLayout}
          onLayoutChanged={onLayoutChanged}
          className="flex-1 min-h-0"
        >
          <Panel
            id="list"
            defaultSize={25}
            minSize={12}
            className="flex flex-col"
          >
            {isMap ? (
              <MapBoundary
                fallback={
                  <MapViewUnavailable
                    onDisplayedIdsChange={handleDisplayedIdsChange}
                  />
                }
              >
                <Suspense>
                  <MapView onDisplayedIdsChange={handleDisplayedIdsChange} />
                </Suspense>
              </MapBoundary>
            ) : (
              <RecordingList
                scopeRecordings={scopeRecordings}
                visibleRecordings={visibleRecordings}
                hasSearchQuery={deferredSearchQuery.trim().length > 0}
                onDisplayedIdsChange={handleDisplayedIdsChange}
              />
            )}
          </Panel>
          <Separator className="relative w-1 bg-zinc-800 hover:not-has-[button:hover]:bg-zinc-600 transition-colors cursor-col-resize overflow-visible">
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (isDetailCollapsed) {
                  detailPanelRef.current?.expand();
                } else {
                  detailPanelRef.current?.collapse();
                }
              }}
              className="absolute top-1/2 left-1/2 -translate-x-3/4 -translate-y-1/2 z-20 flex items-center justify-center w-4 h-6 rounded bg-zinc-800 border border-zinc-700 text-zinc-500 hover:text-zinc-300 hover:bg-zinc-700"
              title={
                isDetailCollapsed ? "Open detail panel" : "Close detail panel"
              }
            >
              {isDetailCollapsed ? (
                <ChevronLeft size={10} strokeWidth={2.5} />
              ) : (
                <ChevronRight size={10} strokeWidth={2.5} />
              )}
            </button>
          </Separator>
          <Panel
            id="main"
            collapsible
            collapsedSize={0}
            minSize={20}
            panelRef={detailPanelRef}
            onResize={(size) => setIsDetailCollapsed(size.inPixels < 1)}
            className="flex flex-col overflow-hidden"
          >
            <main className="flex-1 flex flex-col overflow-hidden">
              <RecordingDetail
                visibleRecordings={visibleRecordings}
                tagInputRef={tagInputRef}
              />
            </main>
          </Panel>
        </Group>
      </div>
      {isSettingsOpen && <SettingsModal />}
      {status && (
        <div className="fixed bottom-16 right-4 z-50 bg-zinc-800 border border-zinc-700 rounded-lg shadow-lg px-4 py-2 text-xs text-zinc-300 pointer-events-none">
          {status}
        </div>
      )}
      <Playbar
        recording={playingRecording ?? null}
        canPlay={canPlay}
        playbackError={playbackError}
        onRetryPlayback={retryPlayback}
        trim={trim}
        onSetTrimPoint={setTrimPoint}
        applyingTrim={
          trimmingRecordingId !== null &&
          trimmingRecordingId === playingRecording?.id
        }
        onApplyTrim={() => void applyTrim(playingRecording?.id ?? null)}
        trimAudition={audition}
        isPlaying={isPlaying}
        isLooping={isLooping}
        isAutoplay={isAutoplay}
        isLevelMatching={isLevelMatching}
        levelGainDb={levelGainDb}
        onTogglePlay={toggleTransport}
        onStop={() => {
          stopAudition();
          stop();
        }}
        onNext={playNext}
        onToggleLoop={toggleLoop}
        onToggleAutoplay={toggleAutoplay}
        onToggleLevelMatch={toggleLevelMatch}
      />
    </div>
  );
}
