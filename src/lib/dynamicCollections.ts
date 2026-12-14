import { getColumnConfig, type ColumnFilter } from "./filterColumns";

/** The search and filters a dynamic collection applies when opened. */
export interface SavedView {
  search: string;
  columnFilters: ColumnFilter[];
  collectionIds: number[];
}

export interface DynamicCollection {
  id: number;
  name: string;
  view: SavedView;
}

export const EMPTY_VIEW: SavedView = {
  search: "",
  columnFilters: [],
  collectionIds: [],
};

export function currentView({
  searchQuery,
  columnFilters,
  filterCollectionIds,
}: {
  searchQuery: string;
  columnFilters: ColumnFilter[];
  filterCollectionIds: Set<number>;
}): SavedView {
  return {
    search: searchQuery.trim(),
    columnFilters,
    collectionIds: [...filterCollectionIds],
  };
}

// A view saved by another version may name columns this one doesn't know, which
// would otherwise break the filter menu.
export function parseView(json: string): SavedView {
  try {
    const view = JSON.parse(json) as Partial<SavedView>;
    return {
      search: typeof view.search === "string" ? view.search : "",
      columnFilters: Array.isArray(view.columnFilters)
        ? view.columnFilters.filter((f) => getColumnConfig(f.column))
        : [],
      collectionIds: Array.isArray(view.collectionIds)
        ? view.collectionIds.filter((id) => typeof id === "number")
        : [],
    };
  } catch {
    return EMPTY_VIEW;
  }
}

// Key order differs with how a filter was edited, so compare fields, not JSON.
function canonical({ search, columnFilters, collectionIds }: SavedView) {
  return JSON.stringify([
    search.trim(),
    columnFilters.map(({ column, operator, value, values, unit }) => [
      column,
      operator,
      value,
      values,
      unit,
    ]),
    [...collectionIds].sort((a, b) => a - b),
  ]);
}

export function viewsEqual(a: SavedView, b: SavedView): boolean {
  return canonical(a) === canonical(b);
}
