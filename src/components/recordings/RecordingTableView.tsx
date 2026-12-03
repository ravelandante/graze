import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnSizingState,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import {
  ChevronDown,
  ChevronUp,
  ChevronsUpDown,
  FileExclamationPoint,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Recording, RecordingColumnVisibility, Scope } from "@types";
import { isFilterActive } from "@lib/filterColumns";
import { formatTime } from "@lib/format";
import { TRASH_NAME } from "@lib/paths";
import { useStore } from "@store";
import { RecordingContextMenu } from "./RecordingContextMenu";
import { useRecordingSelection } from "@hooks/useRecordingSelection";

interface Props {
  recordings: Recording[];
  hasSearchQuery: boolean;
  columnVisibility: RecordingColumnVisibility;
  onColumnVisibilityChange: (next: RecordingColumnVisibility) => void;
  onDisplayedIdsChange: (ids: number[]) => void;
}

const col = createColumnHelper<Recording>();
const ROW_HEIGHT = 33;
const OVERSCAN_ROWS = 6;

const EMPTY_SCOPE_MESSAGES: Record<Scope["kind"], string> = {
  inbox: "Nothing to triage",
  library: "No kept recordings",
  rejected: "No rejected recordings",
  collection: "This collection is empty",
};

function textCol<K extends keyof Recording>(
  key: K,
  header: string,
  size: number,
  minSize: number,
  render: (v: Recording[K]) => string,
) {
  return col.accessor(key, {
    header,
    size,
    minSize,
    cell: (info) => (
      <p className="truncate text-zinc-400">
        {render(info.getValue() as unknown as Recording[K])}
      </p>
    ),
  });
}

function numericCol<K extends keyof Recording>(
  key: K,
  header: string,
  size: number,
  minSize: number,
  render: (v: Recording[K]) => string,
) {
  return col.accessor(key, {
    header,
    size,
    minSize,
    cell: (info) => (
      <span className="tabular-nums text-zinc-400">
        {render(info.getValue() as unknown as Recording[K])}
      </span>
    ),
  });
}

function TitleCell({ recording }: { recording: Recording }) {
  const trashError = useStore((s) => s.trashErrors.get(recording.id));
  return (
    <p
      className={`truncate ${recording.title ? "text-white" : "text-zinc-500"} flex gap-1`}
    >
      {recording.title ?? "No title"}
      {recording.presence === "missing" && (
        <span title="File missing">
          <FileExclamationPoint color="#FFC107" size={16} />
        </span>
      )}
      {trashError && (
        <span title={`Could not move to the ${TRASH_NAME}: ${trashError}`}>
          <TriangleAlert color="#F87171" size={16} />
        </span>
      )}
    </p>
  );
}

const columns = [
  col.accessor("title", {
    header: "Title",
    size: 200,
    minSize: 80,
    cell: (info) => <TitleCell recording={info.row.original} />,
  }),
  textCol("fileName", "Filename", 200, 80, (v) => v),
  textCol("originator", "Device", 150, 60, (v) => v ?? "—"),
  numericCol(
    "recordedAt",
    "Recorded At",
    140,
    90,
    (v) => v?.replace("T", " ") ?? "—",
  ),
  numericCol("durationSeconds", "Duration", 70, 50, (v) =>
    v != null ? formatTime(v) : "—",
  ),
  numericCol("channels", "Ch.", 45, 40, (v) => (v != null ? String(v) : "—")),
  textCol("format", "Format", 65, 50, (v) => v?.toUpperCase() ?? "—"),
  numericCol("bitDepth", "Bit Depth", 80, 60, (v) =>
    v != null ? `${v}-bit` : "—",
  ),
  numericCol("sampleRate", "Sample Rate", 95, 70, (v) =>
    v != null ? `${v / 1000} kHz` : "—",
  ),
  numericCol("importedAt", "Imported", 90, 70, (v) => v.split("T")[0]),
];

