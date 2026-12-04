import { FolderInput, FolderOpen, X } from "lucide-react";
import { sep } from "@tauri-apps/api/path";
import { folderName } from "@lib/paths";

export interface FolderRow {
  path: string;
  isDefault: boolean;
  offline?: boolean;
}

interface Props {
  folders: FolderRow[];
  disabled?: boolean;
  onAdd: () => void;
  onRemove: (path: string) => void;
  onSetDefault: (path: string) => void;
  onRelocate?: (path: string) => void;
  canRemove?: boolean;
}

export function LibraryFolderList({
  folders,
  disabled = false,
  onAdd,
  onRemove,
  onSetDefault,
  onRelocate,
  canRemove = true,
}: Props) {
  return (
    <div className="space-y-2">
      {folders.length > 0 && (
        <ul className="space-y-1">
          {folders.map(({ path, isDefault, offline }) => (
            <li
              key={path}
              className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-zinc-800 group"
            >
              <input
                type="radio"
                name="default-folder"
                checked={isDefault}
                onChange={() => onSetDefault(path)}
                disabled={disabled}
                aria-label={`Put new recordings in ${folderName(path, sep())}`}
                title="Put new recordings here"
                className="shrink-0 accent-white"
              />
              <span
                className="flex-1 min-w-0 truncate text-sm text-zinc-300"
                title={path}
              >
                {path}
              </span>
              {offline && (
                <span className="shrink-0 text-xs text-zinc-400">Offline</span>
              )}
              {isDefault && (
                <span className="shrink-0 text-xs text-zinc-500">
                  New recordings go here
                </span>
              )}
              {onRelocate && (
                <button
                  type="button"
                  onClick={() => onRelocate(path)}
                  disabled={disabled}
                  className="shrink-0 rounded p-1 text-zinc-600 opacity-0 transition-opacity hover:text-white group-hover:opacity-100 focus:opacity-100"
                  title="Relocate… (the folder was moved)"
                >
                  <FolderInput size={13} strokeWidth={1.75} />
                </button>
              )}
              <button
                type="button"
                onClick={() => onRemove(path)}
                disabled={disabled || !canRemove}
                className="shrink-0 rounded p-1 text-zinc-600 opacity-0 transition-opacity hover:text-red-400 group-hover:opacity-100 focus:opacity-100 disabled:hidden"
                title="Remove from library (files stay on disk)"
              >
                <X size={13} strokeWidth={1.75} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        onClick={onAdd}
        disabled={disabled}
        className="flex items-center gap-1.5 rounded px-2 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-50"
      >
        <FolderOpen size={13} strokeWidth={1.75} />
        Add folder…
      </button>
    </div>
  );
}
