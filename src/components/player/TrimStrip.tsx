import { useRef, useState } from "react";
import type { TrimRegion } from "@hooks/useTrim";
import { trimNudge } from "./trimNudge";

interface Props {
  region: TrimRegion | null;
  disabled: boolean;
  onSetPoint: (edge: keyof TrimRegion) => void;
  onEditPoint: (edge: keyof TrimRegion, time: number) => void;
  onClear: () => void;
  onExport: (start: number, end: number) => void;
  isPreviewing: boolean;
  onPreview: () => void;
}

const buttonClass =
  "rounded border border-zinc-800 px-2 py-1 text-zinc-300 hover:border-zinc-600 hover:text-white disabled:opacity-40";

const timestampClass =
  "rounded bg-transparent p-0 text-left tabular-nums text-zinc-300 focus-visible:outline focus-visible:outline-amber-500";

function TrimTimestamp({
  label,
  time,
  disabled,
  onEdit,
}: {
  label: string;
  time: number | undefined;
  disabled: boolean;
  onEdit: (time: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const restoreFocus = useRef(false);
  const timestamp = time === undefined ? "—" : `${time.toFixed(3)} s`;
  const width = `${Math.max(8, timestamp.length + 1)}ch`;

  function apply(text: string) {
    const value = Number(text.trim());
    if (text.trim() && Number.isFinite(value)) onEdit(value);
  }

  if (draft !== null && !disabled) {
    return (
      <input
        aria-label={`${label} timestamp in seconds`}
        className={timestampClass}
        style={{ width }}
        inputMode="decimal"
        value={draft}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => {
          if (!restoreFocus.current) apply(event.currentTarget.value);
          setDraft(null);
        }}
        onKeyDown={(event) => {
          const nudge = trimNudge(event, true);
          if (nudge) {
            event.preventDefault();
            const text = event.currentTarget.value.trim();
            const value = text ? Number(text) : (time ?? 0);
            if (Number.isFinite(value))
              setDraft(Math.max(0, value + nudge).toFixed(3));
          } else if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            if (event.key === "Enter") apply(event.currentTarget.value);
            restoreFocus.current = true;
            setDraft(null);
          }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      aria-label={`${label} timestamp${time === undefined ? "" : `, ${time.toFixed(3)} seconds`}`}
      className={timestampClass}
      style={{ width }}
      title="Edit seconds. Arrow keys nudge by 1 ms."
      ref={(button) => {
        if (button && restoreFocus.current) {
          restoreFocus.current = false;
          button.focus();
        }
      }}
      onClick={() => setDraft(time?.toFixed(3) ?? "")}
      onKeyDown={(event) => {
        const nudge = trimNudge(event);
        if (nudge && time !== undefined) {
          event.preventDefault();
          onEdit(time + nudge);
        }
      }}
    >
      {timestamp}
    </button>
  );
}

export function TrimStrip({
  region,
  disabled,
  onSetPoint,
  onEditPoint,
  onClear,
  onExport,
  isPreviewing,
  onPreview,
}: Props) {
  const canAudition = region !== null && region.end > region.start;
  return (
    <fieldset
      aria-label="Trim"
      disabled={disabled}
      className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1 border-t border-zinc-800 px-3 py-1 text-xs"
    >
      {(["start", "end"] as const).map((edge) => {
        const label = edge === "start" ? "In" : "Out";
        const key = edge === "start" ? "I" : "O";
        return (
          <div key={edge} className="flex items-center gap-2">
            <button
              type="button"
              className={buttonClass}
              title={`Set ${label.toLowerCase()} point at the playhead (${key})`}
              onClick={() => onSetPoint(edge)}
            >
              {label} <kbd className="text-zinc-500">{key}</kbd>
            </button>
            <TrimTimestamp
              key={String(disabled)}
              label={label}
              time={region?.[edge]}
              disabled={disabled}
              onEdit={(time) => onEditPoint(edge, time)}
            />
          </div>
        );
      })}
      <div className="ml-auto flex gap-1.5">
        <button
          type="button"
          className={buttonClass}
          disabled={!canAudition}
          onClick={onPreview}
        >
          {isPreviewing ? "Stop preview" : "Preview"}
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={!region || region.start >= region.end}
          onClick={() => {
            if (region) onExport(region.start, region.end);
          }}
        >
          Export trim
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={!region}
          onClick={onClear}
        >
          Clear
        </button>
      </div>
    </fieldset>
  );
}
