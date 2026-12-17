import type { Recording, RecordingColumn } from "@types";
import { PERSPECTIVE_OPTIONS } from "./catalogue";

export type FilterType =
  "text" | "number" | "duration" | "date" | "select" | "flag";

// Filters can also cover a property worked out from several fields.
export type FilterColumn = RecordingColumn | "needsCataloguing";

export type FilterOperator =
  // text + select
  | "contains"
  | "is"
  | "is_any_of"
  | "has_all_of"
  // number
  | "eq"
  | "gt"
  | "lt"
  | "gte"
  | "lte"
  // date
  | "date_is"
  | "before"
  | "after"
  | "on_or_before"
  | "on_or_after"
  | "in_the_last"
  | "this_year"
  // flag
  | "is_set"
  // unary (any type)
  | "is_empty"
  | "is_not_empty";

export interface OperatorDef {
  id: FilterOperator;
  label: string;
  /** Unary operators take no value. */
  unary?: boolean;
}

// Applied by picking existing values rather than from the operator list alone.
export const IS_ANY_OF: OperatorDef = { id: "is_any_of", label: "is any of" };
// Tags pick with all of, since a recording can carry several; other columns
// hold one value, so all of two would match nothing.
export const HAS_ALL_OF: OperatorDef = {
  id: "has_all_of",
  label: "has all of",
};

export const OPERATORS_BY_TYPE: Record<FilterType, OperatorDef[]> = {
  text: [
    { id: "contains", label: "contains" },
    { id: "is", label: "is" },
    { id: "is_empty", label: "is empty", unary: true },
  ],
  number: [
    { id: "eq", label: "=" },
    { id: "gt", label: ">" },
    { id: "lt", label: "<" },
    { id: "gte", label: "≥" },
    { id: "lte", label: "≤" },
    { id: "is_empty", label: "is empty", unary: true },
    { id: "is_not_empty", label: "is not empty", unary: true },
  ],
  duration: [
    { id: "eq", label: "=" },
    { id: "gt", label: ">" },
    { id: "lt", label: "<" },
    { id: "gte", label: "≥" },
    { id: "lte", label: "≤" },
    { id: "is_empty", label: "is empty", unary: true },
    { id: "is_not_empty", label: "is not empty", unary: true },
  ],
  date: [
    { id: "date_is", label: "is" },
    { id: "before", label: "before" },
    { id: "after", label: "after" },
    { id: "on_or_before", label: "on or before" },
    { id: "on_or_after", label: "on or after" },
    { id: "in_the_last", label: "in the last" },
    { id: "this_year", label: "this year", unary: true },
    { id: "is_empty", label: "is empty", unary: true },
    { id: "is_not_empty", label: "is not empty", unary: true },
  ],
  select: [
    { id: "is", label: "is" },
    { id: "is_empty", label: "is empty", unary: true },
  ],
  flag: [{ id: "is_set", label: "", unary: true }],
};

export interface SelectOption {
  value: string;
  label: string;
}

export interface FilterColumnConfig {
  id: FilterColumn;
  label: string;
  type: FilterType;
  options?: SelectOption[];
  tableColumn: boolean;
  /** Works out the value when it isn't the recording field of the same id. */
  read?: (r: Recording) => unknown;
  /** Allows numbers below zero, as levels in decibels are. */
  signed?: boolean;
  /** Lists the values in use to pick from. */
  pickOperator?: OperatorDef;
  /** Heads the picked values with what they belong to, such as a location's country. */
  group?: (r: Recording) => string;
}

