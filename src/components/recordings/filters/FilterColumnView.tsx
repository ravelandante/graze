import { Check } from "lucide-react";
import {
  DATE_UNITS,
  IS_ANY_OF,
  OPERATORS_BY_TYPE,
  getColumnConfig,
  isUnary,
  maskDuration,
  type ColumnFilter,
  type DateUnit,
  type FilterOperator,
} from "@lib/filterColumns";
import { MenuSeparator } from "@components/common/menu";
import { FilterBackButton } from "./FilterBackButton";

export function FilterColumnView({
  filter,
  onBack,
  onChange,
}: {
  filter: ColumnFilter;
  onBack: () => void;
  onChange: (next: ColumnFilter) => void;
}) {
  const col = getColumnConfig(filter.column)!;
  const isAnyOf = filter.operator === "is_any_of";
  const operators = isAnyOf
    ? [...OPERATORS_BY_TYPE[col.type], IS_ANY_OF]
    : OPERATORS_BY_TYPE[col.type];
  const showValue = !isUnary(filter.operator);

  function setOperator(operator: FilterOperator) {
    const { values, unit, ...single } = filter;
    const isInTheLast = operator === "in_the_last";
    // Leaving is any of keeps its first value, which the single input can show.
    const value = isAnyOf ? (values?.[0] ?? "") : filter.value;
    // A count and a date can't stand in for each other.
    const keepsValue =
      !isUnary(operator) && isInTheLast === (filter.operator === "in_the_last");
    onChange({
      ...single,
      operator,
      value: keepsValue ? value : "",
      ...(isInTheLast && { unit: unit ?? "days" }),
    });
  }

  function setValue(value: string) {
    onChange({ ...filter, value });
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
          (isAnyOf ? (
            <ul className="flex flex-col px-1.5 text-sm text-zinc-200">
              {filter.values?.map((value) => (
                <li key={value} className="truncate py-0.5">
                  {value}
                </li>
              ))}
            </ul>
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
              min={col.type === "number" ? 0 : undefined}
              value={filter.value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={col.type === "text" ? "Value…" : undefined}
              className="w-full bg-zinc-900 border border-zinc-700 rounded text-sm text-zinc-200 px-1.5 py-1 placeholder-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500 scheme-dark"
            />
          ))}
      </div>
    </>
  );
}
