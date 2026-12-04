import { useMemo, useState, type Ref } from "react";
import { useStore } from "@store";
import type { Recording } from "@types";
import { CatalogueChip } from "./CatalogueChip";
import { CatalogueTextField } from "./CatalogueTextField";

export function RecordingTags({
  selection,
  inputRef,
}: {
  selection: Recording[];
  inputRef?: Ref<HTMLInputElement>;
}) {
  const recordings = useStore((state) => state.recordings);
  const setRecordingsTag = useStore((state) => state.setRecordingsTag);
  const [draft, setDraft] = useState("");
  const counts = new Map<string, number>();
  for (const { tags } of selection) {
    for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const names = useMemo(
    () =>
      [...new Set(recordings.flatMap((row) => row.tags))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [recordings],
  );
  const options = names.filter((tag) => counts.get(tag) !== selection.length);
  const ids = selection.map(({ id }) => id);

  async function addTag(name: string) {
    const tag = name.trim();
    if (!tag) return;
    if (await setRecordingsTag(ids, tag, true)) {
      setDraft((current) => (current === draft ? "" : current));
    }
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void addTag(draft);
      }}
    >
      <div className="flex items-end gap-2">
        <CatalogueTextField
          label="Tags"
          value={draft}
          options={options}
          inputRef={inputRef}
          onChange={setDraft}
          onSelect={(name) => void addTag(name)}
        />
        <button
          type="submit"
          disabled={!draft.trim()}
          className="rounded bg-zinc-700 px-3 py-2 text-sm text-white hover:bg-zinc-600 disabled:opacity-40"
        >
          Add tag
        </button>
      </div>
      {counts.size > 0 && (
        <ul aria-label="Recording tags" className="flex flex-wrap gap-1.5">
          {[...counts.keys()]
            .sort((a, b) => a.localeCompare(b))
            .map((tag) => (
              <CatalogueChip
                key={tag}
                name={tag}
                mixed={counts.get(tag) !== selection.length}
                removeLabel={`Remove tag ${tag}`}
                onRemove={() => void setRecordingsTag(ids, tag, false)}
              />
            ))}
        </ul>
      )}
    </form>
  );
}
