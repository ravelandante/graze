import { useId } from "react";
import { X } from "lucide-react";
import { useStore } from "@store";

export function RecordingCollections({ recordingId }: { recordingId: number }) {
  const collections = useStore((s) => s.collections);
  const memberships = useStore((s) => s.recordingMemberships.get(recordingId));
  const addRecordingsToCollection = useStore(
    (s) => s.addRecordingsToCollection,
  );
  const removeRecordingsFromCollection = useStore(
    (s) => s.removeRecordingsFromCollection,
  );
  const selectId = useId();
  const joined = collections.filter(({ id }) => memberships?.has(id));
  const available = collections.filter(({ id }) => !memberships?.has(id));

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
              [recordingId],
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
            <li
              key={id}
              className="flex min-w-0 items-center gap-1 rounded bg-zinc-800 pl-2 text-xs text-zinc-200"
            >
              <span className="break-all">{name}</span>
              <button
                type="button"
                aria-label={`Remove from collection ${name}`}
                onClick={() =>
                  void removeRecordingsFromCollection([recordingId], id)
                }
                className="shrink-0 rounded p-1.5 text-zinc-400 hover:bg-zinc-700 hover:text-white"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