export function RecordingTableView({
  recordings,
  hasSearchQuery,
  columnVisibility,
  onColumnVisibilityChange,
  onDisplayedIdsChange,
}: Props) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [resizingColumnId, setResizingColumnId] = useState<string | null>(null);
  const stopResizeRef = useRef<(() => void) | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ firstRow: 0, rowCount: 0 });
  const hasRecordings = recordings.length > 0;
  const isLibraryEmpty = useStore((s) => s.recordings.length === 0);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const scope = useStore((s) => s.scope);
  const isFiltered = useStore(
    (s) =>
      s.filterCollectionIds.size > 0 || s.columnFilters.some(isFilterActive),
  );

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;

    const updateViewport = () => {
      // The sticky header covers the same height it occupies above the rows.
      const firstRow = Math.floor(Math.max(0, scroller.scrollTop) / ROW_HEIGHT);
      const rowCount = Math.ceil(scroller.clientHeight / ROW_HEIGHT);
      setViewport((current) =>
        current.firstRow === firstRow && current.rowCount === rowCount
          ? current
          : { firstRow, rowCount },
      );
    };

    updateViewport();
    scroller.addEventListener("scroll", updateViewport, { passive: true });
    const observer = new ResizeObserver(updateViewport);
    observer.observe(scroller);
    return () => {
      stopResizeRef.current?.();
      scroller.removeEventListener("scroll", updateViewport);
      observer.disconnect();
    };
  }, [hasRecordings]);

  const table = useReactTable({
    data: recordings,
    columns,
    state: {
      sorting,
      columnSizing,
      columnVisibility: columnVisibility as VisibilityState,
    },
    onSortingChange: setSorting,
    onColumnSizingChange: setColumnSizing,
    onColumnVisibilityChange: (updater) => {
      const next =
        typeof updater === "function"
          ? updater(columnVisibility as VisibilityState)
          : updater;
      onColumnVisibilityChange(next as RecordingColumnVisibility);
    },
    getRowId: (recording) => String(recording.id),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });
  const rows = table.getRowModel().rows;
  const firstRow = Math.min(
    viewport.firstRow,
    Math.max(0, rows.length - viewport.rowCount),
  );
  const start = Math.max(0, firstRow - OVERSCAN_ROWS);
  const end = Math.min(
    rows.length,
    firstRow + viewport.rowCount + OVERSCAN_ROWS,
  );
  const displayedIds = useMemo(
    () => rows.map((row) => row.original.id),
    [rows],
  );
  useLayoutEffect(() => {
    onDisplayedIdsChange(displayedIds);
  }, [displayedIds, onDisplayedIdsChange]);
  const selectedRecordingId = useStore((s) => s.selectedRecordingId);
  const selectedIndex =
    selectedRecordingId === null
      ? -1
      : displayedIds.indexOf(selectedRecordingId);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || selectedIndex === -1) return;
    // Row i sits below the sticky header, which is one row tall.
    const top = selectedIndex * ROW_HEIGHT;
    const bottom = (selectedIndex + 2) * ROW_HEIGHT;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (bottom > scroller.scrollTop + scroller.clientHeight)
      scroller.scrollTop = bottom - scroller.clientHeight;
  }, [selectedIndex]);
  const {
    selectedIds,
    handleClick,
    handleMouseDown,
    handleContextMenu,
    getDragProps,
  } = useRecordingSelection(displayedIds);

  const [contextMenu, setContextMenu] = useState<{
    recordingId: number;
    targets: Set<number>;
    x: number;
    y: number;
  } | null>(null);
  const menuRecordingIds = contextMenu
    ? displayedIds.filter((id) => contextMenu.targets.has(id))
    : [];
  const showContextMenu =
    contextMenu !== null && menuRecordingIds.includes(contextMenu.recordingId);

  useEffect(() => {
    if (!showContextMenu) setContextMenu(null);
  }, [showContextMenu]);

  function onContextMenu(e: React.MouseEvent, recordingId: number) {
    const targets = handleContextMenu(e, recordingId);
    setContextMenu({ recordingId, targets, x: e.clientX, y: e.clientY });
  }

  const visibleColumns = table.getVisibleFlatColumns();
  const totalSize = visibleColumns.reduce((sum, c) => sum + c.getSize(), 0);
  const columnSpan = Math.max(1, visibleColumns.length);

  function makeResizeHandler(columnId: string) {
    return (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;

      const idx = visibleColumns.findIndex((c) => c.id === columnId);
      const thisCol = visibleColumns[idx];
      const nextCol = visibleColumns[idx + 1];
      if (!thisCol) return;

      const startThisSize = thisCol.getSize();
      const startNextSize = nextCol?.getSize() ?? 0;
      const minDelta = (thisCol.columnDef.minSize ?? 40) - startThisSize;
      const maxDelta = nextCol
        ? startNextSize - (nextCol.columnDef.minSize ?? 40)
        : 9999;
      let latestX = startX;
      let appliedDelta = 0;
      let frame: number | null = null;

      stopResizeRef.current?.();
      setResizingColumnId(columnId);
      const { style } = document.body;
      const { cursor, userSelect } = style;
      style.cursor = "col-resize";
      style.userSelect = "none";

      function applyWidth() {
        const delta = Math.max(minDelta, Math.min(maxDelta, latestX - startX));
        if (delta === appliedDelta) return;
        appliedDelta = delta;
        setColumnSizing((prev) => ({
          ...prev,
          [columnId]: startThisSize + delta,
          ...(nextCol ? { [nextCol.id]: startNextSize - delta } : {}),
        }));
      }

      function onMouseMove(ev: MouseEvent) {
        latestX = ev.clientX;
        frame ??= requestAnimationFrame(() => {
          frame = null;
          applyWidth();
        });
      }

      function stopResize() {
        if (frame !== null) cancelAnimationFrame(frame);
        document.removeEventListener("mousemove", onMouseMove);
        document.removeEventListener("mouseup", onMouseUp);
        window.removeEventListener("blur", finishResize);
        style.cursor = cursor;
        style.userSelect = userSelect;
        stopResizeRef.current = null;
        setResizingColumnId(null);
      }

      function finishResize() {
        stopResize();
        applyWidth();
      }

      function onMouseUp(ev: MouseEvent) {
        if (ev.button !== 0) return;
        latestX = ev.clientX;
        finishResize();
      }

      stopResizeRef.current = stopResize;
      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
      window.addEventListener("blur", finishResize);
    };
  }

  if (isLibraryEmpty) {
    return (
      <div className="flex flex-col items-center gap-3 py-10 px-4 text-center">
        <p className="text-zinc-500 text-sm">
          No recordings.{" "}
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="text-zinc-300 underline underline-offset-2 hover:text-white"
          >
            Add a new folder
          </button>{" "}
          or import new recordings.
        </p>
        <button
          type="button"
          disabled
          title="Coming in a later version"
          className="rounded bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 disabled:opacity-50"
        >
          Import…
        </button>
      </div>
    );
  }

  if (!hasRecordings) {
    return (
      <p className="text-zinc-500 text-sm text-center py-10 px-4">
        {hasSearchQuery
          ? "No results"
          : isFiltered
            ? "No matching recordings"
            : EMPTY_SCOPE_MESSAGES[scope.kind]}
      </p>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="flex-1 overflow-auto"
      style={{ overflowAnchor: "none" }}
    >
      <table
        aria-rowcount={rows.length + 1}
        className="text-xs border-collapse w-full"
        style={{ tableLayout: "fixed" }}
      >
        <thead className="sticky top-0 bg-zinc-900 z-10">
          {table.getHeaderGroups().map((hg) => (
            <tr
              key={hg.id}
              aria-rowindex={1}
              className="border-b border-zinc-800"
            >
              {hg.headers.map((header) => {
                const canSort = header.column.getCanSort();
                const sorted = header.column.getIsSorted();
                const isResizing = resizingColumnId === header.column.id;
                return (
                  <th
                    key={header.id}
                    className="relative text-left text-zinc-500 font-medium px-3 py-2 whitespace-nowrap overflow-hidden"
                    style={{
                      width: `${(header.getSize() / totalSize) * 100}%`,
                    }}
                  >
                    {canSort ? (
                      <button
                        onClick={header.column.getToggleSortingHandler()}
                        className="flex items-center gap-1 hover:text-zinc-300"
                      >
                        {flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                        {sorted === "asc" ? (
                          <ChevronUp size={11} strokeWidth={2} />
                        ) : sorted === "desc" ? (
                          <ChevronDown size={11} strokeWidth={2} />
                        ) : (
                          <ChevronsUpDown
                            size={11}
                            strokeWidth={1.5}
                            className="opacity-40"
                          />
                        )}
                      </button>
                    ) : (
                      flexRender(
                        header.column.columnDef.header,
                        header.getContext(),
                      )
                    )}
                    <div
                      onMouseDown={makeResizeHandler(header.column.id)}
                      className="absolute right-0 top-0 h-full w-4 cursor-col-resize select-none touch-none flex items-center justify-end pr-0.5 bg-zinc-900 group/resize"
                    >
                      <div
                        className={`h-3/4 w-px ${
                          isResizing
                            ? "bg-zinc-300"
                            : "bg-zinc-600 opacity-30 group-hover/resize:opacity-100"
                        }`}
                      />
                    </div>
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {start > 0 && (
            <tr aria-hidden="true">
              <td colSpan={columnSpan} style={{ height: start * ROW_HEIGHT }} />
            </tr>
          )}
          {rows.slice(start, end).map((row, index) => (
            <tr
              key={row.id}
              aria-rowindex={start + index + 2}
              style={{ height: ROW_HEIGHT }}
              onMouseDown={handleMouseDown}
              onClick={(e) => handleClick(e, row.original.id)}
              onContextMenu={(e) => onContextMenu(e, row.original.id)}
              {...getDragProps(row.original.id)}
              className={`border-b border-zinc-800 cursor-pointer select-none ${
                selectedIds.has(row.original.id)
                  ? "bg-zinc-700"
                  : "hover:bg-zinc-800"
              } ${row.original.presence === "missing" ? "opacity-50" : ""}`}
            >
              {row.getVisibleCells().map((cell) => (
                <td
                  key={cell.id}
                  className="px-3 whitespace-nowrap overflow-hidden"
                  style={{
                    width: `${(cell.column.getSize() / totalSize) * 100}%`,
                  }}
                >
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
          {end < rows.length && (
            <tr aria-hidden="true">
              <td
                colSpan={columnSpan}
                style={{ height: (rows.length - end) * ROW_HEIGHT }}
              />
            </tr>
          )}
        </tbody>
      </table>
      {contextMenu && showContextMenu && (
        <RecordingContextMenu
          recordingId={contextMenu.recordingId}
          recordingIds={menuRecordingIds}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
