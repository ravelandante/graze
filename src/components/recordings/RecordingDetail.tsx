import { type FormEvent, type Ref, useId, useMemo, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  usePanelRef,
} from "react-resizable-panels";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useStore } from "@store";
import { catalogueDraftKey } from "@store/catalogueDrafts";
import { Modal } from "@components/common/Modal";
import LocationPin, { PIN_HEADER_HEIGHT } from "@components/map/LocationPin";
import { PERSPECTIVE_OPTIONS } from "@lib/catalogue";
import { renderTitle } from "@lib/titles";
import type { Recording, RecordingDetails } from "@types";
import { CatalogueTextField } from "./CatalogueTextField";
import { RecordingCollections } from "./RecordingCollections";
import { RecordingTags } from "./RecordingTags";

const fieldClass =
  "w-full bg-zinc-800 text-sm text-white px-3 py-2 rounded focus:outline-none focus:ring-1 focus:ring-zinc-500";
const labelClass = "block text-xs text-zinc-400 mb-1";
const metadataGrid = "grid w-full grid-cols-[max-content_minmax(0,1fr)]";

function suggestions(recordings: Recording[], field: "location" | "mic") {
  const values = recordings
    .map((recording) => recording[field])
    .filter((value): value is string => Boolean(value));
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function sharedValue<K extends keyof Recording>(
  selection: Recording[],
  field: K,
): Recording[K] | undefined {
  const value = selection[0][field];
  return selection.every((recording) => recording[field] === value)
    ? value
    : undefined;
}

function displayValue<T extends string | number>(
  value: T | null | undefined,
  format?: (value: T) => string | number | null,
) {
  if (value === undefined) return "Mixed";
  return value !== null && format ? format(value) : value;
}

function MetaRow({
  label,
  value,
}: {
  label: string;
  value: string | number | null;
}) {
  return (
    <>
      <span className="text-xs text-zinc-500 py-1.5 pr-1 border-b border-zinc-800 whitespace-nowrap">
        {label}
      </span>
      <span
        className="text-xs text-zinc-200 py-1.5 pl-2 border-b border-zinc-800 min-w-0"
        style={{ wordBreak: "normal", overflowWrap: "normal" }}
      >
        {value ?? "—"}
      </span>
    </>
  );
}

export function RecordingDetail({
  visibleRecordings,
  tagInputRef,
}: {
  visibleRecordings: Recording[];
  tagInputRef?: Ref<HTMLInputElement>;
}) {
  const selectedIds = useStore((s) => s.selectedIds);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "graze-detail",
    storage: localStorage,
  });
  const pinPanelRef = usePanelRef();
  const [isPinCollapsed, setIsPinCollapsed] = useState(false);
  const selection = visibleRecordings.filter(({ id }) => selectedIds.has(id));
  if (selection.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-zinc-600 text-sm">
        Select a recording
      </div>
    );
  }
  const ids = selection.map(({ id }) => id);
  const draftKey = catalogueDraftKey(ids);
  // The pin sits outside the keyed editor so its map survives selection changes.
  return (
    <Group
      orientation="vertical"
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
      className="flex-1 min-h-0"
    >
      <Panel id="editor" minSize="120px" className="flex flex-col">
        <RecordingEditor
          key={draftKey}
          draftKey={draftKey}
          ids={ids}
          selection={selection}
          tagInputRef={tagInputRef}
        />
      </Panel>
      <Separator className="relative h-1 bg-zinc-800 hover:not-has-[button:hover]:bg-zinc-600 transition-colors cursor-row-resize overflow-visible">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (isPinCollapsed) {
              pinPanelRef.current?.expand();
            } else {
              pinPanelRef.current?.collapse();
            }
          }}
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-20 flex items-center justify-center w-6 h-4 rounded bg-zinc-800 border border-zinc-700 text-zinc-500 hover:text-zinc-300 hover:bg-zinc-700"
          title={isPinCollapsed ? "Open pin" : "Close pin"}
        >
          {isPinCollapsed ? (
            <ChevronUp size={10} strokeWidth={2.5} />
          ) : (
            <ChevronDown size={10} strokeWidth={2.5} />
          )}
        </button>
      </Separator>
      <Panel
        id="pin"
        collapsible
        collapsedSize={`${PIN_HEADER_HEIGHT}px`}
        minSize="160px"
        defaultSize="320px"
        // The fields take up a taller window, not the map.
        groupResizeBehavior="preserve-pixel-size"
        panelRef={pinPanelRef}
        // The ref is not attached yet when a restored layout first reports its size.
        onResize={(size) =>
          setIsPinCollapsed(size.inPixels < PIN_HEADER_HEIGHT + 1)
        }
        className="flex flex-col overflow-hidden"
      >
        <LocationPin selection={selection} collapsed={isPinCollapsed} />
      </Panel>
    </Group>
  );
}

