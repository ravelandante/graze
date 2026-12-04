import type { TrimRegion } from "@hooks/useTrim";

interface Props {
  region: TrimRegion | null;
  onSetPoint: (edge: keyof TrimRegion) => void;
  onClear: () => void;
  onExport: (start: number, end: number) => void;
  isPreviewing: boolean;
  isLoopingRegion: boolean;
  onPreview: () => void;
  onToggleRegionLoop: () => void;
}

const buttonClass =
  "rounded border border-zinc-800 px-2 py-1 text-zinc-300 hover:border-zinc-600 hover:text-white disabled:opacity-40";

export function TrimStrip({
  region,
  onSetPoint,
  onClear,
  onExport,
  isPreviewing,
  isLoopingRegion,
  onPreview,
  onToggleRegionLoop,
}: Props) {
  const canAudition = region !== null && region.end > region.start;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-zinc-800 px-3 py-1 text-xs">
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
            <span className="tabular-nums text-zinc-300">
              {region ? `${region[edge].toFixed(3)} s` : "—"}
            </span>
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
          className={`${buttonClass} aria-pressed:border-amber-400 aria-pressed:text-amber-300`}
          disabled={!canAudition}
          aria-pressed={isLoopingRegion}
          title="Loop region (L)"
          onClick={onToggleRegionLoop}
        >
          Loop region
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
    </div>
  );
}
