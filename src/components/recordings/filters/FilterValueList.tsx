import { Fragment } from "react";
import { Check } from "lucide-react";
import type { ValueCount } from "@lib/filterColumns";

export function FilterValueList({
  values,
  picked,
  query,
  ungrouped,
  onToggle,
}: {
  values: ValueCount[];
  picked: string[];
  query: string;
  // The heading for values without a group, when the values are grouped.
  ungrouped?: string;
  onToggle: (value: string) => void;
}) {
  const pickedKeys = new Set(picked.map((value) => value.toLowerCase()));
  const term = query.trim().toLowerCase();
  const shown = values.filter(
    ({ value }) =>
      pickedKeys.has(value.toLowerCase()) || value.toLowerCase().includes(term),
  );

  if (shown.length === 0) {
    return (
      <p className="px-1.5 py-1 text-xs text-zinc-500">
        {values.length === 0 ? "None in use" : "No matching values"}
      </p>
    );
  }

  return (
    <div className="flex flex-col max-h-48 overflow-y-auto">
      {shown.map(({ value, count, group }, index) => {
        const isPicked = pickedKeys.has(value.toLowerCase());
        const heading = ungrouped !== undefined && (group || ungrouped);
        return (
          <Fragment key={value}>
            {heading &&
              (index === 0 ||
                heading !== (shown[index - 1].group || ungrouped)) && (
                <p className="truncate px-1.5 pt-1.5 pb-0.5 text-xs text-zinc-500">
                  {heading}
                </p>
              )}
            <button
              aria-pressed={isPicked}
              onClick={() => onToggle(value)}
              className="w-full text-left px-1.5 py-1 text-sm text-zinc-200 hover:bg-zinc-700 rounded flex items-center gap-2"
            >
              <span className="truncate">{value}</span>
              <span className="ml-auto shrink-0 text-xs text-zinc-500 tabular-nums">
                {count}
              </span>
              <Check
                size={12}
                strokeWidth={2}
                className={`shrink-0 text-zinc-400 ${isPicked ? "" : "invisible"}`}
              />
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}
