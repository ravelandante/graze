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
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Recording, RecordingColumnVisibility } from "@types";
import { formatTime } from "@lib/format";
import { useStore } from "@store";
import { RecordingContextMenu } from "./RecordingContextMenu";
import { useRecordingSelection } from "@hooks/useRecordingSelection";

interface Props {
  recordings: Recording[];
  columnVisibility: RecordingColumnVisibility;
  onColumnVisibilityChange: (next: RecordingColumnVisibility) => void;
}

const col = createColumnHelper<Recording>();
const ROW_HEIGHT = 33;
const OVERSCAN_ROWS = 6;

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

const columns = [
  col.accessor("title", {
    header: "Title",
    size: 200,
    minSize: 80,
    cell: (info) => {
      const value = info.getValue();
      const isMissing = info.row.original.status === "missing";
      return (
        <p
          className={`truncate ${value ? "text-white" : "text-zinc-500"} flex gap-1`}
        >
          {value ?? "No title"}
          {isMissing && (
            <span title="File missing">
              <FileExclamationPoint color="#FFC107" size={16} />
            </span>
          )}
        </p>
      );
    },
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
  columnVisibility,
  onColumnVisibilityChange,
}: Props) {
  const searchQuery = useStore((s) => s.searchQuery);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [resizingColumnId, setResizingColumnId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ firstRow: 0, rowCount: 0 });
  const hasRecordings = recordings.length > 0;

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
      e.preventDefault();
      const startX = e.clientX;

      const idx = visibleColumns.findIndex((c) => c.id === columnId);
      const thisCol = visibleColumns[idx];
      const nextCol = visibleColumns[idx + 1];
      if (!thisCol) return;

      const startThisSize = thisCol.getSize();
      const startNextSize = nextCol?.getSize() ?? 0;
      const thisMinSize = (thisCol.columnDef.minSize ?? 40) as number;
      const nextMinSize = (nextCol?.columnDef.minSize ?? 40) as number;

      setResizingColumnId(columnId);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      function onMouseMove(ev: MouseEvent) {
        const delta = ev.clientX - startX;
        const maxDelta = nextCol ? startNextSize - nextMinSize : 9999;
        const minDelta = -(startThisSize - thisMinSize);
        const clamped = Math.max(minDelta, Math.min(maxDelta, delta));
        setColumnSizing((prev) => ({
          ...prev,
          [columnId]: startThisSize + clamped,
          ...(nextCol ? { [nextCol.id]: startNextSize - clamped } : {}),
        }));
      }

      function onMouseUp() {
        document.removeEventListener("mousemove", onMouseMove);
        document.removeEventListener("mouseup", onMouseUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        setResizingColumnId(null);
      }

      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
    };
  }

  if (!hasRecordings) {
    return (
      <p className="text-zinc-500 text-sm text-center py-10 px-4">
        {searchQuery ? "No results" : "Import recordings to get started"}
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
              } ${row.original.status === "missing" ? "opacity-50" : ""}`}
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