export const FILTER_COLUMNS: FilterColumnConfig[] = [
  { id: "title", label: "Title", type: "text", tableColumn: true },
  {
    id: "tags",
    label: "Tags",
    type: "text",
    tableColumn: false,
    pickOperator: HAS_ALL_OF,
  },
  {
    id: "location",
    label: "Location",
    type: "text",
    tableColumn: true,
    pickOperator: IS_ANY_OF,
    group: ({ region, country }) =>
      [region, country].filter(Boolean).join(", "),
  },
  {
    id: "region",
    label: "Region",
    type: "text",
    tableColumn: true,
    pickOperator: IS_ANY_OF,
    group: ({ country }) => country ?? "",
  },
  {
    id: "country",
    label: "Country",
    type: "text",
    tableColumn: true,
    pickOperator: IS_ANY_OF,
    group: ({ continent }) => continent ?? "",
  },
  {
    id: "continent",
    label: "Continent",
    type: "text",
    tableColumn: true,
    pickOperator: IS_ANY_OF,
  },
  {
    id: "mic",
    label: "Mic",
    type: "text",
    tableColumn: false,
    pickOperator: IS_ANY_OF,
  },
  {
    id: "perspective",
    label: "Perspective",
    type: "select",
    options: PERSPECTIVE_OPTIONS,
    tableColumn: false,
  },
  { id: "fileName", label: "Filename", type: "text", tableColumn: true },
  { id: "originator", label: "Device", type: "text", tableColumn: true },
  {
    id: "durationSeconds",
    label: "Duration",
    type: "duration",
    tableColumn: true,
  },
  { id: "channels", label: "Channels", type: "number", tableColumn: true },
  {
    id: "format",
    label: "Format",
    type: "select",
    options: [
      { value: "wav", label: "WAV" },
      { value: "mp3", label: "MP3" },
    ],
    tableColumn: true,
  },
  { id: "bitDepth", label: "Bit Depth", type: "number", tableColumn: true },
  { id: "sampleRate", label: "Sample Rate", type: "number", tableColumn: true },
  { id: "recordedAt", label: "Recorded At", type: "date", tableColumn: true },
  { id: "importedAt", label: "Imported At", type: "date", tableColumn: true },
  {
    id: "presence",
    label: "Presence",
    type: "select",
    options: [
      { value: "present", label: "Present" },
      { value: "missing", label: "Missing" },
      { value: "offline", label: "Offline" },
    ],
    tableColumn: false,
  },
  {
    id: "loudnessLufs",
    label: "Loudness (LUFS)",
    type: "number",
    tableColumn: false,
    signed: true,
  },
  {
    id: "samplePeak",
    label: "Peak (dBFS)",
    type: "number",
    tableColumn: false,
    signed: true,
    // Stored as linear amplitude. Rounding keeps a full-scale peak from
    // missing "≥ 0" through float error.
    read: ({ samplePeak }) =>
      samplePeak == null
        ? null
        : Math.round(20 * Math.log10(samplePeak) * 100) / 100,
  },
  {
    id: "needsCataloguing",
    label: "Needs cataloguing",
    type: "flag",
    tableColumn: false,
    read: ({ title, tags, location }) =>
      !title && tags.length === 0 && !location,
  },
];

export function getColumnConfig(
  column: FilterColumn,
): FilterColumnConfig | undefined {
  return FILTER_COLUMNS.find((c) => c.id === column);
}

/**
 * parse an "hh:mm:ss" / "mm:ss" / "ss" duration into total seconds
 * returns null for empty, negative, or malformed input
 */
export function parseDuration(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === "" || trimmed.includes("-")) return null;
  const parts = trimmed.split(":");
  if (parts.length > 3) return null;
  let seconds = 0;
  for (const part of parts) {
    if (!/^\d+(\.\d+)?$/.test(part)) return null;
    seconds = seconds * 60 + Number(part);
  }
  return seconds;
}