function RecordingEditor({
  draftKey,
  ids,
  selection,
  tagInputRef,
}: {
  draftKey: string;
  ids: number[];
  selection: Recording[];
  tagInputRef?: Ref<HTMLInputElement>;
}) {
  const draft = useStore((s) => s.catalogueDrafts.get(draftKey));
  const editCatalogueDraft = useStore((s) => s.editCatalogueDraft);
  const discardCatalogueDraft = useStore((s) => s.discardCatalogueDraft);
  const saveCatalogueDraft = useStore((s) => s.saveCatalogueDraft);
  const forgetMissingRecordings = useStore((s) => s.forgetMissingRecordings);
  const recordings = useStore((s) => s.recordings);
  const titlePattern = useStore((s) => s.titlePattern);
  const formId = useId();
  const [forgetIds, setForgetIds] = useState<number[]>([]);
  const [forgetting, setForgetting] = useState(false);
  const locations = useMemo(
    () => suggestions(recordings, "location"),
    [recordings],
  );
  const mics = useMemo(() => suggestions(recordings, "mic"), [recordings]);

  const saving = draft?.status === "saving";
  const saveFailed = draft?.status === "failed";
  const multiple = selection.length > 1;
  const missing = selection.filter(({ presence }) => presence === "missing");
  const offline = selection.filter(
    ({ presence }) => presence === "offline",
  ).length;
  const filePath = sharedValue(selection, "filePath");
  const recordedAt = sharedValue(selection, "recordedAt");

  function fieldValue(field: keyof RecordingDetails) {
    return draft && field in draft.changes
      ? draft.changes[field]
      : sharedValue(selection, field);
  }

  // Follows the location as it is typed, so the title it will get is visible before saving.
  const automaticTitle =
    selection.length === 1 && selection[0].status === "inbox" && titlePattern
      ? renderTitle(titlePattern, {
          ...selection[0],
          location: fieldValue("location") ?? null,
        })
      : null;

  function edit(field: keyof RecordingDetails, value: string) {
    editCatalogueDraft(ids, field, value || null);
  }

  function clearMixed(field: keyof RecordingDetails, label: string) {
    if (fieldValue(field) !== undefined) return null;
    return (
      <button
        type="button"
        disabled={saving}
        aria-label={`Clear ${label} for selected recordings`}
        onClick={() => edit(field, "")}
        className="mt-1 text-xs text-zinc-400 underline hover:text-white"
      >
        Clear
      </button>
    );
  }

  function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void saveCatalogueDraft(draftKey);
  }

  async function confirmForget() {
    setForgetting(true);
    try {
      await forgetMissingRecordings(forgetIds);
    } finally {
      setForgetting(false);
      setForgetIds([]);
    }
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {missing.length > 0 && (
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 bg-amber-950/50 border-b border-amber-900/50 text-amber-400 text-xs">
          <span>
            {multiple
              ? `${missing.length} of ${selection.length} selected files missing.`
              : "File missing. It may have been moved or deleted."}
          </span>
          <button
            type="button"
            className="shrink-0 rounded px-2 py-1 hover:bg-amber-900/50 hover:text-amber-200"
            onClick={() => setForgetIds(missing.map(({ id }) => id))}
          >
            Forget…
          </button>
        </div>
      )}
      {forgetIds.length > 0 && (
        <Modal
          title="Forget missing recordings"
          onClose={() => {
            if (!forgetting) setForgetIds([]);
          }}
        >
          <p className="text-sm text-zinc-300">
            {forgetIds.length === 1
              ? "Remove this missing recording and its catalogue from Graze?"
              : `Remove these ${forgetIds.length} missing recordings and their catalogue from Graze?`}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              disabled={forgetting}
              onClick={() => setForgetIds([])}
              className="rounded px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={forgetting}
              onClick={() => void confirmForget()}
              className="rounded bg-red-700 px-3 py-1.5 text-sm text-white hover:bg-red-600 disabled:opacity-50"
            >
              {forgetting ? "Forgetting…" : "Forget"}
            </button>
          </div>
        </Modal>
      )}
      {offline > 0 && (
        <div className="px-4 py-2.5 border-b border-zinc-800 text-zinc-400 text-xs">
          {multiple
            ? `${offline} of ${selection.length} selected recordings are offline.`
            : "Library folder offline."}{" "}
          Metadata edits will be written to files when their folders reconnect.
        </div>
      )}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
        {multiple && (
          <p className="text-sm text-zinc-300">
            {selection.length} recordings selected
          </p>
        )}
        <RecordingTags selection={selection} inputRef={tagInputRef} />
        <RecordingCollections recordingIds={ids} />
        <form id={`${formId}-form`} onSubmit={handleSave} className="space-y-3">
          <div>
            <label htmlFor={`${formId}-title`} className={labelClass}>
              Title
            </label>
            <input
              id={`${formId}-title`}
              autoCorrect="off"
              value={fieldValue("title") ?? ""}
              placeholder={
                fieldValue("title") === undefined
                  ? "Mixed"
                  : (automaticTitle ?? undefined)
              }
              disabled={saving}
              onChange={(e) => edit("title", e.target.value)}
              className={fieldClass}
            />
            {clearMixed("title", "Title")}
          </div>
          <div>
            <label htmlFor={`${formId}-notes`} className={labelClass}>
              Notes
            </label>
            <textarea
              id={`${formId}-notes`}
              autoCorrect="off"
              value={fieldValue("notes") ?? ""}
              placeholder={
                fieldValue("notes") === undefined ? "Mixed" : undefined
              }
              disabled={saving}
              onChange={(e) => edit("notes", e.target.value)}
              rows={4}
              className={fieldClass}
            />
            {clearMixed("notes", "Notes")}
          </div>
          {(
            [
              ["location", "Location", locations],
              ["mic", "Mic", mics],
            ] as const
          ).map(([field, label, options]) => (
            <div key={field}>
              <CatalogueTextField
                label={label}
                value={fieldValue(field) ?? ""}
                placeholder={
                  fieldValue(field) === undefined ? "Mixed" : undefined
                }
                options={options}
                disabled={saving}
                onChange={(value) => edit(field, value)}
              />
              {clearMixed(field, label)}
            </div>
          ))}
          <div>
            <label htmlFor={`${formId}-perspective`} className={labelClass}>
              Perspective
            </label>
            <select
              id={`${formId}-perspective`}
              value={
                fieldValue("perspective") === undefined
                  ? "mixed"
                  : (fieldValue("perspective") ?? "")
              }
              disabled={saving}
              onChange={(e) => edit("perspective", e.target.value)}
              className={fieldClass}
            >
              <option value="mixed" disabled hidden>
                Mixed
              </option>
              <option value="">None</option>
              {PERSPECTIVE_OPTIONS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </form>

        <div className={metadataGrid}>
          <MetaRow
            label="Device"
            value={displayValue(sharedValue(selection, "originator"))}
          />
          <MetaRow
            label="Recorded at"
            value={displayValue(recordedAt, (date) =>
              date.replace("T", " ").replace(/Z$/, " UTC"),
            )}
          />
        </div>

        <details>
          <summary className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            File info
          </summary>
          <div className={`${metadataGrid} mt-2`}>
            <MetaRow
              label="File"
              value={sharedValue(selection, "fileName") ?? "Mixed"}
            />
            {filePath === undefined ? (
              <MetaRow label="Path" value="Mixed" />
            ) : (
              <>
                <span className="text-xs text-zinc-500 py-1.5 pr-1 border-b border-zinc-800 whitespace-nowrap">
                  Path
                </span>
                <button
                  onClick={() => revealItemInDir(filePath)}
                  className="text-xs text-zinc-200 py-1.5 pl-2 border-b border-zinc-800 min-w-0 text-left truncate hover:text-white hover:underline"
                  title={filePath}
                >
                  {filePath}
                </button>
              </>
            )}
            <MetaRow
              label="Format"
              value={displayValue(sharedValue(selection, "format"), (format) =>
                format.toUpperCase(),
              )}
            />
            <MetaRow
              label="Sample rate"
              value={displayValue(
                sharedValue(selection, "sampleRate"),
                (rate) => (rate ? `${rate} Hz` : null),
              )}
            />
            <MetaRow
              label="Bit depth"
              value={displayValue(
                sharedValue(selection, "bitDepth"),
                (depth) => (depth ? `${depth}-bit` : null),
              )}
            />
            <MetaRow
              label="Channels"
              value={displayValue(sharedValue(selection, "channels"))}
            />
          </div>
        </details>
      </div>
      {/* Outside the scrolling area, so saving never needs a scroll down to the form's end. */}
      {draft && (
        <div className="flex items-center gap-2 border-t border-zinc-800 px-6 py-2">
          <span className="flex-1 text-xs text-zinc-400">
            {saveFailed ? "Save incomplete. Draft kept." : "Unsaved changes"}
          </span>
          <button
            type="button"
            disabled={saving}
            onClick={() => discardCatalogueDraft(draftKey)}
            className="rounded px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            form={`${formId}-form`}
            disabled={saving}
            className="rounded bg-zinc-700 px-4 py-1.5 text-xs text-white hover:bg-zinc-600"
          >
            {saving ? "Saving…" : saveFailed ? "Retry save" : "Save"}
          </button>
        </div>
      )}
    </div>
  );
}
