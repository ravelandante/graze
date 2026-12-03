import { useEffect, useState } from "react";
import { FolderOpen, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { audioDir, join, sep } from "@tauri-apps/api/path";
import { findOverlappingFolder } from "@lib/paths";
import { useStore } from "@store";

function folderName(path: string) {
  return path.split(sep()).filter(Boolean).pop() ?? path;
}

function findConflict(paths: string[]) {
  for (const [index, path] of paths.entries()) {
    const overlap = findOverlappingFolder(path, paths.slice(0, index), sep());
    if (overlap) {
      return `${folderName(path)} overlaps ${folderName(overlap)}. Library folders cannot be inside each other.`;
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
          {folders.length > 0 && (
            <ul className="space-y-1">
              {folders.map((path) => (
                <li
                  key={path}
                  className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-zinc-800 group"
                >
                  <input
                    type="radio"
                    name="default-folder"
                    checked={path === defaultPath}
                    onChange={() => setDefaultPath(path)}
                    disabled={busy}
                    aria-label={`Put new recordings in ${folderName(path)}`}
                    title="Put new recordings here"
                    className="shrink-0 accent-white"
                  />
                  <span
                    className="flex-1 min-w-0 truncate text-sm text-zinc-300"
                    title={path}
                  >
                    {path}
                  </span>
                  {path === defaultPath && (
                    <span className="shrink-0 text-xs text-zinc-500">
                      New recordings go here
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => removeFolder(path)}
                    disabled={busy}
                    className="shrink-0 rounded p-1 text-zinc-600 opacity-0 transition-opacity hover:text-red-400 group-hover:opacity-100"
                    title="Remove"
                  >
                    <X size={13} strokeWidth={1.75} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={addFolder}
            disabled={busy}
            className="flex items-center gap-1.5 rounded px-2 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-50"
          >
            <FolderOpen size={13} strokeWidth={1.75} />
            Add folder…
          </button>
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
