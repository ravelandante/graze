import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Modal } from "@components/common/Modal";
import { useStore } from "@store";
import { LibraryFolderList } from "./LibraryFolderList";

const SECTIONS = [
  { id: "library", label: "Library" },
  { id: "ingest", label: "Ingest and Organise" },
  { id: "editing", label: "Editing" },
  { id: "playback", label: "Playback" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

const PLANNED: Record<Exclude<SectionId, "library">, string> = {
  ingest:
    "The ingest subfolder and the organise template come with the Ingest and Organise milestones.",
  editing:
    "Trim fade length and keeping untrimmed originals come with the Trim milestone.",
  playback: "The level match target comes with the Level match milestone.",
};

function LibrarySection() {
  const folders = useStore((s) => s.libraryFolders);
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
        folders={folders}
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
          ) : (
            <p className="text-sm text-zinc-500">{PLANNED[section]}</p>
          )}
        </div>
      </div>
    </Modal>
  );
}
