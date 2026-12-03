import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { audioDir, join, sep } from "@tauri-apps/api/path";
import { findOverlappingFolder, folderName } from "@lib/paths";
import { useStore } from "@store";
import { LibraryFolderList } from "@components/settings/LibraryFolderList";

function findConflict(paths: string[]) {
  for (const [index, path] of paths.entries()) {
    const overlap = findOverlappingFolder(path, paths.slice(0, index), sep());
    if (overlap) {
      return `${folderName(path, sep())} overlaps ${folderName(overlap, sep())}. Library folders cannot be inside each other.`;
    }
  }
  return null;
}

export function FirstRunSetup() {
  const setUpLibrary = useStore((s) => s.setUpLibrary);
  const [paths, setPaths] = useState<string[] | null>(null);
  const [defaultPath, setDefaultPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void audioDir()
      .then((music) => join(music, "Graze"))
      .then((path) => {
        if (!active) return;
        setPaths((current) => current ?? [path]);
        setDefaultPath((current) => current ?? path);
      });
    return () => {
      active = false;
    };
  }, []);

  const folders = paths ?? [];
  const conflict = findConflict(folders);

  async function addFolder() {
    const picked = await open({
      directory: true,
      multiple: true,
      canCreateDirectories: true,
    });
    if (!picked) return;
    const added = (Array.isArray(picked) ? picked : [picked]).filter(
      (path) => !folders.includes(path),
    );
    setPaths([...folders, ...added]);
    if (!defaultPath && added.length) setDefaultPath(added[0]);
  }

  function removeFolder(path: string) {
    const remaining = folders.filter((p) => p !== path);
    setPaths(remaining);
    if (path === defaultPath) setDefaultPath(remaining[0] ?? null);
  }

  async function handleContinue() {
    if (!defaultPath) return;
    setBusy(true);
    setError(null);
    try {
      await setUpLibrary(folders, defaultPath);
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  return (
    <div className="flex h-screen items-center justify-center bg-zinc-900 text-white">
      <div className="w-full max-w-lg mx-4 space-y-6">
        <div className="space-y-1.5">
          <h1 className="text-lg font-semibold">
            Where should your library live?
          </h1>
          <p className="text-sm text-zinc-400">
            Graze keeps everything inside your library folders. Any recording
            you put in one shows up in the Inbox. Folders that do not exist yet
            are created.
          </p>
        </div>

        <section className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Library folders
          </h2>
          <LibraryFolderList
            folders={folders.map((path) => ({
              path,
              isDefault: path === defaultPath,
            }))}
            disabled={busy}
            onAdd={addFolder}
            onRemove={removeFolder}
            onSetDefault={setDefaultPath}
          />
        </section>

        {(conflict ?? error) && (
          <p role="alert" className="text-sm text-red-400">
            {conflict ?? error}
          </p>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleContinue}
            disabled={!defaultPath || conflict !== null || busy}
            className="rounded bg-white px-4 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-200 disabled:opacity-50"
          >
            {busy ? "Setting up…" : "Continue"}
          </button>
        </div>
      </div>
    </div>
  );
}