/** format total seconds as "h:mm:ss" (or "m:ss" under an hour) */
export function formatDuration(totalSeconds: number): string {
  const t = Math.floor(totalSeconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = String(s).padStart(2, "0");
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${ss}`;
  return `${m}:${ss}`;
}

export const DURATION_ZERO = "00:00:00";

/**
 * Coerce arbitrary input into a strict "hh:mm:ss" mask. Digits fill from the
 * right (typing shifts left), minutes and seconds are clamped to 59.
 */
export function maskDuration(input: string): string {
  const digits = input.replace(/\D/g, "").slice(-6).padStart(6, "0");
  const hh = digits.slice(0, 2);
  const mm = Math.min(59, Number(digits.slice(2, 4)));
  const ss = Math.min(59, Number(digits.slice(4, 6)));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${hh}:${pad(mm)}:${pad(ss)}`;
}

export type DateUnit = "days" | "weeks" | "months";

export const DATE_UNITS: DateUnit[] = ["days", "weeks", "months"];

export interface ColumnFilter {
  column: FilterColumn;
  operator: FilterOperator;
  value: string;
  // The values for is_any_of, kept apart because any separator could appear in a value.
  values?: string[];
  // The unit for in_the_last, whose value is a count of them.
  unit?: DateUnit;
}

const UNARY_OPERATORS = new Set(
  Object.values(OPERATORS_BY_TYPE)
    .flat()
    .filter((o) => o.unary)
    .map((o) => o.id),
);

export function isUnary(op: FilterOperator): boolean {
  return UNARY_OPERATORS.has(op);
}

export function isPickOperator(op: FilterOperator): boolean {
  return op === "is_any_of" || op === "has_all_of";
}

export interface ValueCount {
  value: string;
  count: number;
  // From the first recording with the value, since a location's recordings can have their own
  // points elsewhere.
  group?: string;
}

// Values differing only in case are one value, as the filters match them.
function readColumn(r: Recording, column: FilterColumn): unknown {
  const read = getColumnConfig(column)?.read;
  return read ? read(r) : r[column as RecordingColumn];
}

export function countValues(
  recordings: Recording[],
  column: FilterColumn,
): ValueCount[] {
  const counts = new Map<string, ValueCount>();
  const group = getColumnConfig(column)?.group;
  for (const r of recordings) {
    const raw = readColumn(r, column);
    const values = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
    for (const value of new Set(values.map((v) => String(v)))) {
      const key = value.toLowerCase();
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { value, count: 1, group: group?.(r) });
    }
  }
  // Values without a group, such as unpinned locations, come last.
  return [...counts.values()].sort(
    (a, b) =>
      Number(!a.group) - Number(!b.group) ||
      (a.group ?? "").localeCompare(b.group ?? "") ||
      b.count - a.count ||
      a.value.localeCompare(b.value),
  );
}

function parseCount(value: string): number | null {
  return /^\d+$/.test(value.trim()) ? Number(value) : null;
}

function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// The first day included by "in the last count unit", worked out from today
// so that saved views move with the calendar.
export function relativeDateStart(
  count: number,
  unit: DateUnit,
  today = new Date(),
): string {
  const y = today.getFullYear();
  const m = today.getMonth();
  const d = today.getDate();
  if (unit === "months") {
    // Clamp so that a month before 31 March is the end of February, not 3 March.
    const lastDay = new Date(y, m - count + 1, 0).getDate();
    return localDay(new Date(y, m - count, Math.min(d, lastDay)));
  }
  return localDay(new Date(y, m, d - count * (unit === "weeks" ? 7 : 1)));
}

export function newFilter(column: FilterColumn): ColumnFilter {
  const col = getColumnConfig(column)!;
  return {
    column,
    operator: OPERATORS_BY_TYPE[col.type][0].id,
    value: col.type === "duration" ? DURATION_ZERO : "",
  };
}

/** filter narrows results only when it has a usable value or is unary */
export function isFilterActive(f: ColumnFilter): boolean {
  if (isUnary(f.operator)) return true;
  if (isPickOperator(f.operator)) return Boolean(f.values?.length);
  if (f.value.trim() === "") return false;
  if (f.operator === "in_the_last") return parseCount(f.value) !== null;
  // An incomplete duration (e.g. "1:") shouldn't filter until it parses.
  if (getColumnConfig(f.column)?.type === "duration") {
    return parseDuration(f.value) !== null;
  }
  return true;
}

