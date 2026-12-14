import { ListFilterPlus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useStore } from "@store";
import type { Recording } from "@types";
import {
  describeFilter,
  isFilterActive,
  getColumnConfig,
  newFilter,
  type ColumnFilter,
  type FilterColumn,
} from "@lib/filterColumns";
import { MENU_PANEL } from "@components/common/menu";
import { FilterRootView } from "./FilterRootView";
import { FilterCollectionView } from "./FilterCollectionView";
import { FilterColumnView } from "./FilterColumnView";

type FilterView =
  | { kind: "root" }
  | { kind: "collection" }
  | { kind: "column"; column: FilterColumn };

export function FilterMenu({
  scopeRecordings,
}: {
  scopeRecordings: Recording[];
}) {
  const collections = useStore((s) => s.collections);
  const filterCollectionIds = useStore((s) => s.filterCollectionIds);
  const setFilterCollectionIds = useStore((s) => s.setFilterCollectionIds);
  const columnFilters = useStore((s) => s.columnFilters);
  const setColumnFilters = useStore((s) => s.setColumnFilters);
  const clearAllFilters = useStore((s) => s.clearAllFilters);

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<FilterView>({ kind: "root" });
  const [draft, setDraft] = useState<ColumnFilter | null>(null);

  const collectionCount = filterCollectionIds.size;
  // Spelled out because a recording in any one of them is kept.
  const collectionNames = collections
    .filter((c) => filterCollectionIds.has(c.id))
    .map((c) => c.name)
    .join(", ");
  const collectionChipLabel =
    collectionCount === 0
      ? null
      : `${collectionCount === 1 ? "In" : "In any of"} ${collectionNames}`;

  const hasAnyFilter = collectionCount > 0 || columnFilters.length > 0;

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (view.kind !== "root") setView({ kind: "root" });
        else setOpen(false);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, view]);

  function handleOpenToggle() {
    if (open) {
      setOpen(false);
      setView({ kind: "root" });
    } else {
      setOpen(true);
    }
  }

  function handleClose() {
    setOpen(false);
    setView({ kind: "root" });
  }

  function toggleCollection(id: number) {
    const next = new Set(filterCollectionIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFilterCollectionIds(next);
  }

  function getFilter(column: FilterColumn) {
    return columnFilters.find((f) => f.column === column);
  }

  function commitDraft(next: ColumnFilter) {
    setDraft(next);
    const exists = columnFilters.some((f) => f.column === next.column);
    if (isFilterActive(next)) {
      setColumnFilters(
        exists
          ? columnFilters.map((f) => (f.column === next.column ? next : f))
          : [...columnFilters, next],
      );
    } else if (exists) {
      setColumnFilters(columnFilters.filter((f) => f.column !== next.column));
    }
  }

  function removeFilter(column: FilterColumn) {
    setColumnFilters(columnFilters.filter((f) => f.column !== column));
    if (view.kind === "column" && view.column === column) handleClose();
  }

  function openColumn(column: FilterColumn) {
    // A flag has nothing to edit, so picking it toggles it.
    if (getColumnConfig(column)?.type === "flag") {
      if (getFilter(column)) removeFilter(column);
      else setColumnFilters([...columnFilters, newFilter(column)]);
      return;
    }
    setDraft(getFilter(column) ?? newFilter(column));
    setView({ kind: "column", column });
  }

  function editChip(column: FilterColumn) {
    if (getColumnConfig(column)?.type === "flag") return;
    setOpen(true);
    setDraft(getFilter(column) ?? newFilter(column));
    setView({ kind: "column", column });
  }

  return (
    <div className="relative flex items-center gap-1 flex-wrap">
      <button
        onClick={handleOpenToggle}
        className={`p-1 rounded ${open ? "text-zinc-300" : "text-zinc-600 hover:text-zinc-400"}`}
        title="Add filter"
      >
        <ListFilterPlus size={14} strokeWidth={1.5} />
      </button>

      {collectionChipLabel && (
        <span className="relative z-30 flex items-center gap-1 text-xs bg-zinc-700 text-zinc-300 rounded px-1.5 py-0.5">
          <button
            onClick={() => {
              setOpen(true);
              setView({ kind: "collection" });
            }}
            className="hover:text-white"
          >
            {collectionChipLabel}
          </button>
          <button
            onClick={() => setFilterCollectionIds(new Set())}
            className="text-zinc-500 hover:text-zinc-200"
            title="Clear filter"
          >
            <X size={10} strokeWidth={2} />
          </button>
        </span>
      )}

      {columnFilters.map((f) => (
        <span
          key={f.column}
          className="relative z-30 flex items-center gap-1 text-xs bg-zinc-700 text-zinc-300 rounded px-1.5 py-0.5"
        >
          <button
            onClick={() => editChip(f.column)}
            className="hover:text-white"
          >
            {describeFilter(f)}
          </button>
          <button
            onClick={() => removeFilter(f.column)}
            className="text-zinc-500 hover:text-zinc-200"
            title="Remove filter"
          >
            <X size={10} strokeWidth={2} />
          </button>
        </span>
      ))}

      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={handleClose} />
          <div
            role="menu"
            className={`${MENU_PANEL} absolute left-0 top-full mt-1 z-50 max-h-[60vh] min-w-52 overflow-y-auto`}
          >
            {view.kind === "root" && (
              <FilterRootView
                filteredColumns={new Set(columnFilters.map((f) => f.column))}
                collectionActive={collectionCount > 0}
                hasAnyFilter={hasAnyFilter}
                onPickCollection={() => setView({ kind: "collection" })}
                onPickColumn={openColumn}
                onClearAll={() => {
                  clearAllFilters();
                  handleClose();
                }}
              />
            )}

            {view.kind === "collection" && (
              <FilterCollectionView
                collections={collections}
                selectedIds={filterCollectionIds}
                onBack={() => setView({ kind: "root" })}
                onToggle={toggleCollection}
              />
            )}

            {view.kind === "column" && (
              <FilterColumnView
                key={view.column}
                filter={draft ?? newFilter(view.column)}
                scopeRecordings={scopeRecordings}
                onBack={() => setView({ kind: "root" })}
                onChange={commitDraft}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
