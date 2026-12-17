import { useMemo, useState } from "react";
import { DEFAULT_TITLE_PATTERN, loadSetting, saveSetting } from "@lib/settings";
import {
  emptyTitles,
  parseTitlePattern,
  renderTitle,
  retitles,
} from "@lib/titles";
import { Modal } from "@components/common/Modal";
import { useStore } from "@store";

export function TitlePatternSetting() {
  const titlePattern = useStore((s) => s.titlePattern);
  const setTitlePattern = useStore((s) => s.setTitlePattern);
  const retitleRecordings = useStore((s) => s.retitleRecordings);
  const fillEmptyTitles = useStore((s) => s.fillEmptyTitles);
  const recordings = useStore((s) => s.recordings);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [confirmingFill, setConfirmingFill] = useState(false);
  const untitled = useMemo(
    () => (titlePattern ? emptyTitles(recordings, titlePattern).size : 0),
    [recordings, titlePattern],
  );
  // Kept while the switch is off, so turning it back on restores the pattern.
  const [savedPattern, setSavedPattern] = useState(() =>
    loadSetting("titlePattern", DEFAULT_TITLE_PATTERN),
  );
  const [draft, setDraft] = useState(savedPattern);
  const example = useStore(
    ({ recordings, selectedRecordingId }) =>
      recordings.find((recording) => recording.id === selectedRecordingId) ??
      recordings[0],
  );
  const pattern = draft.trim();
  const on = titlePattern !== null;

  let error: string | undefined;
  try {
    parseTitlePattern(pattern);
  } catch (caught) {
    error = (caught as Error).message;
  }
  const title = example && !error ? renderTitle(pattern, example) : null;

  function save(retitle: boolean) {
    setConfirming(null);
    if (on) setTitlePattern(pattern, true);
    else saveSetting("titlePattern", pattern);
    setSavedPattern(pattern);
    if (retitle) void retitleRecordings(savedPattern, pattern);
  }

  return (
    <form
      className="space-y-3 border-t border-zinc-800 pt-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (error || savedPattern === pattern) return;
        const count = on ? retitles(recordings, savedPattern, pattern).size : 0;
        if (count) setConfirming(count);
        else save(false);
      }}
    >
      <div className="space-y-1">
        <label className="flex items-center justify-between gap-4 text-sm font-semibold text-white">
          Automatically title recordings
          <input
            type="checkbox"
            checked={on}
            aria-describedby="auto-titles-description"
            onChange={({ currentTarget }) =>
              setTitlePattern(savedPattern, currentTarget.checked)
            }
          />
        </label>
        <p id="auto-titles-description" className="text-xs text-zinc-400">
          Give untitled recordings a title from the pattern below. Inbox
          recordings show it until you keep them.
        </p>
      </div>
      <div className="space-y-1.5">
        <label
          htmlFor="title-pattern"
          className="text-sm font-semibold text-white"
        >
          Title pattern
        </label>
        <input
          id="title-pattern"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          aria-describedby="title-pattern-help title-pattern-preview"
          aria-invalid={Boolean(error)}
          autoCapitalize="off"
          spellCheck={false}
          className="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5 font-mono text-sm text-white"
        />
        <p
          id="title-pattern-help"
          className="text-xs leading-relaxed text-zinc-400"
        >
          Available tokens are{" "}
          <code>
            {
              "{year} {month} {date} {time} {location} {region} {country} {device} {mic} {original}"
            }
          </code>
          . Empty tokens are left out with their separators.
        </p>
      </div>
      <div
        id="title-pattern-preview"
        aria-live="polite"
        className="space-y-1 text-xs"
      >
        {error ? (
          <p className="text-red-400">{error}</p>
        ) : example ? (
          <>
            <p className="text-zinc-400">Example from {example.fileName}</p>
            {title ? (
              <code className="block wrap-anywhere text-sm text-zinc-200">
                {title}
              </code>
            ) : (
              <p className="text-zinc-400">
                Every token is empty, so this recording stays untitled.
              </p>
            )}
          </>
        ) : (
          <p className="text-zinc-400">Add a recording to see an example.</p>
        )}
      </div>
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={Boolean(error) || savedPattern === pattern}
          className="rounded bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white enabled:cursor-pointer enabled:hover:bg-zinc-700 disabled:opacity-50"
        >
          Save pattern
        </button>
        <button
          type="button"
          disabled={!untitled}
          onClick={() => setConfirmingFill(true)}
          className="rounded bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white enabled:cursor-pointer enabled:hover:bg-zinc-700 disabled:opacity-50"
        >
          Fill empty titles…
        </button>
      </div>
      {confirmingFill && (
        <Modal
          title="Fill empty titles"
          onClose={() => setConfirmingFill(false)}
        >
          <p className="text-sm text-zinc-300">
            Give {untitled} untitled Library recording
            {untitled === 1 ? "" : "s"} {untitled === 1 ? "its" : "their"}{" "}
            automatic title
            {untitled === 1 ? "" : "s"}?
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmingFill(false)}
              className="rounded px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => {
                setConfirmingFill(false);
                void fillEmptyTitles();
              }}
              className="rounded bg-zinc-700 px-3 py-1.5 text-sm text-white hover:bg-zinc-600"
            >
              Fill titles
            </button>
          </div>
        </Modal>
      )}
      {confirming !== null && (
        <Modal title="Update titles" onClose={() => setConfirming(null)}>
          <p className="text-sm text-zinc-300">
            Update the automatic title{confirming === 1 ? "" : "s"} of{" "}
            {confirming} recording{confirming === 1 ? "" : "s"} to the new
            pattern? Titles left as they are count as typed from then on.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirming(null)}
              className="rounded px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => save(false)}
              className="rounded px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800"
            >
              Keep current titles
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => save(true)}
              className="rounded bg-zinc-700 px-3 py-1.5 text-sm text-white hover:bg-zinc-600"
            >
              Update titles
            </button>
          </div>
        </Modal>
      )}
    </form>
  );
}
