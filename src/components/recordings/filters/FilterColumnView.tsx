import { Check } from "lucide-react";
import { useState } from "react";
import type { Recording } from "@types";
import {
  DATE_UNITS,
  OPERATORS_BY_TYPE,
  countValues,
  getColumnConfig,
  isPickOperator,
  isUnary,
  maskDuration,
  type ColumnFilter,
  type DateUnit,
  type FilterOperator,
} from "@lib/filterColumns";
import { MenuSeparator } from "@components/common/menu";
import { FilterBackButton } from "./FilterBackButton";
import { FilterValueList } from "./FilterValueList";

export function FilterColumnView({
  filter,
  scopeRecordings,
  onBack,
  onChange,
}: {
  filter: ColumnFilter;
  scopeRecordings: Recording[];
  onBack: () => void;
  onChange: (next: ColumnFilter) => void;
}) {
  const col = getColumnConfig(filter.column)!;
  const pick = col.pickOperator;
  const isPicking = isPickOperator(filter.operator);
  const operators = pick
    ? [...OPERATORS_BY_TYPE[col.type], pick]
    : OPERATORS_BY_TYPE[col.type];
  const showValue = !isUnary(filter.operator);
  const [narrow, setNarrow] = useState("");
  const valueCounts = pick ? countValues(scopeRecordings, filter.column) : [];
  const picked = isPicking ? (filter.values ?? []) : [];
  // Picked values stay listed even when no recording in scope has them.
  const listed = [
    ...valueCounts,
    ...picked
      .filter(
        (value) =>
          !valueCounts.some(
            (v) => v.value.toLowerCase() === value.toLowerCase(),
          ),
      )
      .map((value) => ({ value, count: 0 })),
  ];

  function setOperator(operator: FilterOperator) {
    const { values, unit, ...single } = filter;
    const isInTheLast = operator === "in_the_last";
    // Leaving a pick keeps its first value, which the single input can show.
    const value = isPicking ? (values?.[0] ?? "") : filter.value;
    // A count and a date can't stand in for each other.
    const keepsValue =
      !isUnary(operator) && isInTheLast === (filter.operator === "in_the_last");
    onChange({
      ...single,
      operator,
      value: keepsValue && !isPickOperator(operator) ? value : "",
      ...(isPickOperator(operator) && { values: [] }),
      ...(isInTheLast && { unit: unit ?? "days" }),
    });
  }

  function setValue(value: string) {
    onChange({ ...filter, value });
  }

  function toggleValue(value: string) {
    const key = value.toLowerCase();
    const next = picked.some((v) => v.toLowerCase() === key)
      ? picked.filter((v) => v.toLowerCase() !== key)
      : [...picked, value];
    onChange({
      column: filter.column,
      operator: pick!.id,
      value: "",
      values: next,
    });
  }

  return (
    <>
      <FilterBackButton label={col.label} onBack={onBack} />
      <MenuSeparator />
      <div className="px-2.5 py-1 flex flex-col gap-1.5">
        <select
          aria-label={`${col.label} operator`}
          value={filter.operator}
          onChange={(e) => setOperator(e.target.value as FilterOperator)}
          className="w-full bg-zinc-900 border border-zinc-700 rounded text-sm text-zinc-200 px-1.5 py-1 focus:outline-none focus:ring-1 focus:ring-zinc-500"
        >
          {operators.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>

        {showValue &&
          (isPicking ? (
            listed.length > 8 && (
              <input
                aria-label={`Find ${col.label.toLowerCase()}`}
                autoFocus
                autoCorrect="off"
                type="text"
                value={narrow}
                onChange={(e) => setNarrow(e.target.value)}
                placeholder="Find…"
                className="w-full bg-zinc-900 border border-zinc-700 rounded text-sm text-zinc-200 px-1.5 py-1 placeholder-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500"
              />
            )
          ) : col.type === "select" ? (
            <div className="flex flex-col">
              {col.options?.map((opt) => (
                <button
                  key={opt.value}
                  aria-pressed={filter.value === opt.value}
                  onClick={() => setValue(opt.value)}
                  className="w-full text-left px-1.5 py-1 text-sm text-zinc-200 hover:bg-zinc-700 rounded flex items-center justify-between gap-2"
                >
                  <span>{opt.label}</span>
                  {filter.value === opt.value && (
                    <Check
                      size={12}
                      strokeWidth={2}
                      className="shrink-0 text-zinc-400"
                    />
                  )}
                </button>
              ))}
            </div>
          ) : filter.operator === "in_the_last" ? (
            <div className="flex gap-1.5">
              <input
                aria-label={`${col.label} count`}
                autoFocus
                type="number"
                min={1}
                value={filter.value}
                onChange={(e) => setValue(e.target.value)}
                className="w-16 min-w-0 bg-zinc-900 border border-zinc-700 rounded text-sm text-zinc-200 tabular-nums px-1.5 py-1 focus:outline-none focus:ring-1 focus:ring-zinc-500 scheme-dark"
              />
              <select
                aria-label={`${col.label} unit`}
                value={filter.unit ?? "days"}
                onChange={(e) =>
                  onChange({ ...filter, unit: e.target.value as DateUnit })
                }
                className="flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded text-sm text-zinc-200 px-1.5 py-1 focus:outline-none focus:ring-1 focus:ring-zinc-500"
              >
                {DATE_UNITS.map((unit) => (
                  <option key={unit} value={unit}>
                    {unit}
                  </option>
                ))}
              </select>
            </div>
          ) : col.type === "duration" ? (
            <input
              aria-label={`${col.label} value`}
              autoFocus
              type="text"
              inputMode="numeric"
              autoCorrect="off"
              value={filter.value}
              onChange={(e) => setValue(maskDuration(e.target.value))}
              className="w-full bg-zinc-900 border border-zinc-700 rounded text-sm text-zinc-200 tabular-nums px-1.5 py-1 focus:outline-none focus:ring-1 focus:ring-zinc-500"
            />
          ) : (
            <input
              aria-label={`${col.label} value`}
              autoFocus
              autoCorrect="off"
              type={
                col.type === "number"
                  ? "number"
                  : col.type === "date"
                    ? "date"
                    : "text"
              }
              min={col.type === "number" && !col.signed ? 0 : undefined}
              value={filter.value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={col.type === "text" ? "Value…" : undefined}
              className="w-full bg-zinc-900 border border-zinc-700 rounded text-sm text-zinc-200 px-1.5 py-1 placeholder-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500 scheme-dark"
            />
          ))}

        {pick && showValue && (
          <FilterValueList
            values={listed}
            picked={picked}
            // Typed text both filters and narrows the list to pick from.
            query={isPicking ? narrow : filter.value}
            ungrouped={col.group && "Not pinned"}
            onToggle={toggleValue}
          />
        )}
      </div>
    </>
  );
}
