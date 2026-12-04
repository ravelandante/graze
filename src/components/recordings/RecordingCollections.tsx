import { useId } from "react";
import { useStore } from "@store";
import { CatalogueChip } from "./CatalogueChip";

export function RecordingCollections({
  recordingIds,
}: {
  recordingIds: number[];
}) {
  const collections = useStore((s) => s.collections);
  const memberships = useStore((s) => s.recordingMemberships);
  const addRecordingsToCollection = useStore(
    (s) => s.addRecordingsToCollection,
  );
  const removeRecordingsFromCollection = useStore(
    (s) => s.removeRecordingsFromCollection,
  );
  const selectId = useId();
  const counts = new Map<number, number>();
  for (const recordingId of recordingIds) {
    for (const id of memberships.get(recordingId) ?? []) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  const joined = collections.filter(({ id }) => counts.has(id));
  const available = collections.filter(
    ({ id }) => counts.get(id) !== recordingIds.length,
  );

  return (
    <div className="space-y-2">
      <div>
        <label htmlFor={selectId} className="block text-xs text-zinc-400 mb-1">
          Collections
        </label>
        <select
          id={selectId}
          value=""
          disabled={available.length === 0}
          onChange={(event) => {
            void addRecordingsToCollection(
              recordingIds,
              Number(event.target.value),
            );
          }}
          className="w-full rounded bg-zinc-800 px-3 py-2 text-sm text-white focus:outline-none focus:ring-1 focus:ring-zinc-500 disabled:text-zinc-500"
        >
          <option value="" disabled>
            {collections.length === 0
              ? "No collections yet"
              : available.length === 0
                ? "In all collections"
                : "Add to collection…"}
          </option>
          {available.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {joined.length > 0 && (
        <ul
          aria-label="Recording collections"
          className="flex flex-wrap gap-1.5"
        >
          {joined.map(({ id, name }) => (
            <CatalogueChip
              key={id}
              name={name}
              mixed={counts.get(id) !== recordingIds.length}
              removeLabel={`Remove from collection ${name}`}
              onRemove={() =>
                void removeRecordingsFromCollection(recordingIds, id)
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}