export function matchesFilter(r: Recording, f: ColumnFilter): boolean {
  const raw = readColumn(r, f.column);
  const isEmpty =
    raw == null || raw === "" || (Array.isArray(raw) && raw.length === 0);
  const term = f.value.toLowerCase();
  const matchesText = (match: (value: string) => boolean) =>
    !isEmpty && (Array.isArray(raw) ? raw.some(match) : match(String(raw)));

  // durations parse from hh:mm:ss, others as floats.
  const target =
    getColumnConfig(f.column)?.type === "duration"
      ? parseDuration(f.value)
      : Number.isNaN(parseFloat(f.value))
        ? null
        : parseFloat(f.value);

  switch (f.operator) {
    case "is_empty":
      return isEmpty;
    case "is_not_empty":
      return !isEmpty;
    case "is_set":
      return raw === true;

    // text + select
    case "contains":
      return matchesText((value) => value.toLowerCase().includes(term));
    case "is":
      return matchesText((value) => value.toLowerCase() === term);
    case "is_any_of": {
      const terms = new Set(f.values?.map((value) => value.toLowerCase()));
      return matchesText((value) => terms.has(value.toLowerCase()));
    }
    case "has_all_of": {
      const have = new Set(
        (Array.isArray(raw) ? raw : isEmpty ? [] : [raw]).map((value) =>
          String(value).toLowerCase(),
        ),
      );
      return (f.values ?? []).every((value) => have.has(value.toLowerCase()));
    }

    // number + duration
    case "eq":
      return target === null || (!isEmpty && Number(raw) === target);
    case "gt":
      return target === null || (!isEmpty && Number(raw) > target);
    case "lt":
      return target === null || (!isEmpty && Number(raw) < target);
    case "gte":
      return target === null || (!isEmpty && Number(raw) >= target);
    case "lte":
      return target === null || (!isEmpty && Number(raw) <= target);

    // date — day granularity; YYYY-MM-DD strings compare lexicographically
    case "date_is":
    case "before":
    case "after":
    case "on_or_before":
    case "on_or_after":
    case "in_the_last":
    case "this_year": {
      if (isEmpty) return false;
      const day = String(raw).slice(0, 10);
      switch (f.operator) {
        case "date_is":
          return day === f.value;
        case "before":
          return day < f.value;
        case "after":
          return day > f.value;
        case "on_or_before":
          return day <= f.value;
        case "on_or_after":
          return day >= f.value;
        case "in_the_last": {
          const count = parseCount(f.value);
          return (
            count === null || day >= relativeDateStart(count, f.unit ?? "days")
          );
        }
        case "this_year":
          return day.slice(0, 4) === String(new Date().getFullYear());
      }
    }
  }
}

export function describeFilter(f: ColumnFilter): string {
  const col = getColumnConfig(f.column);
  const label = col?.label ?? f.column;
  const opLabel =
    (col &&
      OPERATORS_BY_TYPE[col.type].find((o) => o.id === f.operator)?.label) ??
    f.operator;

  if (col?.type === "flag") return label;
  if (isUnary(f.operator)) return `${label} ${opLabel}`;
  if (isPickOperator(f.operator)) {
    const pickLabel = (f.operator === "is_any_of" ? IS_ANY_OF : HAS_ALL_OF)
      .label;
    return `${label} ${pickLabel} ${f.values?.join(", ") ?? "…"}`;
  }
  if (f.value.trim() === "") return `${label} ${opLabel} …`;
  if (f.operator === "in_the_last") {
    const unit = f.unit ?? "days";
    return `${label} ${opLabel} ${f.value} ${f.value === "1" ? unit.slice(0, -1) : unit}`;
  }

  let displayValue: string = f.value;
  if (col?.type === "select") {
    displayValue =
      col.options?.find((o) => o.value === f.value)?.label ?? f.value;
  } else if (col?.type === "duration") {
    const secs = parseDuration(f.value);
    displayValue = secs === null ? f.value : formatDuration(secs);
  }
  return `${label} ${opLabel} ${displayValue}`;
}
