import { useRef, useState } from "react";
import {
  CircleX,
  Earth,
  Inbox,
  Library,
  ListFilter,
  Pencil,
  Settings,
  Trash,
  type LucideIcon,
} from "lucide-react";
import { useStore } from "@store";
import { useRecordingDropTargets } from "@hooks/useRecordingDropTargets";
import type { RecordingStatus } from "@types";

const STATUS_SCOPES: {
  kind: RecordingStatus | "map";
  label: string;
  Icon: LucideIcon;
}[] = [
  { kind: "inbox", label: "Inbox", Icon: Inbox },
  { kind: "library", label: "Library", Icon: Library },
  { kind: "map", label: "Map", Icon: Earth },
  { kind: "rejected", label: "Rejected", Icon: CircleX },
];

export function CollectionSidebar() {
  const collections = useStore((s) => s.collections);
  const scope = useStore((s) => s.scope);
  const setScope = useStore((s) => s.setScope);
  const inboxCount = useStore(
    (s) => s.recordings.filter(({ status }) => status === "inbox").length,
  );
  const createCollection = useStore((s) => s.createCollection);
  const renameCollection = useStore((s) => s.renameCollection);
  const deleteCollection = useStore((s) => s.deleteCollection);
  const dynamicCollections = useStore((s) => s.dynamicCollections);
  const openDynamicCollection = useStore((s) => s.openDynamicCollection);
  const renameDynamicCollection = useStore((s) => s.renameDynamicCollection);
  const deleteDynamicCollection = useStore((s) => s.deleteDynamicCollection);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const addRecordingsToCollection = useStore(
    (s) => s.addRecordingsToCollection,
  );
  const { dragOverId, getDropProps } = useRecordingDropTargets(
    addRecordingsToCollection,
  );

  const selectedCollectionId = scope.kind === "collection" ? scope.id : null;
  const selectedDynamicId = scope.kind === "dynamic" ? scope.id : null;

  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const [renaming, setRenaming] = useState<{
    id: number;
    dynamic: boolean;
  } | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  function startCreating() {
    setDraft("");
    setCreating(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function commit() {
    const name = draft.trim();
    setCreating(false);
    setDraft("");
    if (name) createCollection(name);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") commit();
    if (e.key === "Escape") {
      setCreating(false);
      setDraft("");
    }
  }

  function startRenaming(id: number, dynamic: boolean, currentName: string) {
    setRenaming({ id, dynamic });
    setRenameDraft(currentName);
  }

  function commitRename() {
    const name = renameDraft.trim();
    const target = renaming;
    setRenaming(null);
    setRenameDraft("");
    if (!target || !name) return;
    if (target.dynamic) renameDynamicCollection(target.id, name);
    else renameCollection(target.id, name);
  }

  function handleRenameKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") commitRename();
    if (e.key === "Escape") {
      setRenaming(null);
      setRenameDraft("");
    }
  }

  const renameInput = (
    <input
      autoFocus
      autoCorrect="off"
      value={renameDraft}
      onChange={(e) => setRenameDraft(e.target.value)}
      onBlur={commitRename}
      onKeyDown={handleRenameKeyDown}
      className="flex-1 min-w-0 px-4 py-2 text-sm bg-transparent text-white focus:outline-none"
    />
  );

  return (
    <aside className="w-52 shrink-0 border-r border-zinc-800 flex flex-col h-full">
      <div className="border-b border-zinc-800 py-1">
        {STATUS_SCOPES.map(({ kind, label, Icon }) => (
          <button
            key={kind}
            onClick={() => setScope({ kind })}
            className={`flex w-full items-center gap-2 px-4 py-2 text-left text-sm ${
              scope.kind === kind
                ? "bg-zinc-700 text-white"
                : "text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            <Icon size={14} strokeWidth={1.75} className="shrink-0" />
            <span className="flex-1 truncate">{label}</span>
            {kind === "inbox" && inboxCount > 0 && (
              <span className="text-xs tabular-nums text-zinc-400">
                {inboxCount}
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="px-4 py-3 flex items-center justify-between border-b border-zinc-800">
        <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
          Collections
        </span>
        <button
          onClick={startCreating}
          className="text-zinc-400 hover:text-white text-lg leading-none"
          title="New collection"
        >
          +
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto">
        {collections.map((c) => (
          <div
            key={c.id}
            {...getDropProps(c.id)}
            className={`group flex items-center transition-colors ${
              dragOverId === c.id
                ? "bg-zinc-600 ring-1 ring-inset ring-zinc-500"
                : selectedCollectionId === c.id
                  ? "bg-zinc-700"
                  : "hover:bg-zinc-800"
            }`}
          >
            {renaming?.id === c.id && !renaming.dynamic ? (
              renameInput
            ) : (
              <>
                <button
                  onClick={() => setScope({ kind: "collection", id: c.id })}
                  className={`flex-1 text-left px-4 py-2 text-sm truncate min-w-0 ${
                    selectedCollectionId === c.id
                      ? "text-white"
                      : "text-zinc-300"
                  }`}
                >
                  {c.name}
                </button>
                <div className="shrink-0 flex items-center gap-1 pr-2 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      startRenaming(c.id, false, c.name);
                    }}
                    className="text-zinc-500 hover:text-zinc-200 p-0.5"
                    title="Rename collection"
                  >
                    <Pencil size={12} strokeWidth={1.5} />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteCollection(c.id);
                    }}
                    className="text-zinc-500 hover:text-red-400 p-0.5"
                    title="Delete collection"
                  >
                    <Trash size={12} strokeWidth={1.5} />
                  </button>
                </div>
              </>
            )}
          </div>
        ))}

        {creating && (
          <input
            ref={inputRef}
            autoCorrect="off"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={handleKeyDown}
            placeholder="Collection name"
            className="w-full px-4 py-2 text-sm bg-zinc-800 text-white placeholder-zinc-600 focus:outline-none"
          />
        )}

        {/* Not drop targets, because their recordings come from the view. */}
        {dynamicCollections.map((c) => (
          <div
            key={c.id}
            className={`group flex items-center transition-colors ${
              selectedDynamicId === c.id ? "bg-zinc-700" : "hover:bg-zinc-800"
            }`}
          >
            {renaming?.id === c.id && renaming.dynamic ? (
              renameInput
            ) : (
              <>
                <button
                  onClick={() => openDynamicCollection(c.id)}
                  className={`flex-1 flex items-center gap-2 text-left px-4 py-2 text-sm min-w-0 ${
                    selectedDynamicId === c.id ? "text-white" : "text-zinc-300"
                  }`}
                >
                  <ListFilter
                    size={14}
                    strokeWidth={1.75}
                    className="shrink-0 text-zinc-500"
                  />
                  <span className="truncate">{c.name}</span>
                </button>
                <div className="shrink-0 flex items-center gap-1 pr-2 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      startRenaming(c.id, true, c.name);
                    }}
                    className="text-zinc-500 hover:text-zinc-200 p-0.5"
                    title="Rename collection"
                  >
                    <Pencil size={12} strokeWidth={1.5} />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteDynamicCollection(c.id);
                    }}
                    className="text-zinc-500 hover:text-red-400 p-0.5"
                    title="Delete collection"
                  >
                    <Trash size={12} strokeWidth={1.5} />
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      </nav>
      <div className="border-t border-zinc-800 px-2 py-2">
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-white"
          title="Settings (⌘, or Ctrl+,)"
        >
          <Settings size={14} strokeWidth={1.75} />
          Settings
        </button>
      </div>
    </aside>
  );
}
