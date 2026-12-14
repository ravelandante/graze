import { useState } from "react";
import { useStore } from "@store";
import { currentView, viewsEqual } from "@lib/dynamicCollections";

const BUTTON =
  "rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700 hover:text-white whitespace-nowrap";

export function SaveViewControls() {
  const scope = useStore((s) => s.scope);
  const searchQuery = useStore((s) => s.searchQuery);
  const columnFilters = useStore((s) => s.columnFilters);
  const filterCollectionIds = useStore((s) => s.filterCollectionIds);
  const dynamicCollections = useStore((s) => s.dynamicCollections);
  const saveDynamicCollection = useStore((s) => s.saveDynamicCollection);
  const updateDynamicCollection = useStore((s) => s.updateDynamicCollection);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");

  const view = currentView({ searchQuery, columnFilters, filterCollectionIds });
  const isEmpty =
    !view.search &&
    view.columnFilters.length === 0 &&
    view.collectionIds.length === 0;
  const open =
    scope.kind === "dynamic"
      ? dynamicCollections.find((c) => c.id === scope.id)
      : undefined;
  const changed = open !== undefined && !viewsEqual(view, open.view);

  function commit() {
    const trimmed = name.trim();
    setNaming(false);
    setName("");
    if (trimmed) void saveDynamicCollection(trimmed);
  }

  if (naming) {
    return (
      <input
        autoFocus
        autoCorrect="off"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") {
            setNaming(false);
            setName("");
          }
        }}
        placeholder="Collection name"
        className="w-40 min-w-0 bg-zinc-800 text-xs text-white placeholder-zinc-500 px-2 py-1 rounded focus:outline-none focus:ring-1 focus:ring-zinc-500"
      />
    );
  }

  if (open) {
    if (!changed) return null;
    return (
      <>
        <button
          type="button"
          onClick={() => void updateDynamicCollection(open.id)}
          className={BUTTON}
        >
          Update collection
        </button>
        <button
          type="button"
          onClick={() => setNaming(true)}
          className={BUTTON}
        >
          Save as new
        </button>
      </>
    );
  }

  // Dynamic collections hold Library recordings, so only a Library view is saved.
  if (scope.kind !== "library" || isEmpty) return null;
  return (
    <button type="button" onClick={() => setNaming(true)} className={BUTTON}>
      Save as dynamic collection
    </button>
  );
}
