import type { Recording, Scope } from "@types";
import { matchesCatalogueSearch } from "./catalogue";
import {
  isFilterActive,
  matchesFilter,
  type ColumnFilter,
} from "./filterColumns";

export function recordingsInScope(
  recordings: Recording[],
  scope: Scope,
  memberships: Map<number, Set<number>>,
): Recording[] {
  return recordings.filter((recording) =>
    scope.kind === "collection"
      ? recording.status === "library" &&
        memberships.get(scope.id)?.has(recording.id)
      : recording.status ===
        (scope.kind === "map" || scope.kind === "dynamic"
          ? "library"
          : scope.kind),
  );
}

export function filterRecordings(
  recordings: Recording[],
  memberships: Map<number, Set<number>>,
  filterCollectionIds: Set<number>,
  columnFilters: ColumnFilter[],
  searchQuery: string,
): Recording[] {
  const searchTerm = searchQuery.trim().toLowerCase();
  const activeFilters = columnFilters.filter(isFilterActive);
  const collectionMembers = Array.from(filterCollectionIds, (id) =>
    memberships.get(id),
  );
  return recordings.filter((recording) => {
    if (
      collectionMembers.length > 0 &&
      !collectionMembers.some((members) => members?.has(recording.id))
    )
      return false;
    for (const filter of activeFilters) {
      if (!matchesFilter(recording, filter)) return false;
    }
    return !searchTerm || matchesCatalogueSearch(recording, searchTerm);
  });
}
