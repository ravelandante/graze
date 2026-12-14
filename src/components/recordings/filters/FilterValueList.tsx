import { Check } from "lucide-react";
import type { ValueCount } from "@lib/filterColumns";

export function FilterValueList({
  values,
  picked,
  query,
  onToggle,
}: {
  values: ValueCount[];
  picked: string[];
  query: string;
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
      {shown.map(({ value, count }) => {
        const isPicked = pickedKeys.has(value.toLowerCase());
        return (
          <button
            key={value}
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
        );
      })}
    </div>
  );
}
