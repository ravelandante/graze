import { beforeEach, expect, it, vi } from "vitest";
import * as db from "@lib/db";
import type { ColumnFilter } from "@lib/filterColumns";
import { filterRecordings, recordingsInScope } from "@lib/recordingViews";
import { recording } from "../test/recording";
import { useStore } from ".";

vi.mock("@lib/db");

const state = useStore.getState;
const collection = {
  id: 4,
  name: "Field trip",
  description: null,
  createdAt: "2026-06-16",
};

function visibleIds() {
  const {
    recordings,
    scope,
    memberships,
    filterCollectionIds,
    columnFilters,
    searchQuery,
  } = state();
  return filterRecordings(
    recordingsInScope(recordings, scope, memberships),
    memberships,
    filterCollectionIds,
    columnFilters,
    searchQuery,
  ).map(({ id }) => id);
}

beforeEach(() => {
  vi.resetAllMocks();
  useStore.setState(useStore.getInitialState(), true);
  useStore.setState({ collections: [collection] });
});

it("adds and removes recordings from a collection and its reverse membership", async () => {
  const take = recording(1);
  useStore.setState({ recordings: [take, recording(2)] });
  state().setScope({ kind: "collection", id: collection.id });

  await state().addRecordingsToCollection([take.id, take.id], collection.id);
  expect(db.setCollectionMembership).toHaveBeenCalledWith(
    [take.id],
    collection.id,
    true,
  );
  expect(visibleIds()).toEqual([take.id]);
  expect(state().recordingMemberships.get(take.id)).toEqual(
    new Set([collection.id]),
  );

  await state().removeRecordingsFromCollection([take.id], collection.id);
  expect(db.setCollectionMembership).toHaveBeenLastCalledWith(
    [take.id],
    collection.id,
    false,
  );
  expect(visibleIds()).toEqual([]);
  expect(state().recordingMemberships.has(take.id)).toBe(false);
});

it("restores a saved view and applies its search and filters to current library recordings", async () => {
  const fields = { title: "Tin roof", tags: ["rain"], country: "South Africa" };
  const columnFilters: ColumnFilter[] = [
    {
      column: "country",
      operator: "is_any_of",
      value: "",
      values: ["South Africa"],
    },
  ];
  const search = "RAIN roof";
  const saved = {
    id: 9,
    name: "Rain",
    view: { search, columnFilters, collectionIds: [collection.id] },
  };
  useStore.setState({
    recordings: [
      recording(1, fields),
      recording(2, { ...fields, title: "Forest" }),
      recording(3, { ...fields, country: "United Kingdom" }),
      recording(4, fields),
      recording(5, { ...fields, status: "inbox" }),
    ],
    memberships: new Map([[collection.id, new Set([1, 2, 3, 5])]]),
  });
  vi.mocked(db.insertDynamicCollection).mockResolvedValue(saved.id);
  vi.mocked(db.fetchDynamicCollections).mockResolvedValue([saved]);
  state().setSearchQuery(`  ${search}  `);
  state().setColumnFilters(columnFilters);
  state().setFilterCollectionIds(new Set([collection.id]));

  await state().saveDynamicCollection(saved.name);
  expect(db.insertDynamicCollection).toHaveBeenCalledWith(
    saved.name,
    saved.view,
  );
  expect(state().scope).toEqual({ kind: "dynamic", id: saved.id });
  expect(visibleIds()).toEqual([1]);

  state().setScope({ kind: "library" });
  expect(visibleIds()).toEqual([1, 2, 3, 4]);
  state().openDynamicCollection(saved.id);
  expect(visibleIds()).toEqual([1]);
});
