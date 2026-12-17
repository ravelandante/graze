import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Modal } from "@components/common/Modal";
import { LEVEL_MATCH_TARGET } from "@lib/levelMatch";
import { loadSetting, loadTrimFadeMs, saveSetting } from "@lib/settings";
import { TRASH_NAME } from "@lib/paths";
import { useStore } from "@store";
import { ImportDestinationSetting } from "./ImportDestinationSetting";
import { LibraryFolderList } from "./LibraryFolderList";
import { OrganiseTemplateSetting } from "./OrganiseTemplateSetting";
import { OutputDeviceSetting } from "./OutputDeviceSetting";
import { TitlePatternSetting } from "./TitlePatternSetting";

const SECTIONS = [
  { id: "library", label: "Library" },
  { id: "ingest", label: "Ingest and Organise" },
  { id: "editing", label: "Editing" },
  { id: "playback", label: "Playback" },
  { id: "map", label: "Map" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

function LibrarySection() {
  const folders = useStore((s) => s.libraryFolders);
  const offlineLibraryPaths = useStore((s) => s.offlineLibraryPaths);
  const addLibraryFolder = useStore((s) => s.addLibraryFolder);
  const removeLibraryFolder = useStore((s) => s.removeLibraryFolder);
  const setDefaultLibraryFolder = useStore((s) => s.setDefaultLibraryFolder);
  const relocateLibraryFolder = useStore((s) => s.relocateLibraryFolder);

  const idOf = (path: string) => folders.find((f) => f.path === path)?.id;

  async function handleAdd() {
    const picked = await open({
      directory: true,
      multiple: true,
      canCreateDirectories: true,
    });
    if (!picked) return;
    for (const path of Array.isArray(picked) ? picked : [picked]) {
      await addLibraryFolder(path);
    }
  }

  async function handleRelocate(path: string) {
    const id = idOf(path);
    const picked = await open({ directory: true, defaultPath: path });
    if (id === undefined || typeof picked !== "string" || picked === path)
      return;
    await relocateLibraryFolder(id, picked);
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-white">Library folders</h3>
        <p className="text-xs text-zinc-500">
          Every recording inside these folders is part of the library. Removing
          a folder takes its recordings out of Graze but leaves the files on
          disk. Use relocate when you have moved a folder, so its recordings
          keep their tags and collections.
        </p>
      </div>
      <LibraryFolderList
        folders={folders.map((folder) => ({
          ...folder,
          offline: offlineLibraryPaths.has(folder.path),
        }))}
        canRemove={folders.length > 1}
        onAdd={handleAdd}
        onRemove={(path) => {
          const id = idOf(path);
          if (id !== undefined) void removeLibraryFolder(id);
        }}
        onSetDefault={(path) => {
          const id = idOf(path);
          if (id !== undefined) void setDefaultLibraryFolder(id);
        }}
        onRelocate={handleRelocate}
      />
    </div>
  );
}

function EditingSection() {
  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4">
          <label
            htmlFor="trim-fade-ms"
            className="text-sm font-semibold text-white"
          >
            Trim fade length (ms)
          </label>
          <input
            id="trim-fade-ms"
            type="number"
            min={0}
            step={1}
            required
            defaultValue={loadTrimFadeMs()}
            aria-describedby="trim-fade-description"
            className="w-24 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-right text-sm text-white"
            onChange={({ currentTarget }) => {
              const value = currentTarget.valueAsNumber;
              if (currentTarget.validity.valid && Number.isSafeInteger(value)) {
                saveSetting("trimFadeMs", value);
              }
            }}
            onBlur={({ currentTarget }) => {
              currentTarget.value = String(loadTrimFadeMs());
            }}
          />
        </div>
        <p id="trim-fade-description" className="text-xs text-zinc-500">
          Applied to both ends of a committed trim. Set to 0 to turn fades off.
        </p>
      </div>
      <div className="space-y-1">
        <label className="flex items-center justify-between gap-4 text-sm font-semibold text-white">
          Keep untrimmed originals
          <input
            type="checkbox"
            defaultChecked={loadSetting("keepTrimOriginals", false)}
            aria-describedby="trim-originals-description"
            onChange={({ currentTarget }) =>
              saveSetting("keepTrimOriginals", currentTarget.checked)
            }
          />
        </label>
        <p id="trim-originals-description" className="text-xs text-zinc-500">
          Save the original in the library folder’s Originals folder. When off,
          move it to the {TRASH_NAME}.
        </p>
      </div>
    </div>
  );
}

function PlaybackSection() {
  const target = useStore((s) => s.levelMatchTarget);
  const setTarget = useStore((s) => s.setLevelMatchTarget);
  const { min, max } = LEVEL_MATCH_TARGET;

  return (
    <div className="space-y-5">
      <OutputDeviceSetting />
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4">
          <label
            htmlFor="level-match-target"
            className="text-sm font-semibold text-white"
          >
            Level match target (LUFS)
          </label>
          <input
            id="level-match-target"
            type="number"
            min={min}
            max={max}
            step={1}
            required
            defaultValue={target}
            aria-describedby="level-match-target-description"
            className="w-24 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-right text-sm text-white"
            onChange={({ currentTarget }) => {
              if (currentTarget.validity.valid) {
                setTarget(currentTarget.valueAsNumber);
              }
            }}
            onBlur={({ currentTarget }) => {
              currentTarget.value = String(
                useStore.getState().levelMatchTarget,
              );
            }}
          />
        </div>
        <p
          id="level-match-target-description"
          className="text-xs text-zinc-500"
        >
          With Level match on, each recording plays at this loudness, from {min}{" "}
          to {max}. Boosts stop at +12 dB and a limiter keeps peaks from
          clipping. Files are never changed.
        </p>
      </div>
    </div>
  );
}

function MapSection() {
  const detailedMaps = useStore((s) => s.detailedMaps);
  const setDetailedMaps = useStore((s) => s.setDetailedMaps);

  return (
    <div className="space-y-1">
      <label className="flex items-center justify-between gap-4 text-sm font-semibold text-white">
        Detailed maps online
        <input
          type="checkbox"
          checked={detailedMaps}
          aria-describedby="detailed-maps-description"
          onChange={({ currentTarget }) =>
            setDetailedMaps(currentTarget.checked)
          }
        />
      </label>
      <p id="detailed-maps-description" className="text-xs text-zinc-500">
        Show towns and streets when zoomed in, using map tiles downloaded from
        OpenFreeMap. When off, or without a connection, the map uses only the
        world map built into Graze.
      </p>
    </div>
  );
}

export function SettingsModal() {
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const [section, setSection] = useState<SectionId>("library");

  return (
    <Modal title="Settings" wide onClose={() => setSettingsOpen(false)}>
      <div className="flex h-full">
        <nav className="w-44 shrink-0 border-r border-zinc-800 p-2 space-y-0.5">
          {SECTIONS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={`w-full rounded px-3 py-1.5 text-left text-sm ${
                section === id
                  ? "bg-zinc-800 text-white"
                  : "text-zinc-400 hover:bg-zinc-800/60 hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="flex-1 min-w-0 overflow-y-auto p-5">
          {section === "library" ? (
            <LibrarySection />
          ) : section === "ingest" ? (
            <div className="space-y-5">
              <ImportDestinationSetting />
              <OrganiseTemplateSetting />
              <TitlePatternSetting />
            </div>
          ) : section === "editing" ? (
            <EditingSection />
          ) : section === "playback" ? (
            <PlaybackSection />
          ) : (
            <MapSection />
          )}
        </div>
      </div>
    </Modal>
  );
}
