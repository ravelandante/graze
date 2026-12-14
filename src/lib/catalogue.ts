import type { Recording } from "@types";

export const PERSPECTIVE_OPTIONS = [
  { value: "close", label: "Close" },
  { value: "medium", label: "Medium" },
  { value: "distant", label: "Distant" },
  { value: "interior", label: "Interior" },
  { value: "exterior", label: "Exterior" },
];

// Words may match different fields, so "rain roof" finds a recording tagged
// "rain" with the title "Tin roof".
export function matchesCatalogueSearch(
  { title, notes, tags, location, mic, fileName }: Recording,
  query: string,
): boolean {
  const fields = [title, notes, ...tags, location, mic, fileName]
    .filter((field): field is string => !!field)
    .map((field) => field.toLowerCase());
  return query
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => fields.some((field) => field.includes(word)));
}
