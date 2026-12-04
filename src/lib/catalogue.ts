import type { Recording } from "@types";

export const PERSPECTIVE_OPTIONS = [
  { value: "close", label: "Close" },
  { value: "medium", label: "Medium" },
  { value: "distant", label: "Distant" },
  { value: "interior", label: "Interior" },
  { value: "exterior", label: "Exterior" },
];

export function matchesCatalogueSearch(
  { title, notes, tags, location, mic, fileName }: Recording,
  query: string,
): boolean {
  return (
    title?.toLowerCase().includes(query) ||
    notes?.toLowerCase().includes(query) ||
    tags.some((tag) => tag.toLowerCase().includes(query)) ||
    location?.toLowerCase().includes(query) ||
    mic?.toLowerCase().includes(query) ||
    fileName.toLowerCase().includes(query)
  );
}
