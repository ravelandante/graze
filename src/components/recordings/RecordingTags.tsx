import { useMemo, useState, type Ref } from "react";
import { X } from "lucide-react";
import { useStore } from "@store";
import type { Recording } from "@types";
import { CatalogueTextField } from "./CatalogueTextField";

export function RecordingTags({
  recording,
  inputRef,
}: {
  recording: Recording;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const recordings = useStore((state) => state.recordings);
  const setRecordingTag = useStore((state) => state.setRecordingTag);
  const [draft, setDraft] = useState("");
  const options = useMemo(() => {
    const names = new Set(recordings.flatMap((row) => row.tags));
    for (const tag of recording.tags) names.delete(tag);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [recordings, recording.tags]);

  async function addTag(name: string) {
    const tag = name.trim();
    if (!tag) return;
    if (await setRecordingTag(recording.id, tag, true)) {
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
      {recording.tags.length > 0 && (
        <ul aria-label="Recording tags" className="flex flex-wrap gap-1.5">
          {recording.tags.map((tag) => (
            <li
              key={tag}
              className="flex min-w-0 items-center gap-1 rounded bg-zinc-800 pl-2 text-xs text-zinc-200"
            >
              <span className="break-all">{tag}</span>
              <button
                type="button"
                aria-label={`Remove tag ${tag}`}
                onClick={() => void setRecordingTag(recording.id, tag, false)}
                className="shrink-0 rounded p-1.5 text-zinc-400 hover:bg-zinc-700 hover:text-white"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
