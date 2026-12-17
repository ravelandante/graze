import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ColumnVisibilityMenu } from "./ColumnVisibilityMenu";
import { FilterMenu } from "./filters/FilterMenu";
import { SaveViewControls } from "./filters/SaveViewControls";
import type {
  Recording,
  RecordingColumn,
  RecordingColumnVisibility,
} from "@types";
import { RecordingTableView } from "./RecordingTableView";
import { ImportDialog } from "./ImportDialog";
import { EmptyRejectedButton } from "./EmptyRejectedButton";
import { OrganiseFilesButton } from "./OrganiseFilesButton";
import { loadSetting, saveSetting } from "@lib/settings";
import { FILTER_COLUMNS } from "@lib/filterColumns";
import { useStore } from "@store";

interface Props {
  // Before filters, so the filter menu can list the values in use.
  scopeRecordings: Recording[];
  visibleRecordings: Recording[];
  hasSearchQuery: boolean;
  onDisplayedIdsChange: (ids: number[]) => void;
}

const TABLE_COLUMNS = FILTER_COLUMNS.filter((c) => c.tableColumn).map((c) => ({
  // Table columns are always recording fields.
  id: c.id as RecordingColumn,
  label: c.label,
}));

export function RecordingList({
  scopeRecordings,
  visibleRecordings,
  hasSearchQuery,
  onDisplayedIdsChange,
}: Props) {
  const searchQuery = useStore((s) => s.searchQuery);
  const setSearchQuery = useStore((s) => s.setSearchQuery);
  const isRejected = useStore((s) => s.scope.kind === "rejected");
  const isInbox = useStore((s) => s.scope.kind === "inbox");
  const hasAnyRecordings = useStore((s) => s.recordings.length > 0);
  const hasInboxRecordings = useStore((s) =>
    s.recordings.some(({ status }) => status === "inbox"),
  );
  const setStatus = useStore((s) => s.setStatus);
  const [isPickingSource, setIsPickingSource] = useState(false);
  const [importSource, setImportSource] = useState<string>();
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
      // Saved visibility predates later columns, which start hidden too.
      ({
        channels: false,
        format: false,
        bitDepth: false,
        sampleRate: false,
        importedAt: false,
        region: false,
        country: false,
        continent: false,
        ...loadSetting("tableColumnVisibility", {}),
      }),
    );

  function handleColumnVisibilityChange(next: RecordingColumnVisibility) {
    setColumnVisibility(next);
    saveSetting("tableColumnVisibility", next);
  }

  async function handleImport() {
    setIsPickingSource(true);
    try {
      const source = await open({
        directory: true,
        title: "Import recordings",
      });
      if (typeof source === "string") setImportSource(source);
    } catch (error) {
      setStatus(`Could not open the import folder picker. ${String(error)}`);
    } finally {
      setIsPickingSource(false);
    }
  }

  const importAction = (
    <button
      type="button"
      disabled={isPickingSource || Boolean(importSource)}
      onClick={() => void handleImport()}
      className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-300 enabled:hover:bg-zinc-700 enabled:hover:text-white disabled:opacity-50"
    >
      Import…
    </button>
  );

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
        <FilterMenu scopeRecordings={scopeRecordings} />
        <div className="ml-auto flex items-center gap-1">
          <SaveViewControls />
          {isRejected && <EmptyRejectedButton />}
          {((isLibrary && hasAnyRecordings) ||
            (isInbox && hasInboxRecordings)) &&
            importAction}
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
        emptyInboxAction={importAction}
        isInboxEmpty={isInbox && !hasInboxRecordings}
        columnVisibility={columnVisibility}
        onColumnVisibilityChange={handleColumnVisibilityChange}
        onDisplayedIdsChange={onDisplayedIdsChange}
      />
      {importSource && (
        <ImportDialog
          source={importSource}
          onClose={() => setImportSource(undefined)}
        />
      )}
    </div>
  );
}
