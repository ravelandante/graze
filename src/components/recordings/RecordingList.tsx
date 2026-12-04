import { useState } from "react";
import { ColumnVisibilityMenu } from "./ColumnVisibilityMenu";
import { FilterMenu } from "./filters/FilterMenu";
import type { Recording, RecordingColumnVisibility } from "@types";
import { RecordingTableView } from "./RecordingTableView";
import { EmptyRejectedButton } from "./EmptyRejectedButton";
import { OrganiseFilesButton } from "./OrganiseFilesButton";
import { loadSetting, saveSetting } from "@lib/settings";
import { FILTER_COLUMNS } from "@lib/filterColumns";
import { useStore } from "@store";

interface Props {
  visibleRecordings: Recording[];
  hasSearchQuery: boolean;
  onDisplayedIdsChange: (ids: number[]) => void;
}

const TABLE_COLUMNS = FILTER_COLUMNS.filter((c) => c.tableColumn).map((c) => ({
  id: c.id,
  label: c.label,
}));

export function RecordingList({
  visibleRecordings,
  hasSearchQuery,
  onDisplayedIdsChange,
}: Props) {
  const searchQuery = useStore((s) => s.searchQuery);
  const setSearchQuery = useStore((s) => s.setSearchQuery);
  const isRejected = useStore((s) => s.scope.kind === "rejected");
  const isLibrary = useStore((s) => s.scope.kind === "library");
  const missingCount = useStore((s) =>
    s.scope.kind === "library"
      ? s.recordings.filter(
          ({ status, presence }) =>
            status === "library" && presence === "missing",
        ).length
      : 0,
  );

  const [columnVisibility, setColumnVisibility] =
    useState<RecordingColumnVisibility>(() =>
      loadSetting("tableColumnVisibility", {
        channels: false,
        format: false,
        bitDepth: false,
        sampleRate: false,
        importedAt: false,
      }),
    );

  function handleColumnVisibilityChange(next: RecordingColumnVisibility) {
    setColumnVisibility(next);
    saveSetting("tableColumnVisibility", next);
  }

  return (
    <div className="flex flex-col h-full w-full">
      <div className="px-3 py-2 border-b border-zinc-800 flex gap-2 items-center">
        <input
          type="text"
          autoCorrect="off"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search recordings…"
          className="flex-1 min-w-0 bg-zinc-800 text-sm text-white placeholder-zinc-500 px-3 py-1.5 rounded focus:outline-none focus:ring-1 focus:ring-zinc-500"
        />
      </div>
      <div className="px-3 py-1.5 border-b border-zinc-800 flex items-center gap-1">
        <FilterMenu />
        <div className="ml-auto flex items-center gap-1">
          {isRejected && <EmptyRejectedButton />}
          {isLibrary && <OrganiseFilesButton />}
          <ColumnVisibilityMenu
            columns={TABLE_COLUMNS}
            visibility={columnVisibility}
            onChange={handleColumnVisibilityChange}
          />
        </div>
      </div>
      {missingCount > 0 && (
        <p className="border-b border-amber-900/50 bg-amber-950/30 px-3 py-2 text-xs text-amber-400">
          <strong>
            {missingCount} missing{" "}
            {missingCount === 1 ? "recording" : "recordings"}.
          </strong>{" "}
          {missingCount === 1
            ? "Move the file back into a library folder to relink it, or Forget it in the detail panel."
            : "Move files back into a library folder to relink them, or Forget them in the detail panel."}
        </p>
      )}
      <RecordingTableView
        recordings={visibleRecordings}
        hasSearchQuery={hasSearchQuery}
        columnVisibility={columnVisibility}
        onColumnVisibilityChange={handleColumnVisibilityChange}
        onDisplayedIdsChange={onDisplayedIdsChange}
      />
    </div>
  );
}
