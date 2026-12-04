import { type FormEvent, useId, useMemo, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useStore } from "@store";
import type { Recording, RecordingDetails } from "@types";

const fieldClass =
  "w-full bg-zinc-800 text-sm text-white px-3 py-2 rounded focus:outline-none focus:ring-1 focus:ring-zinc-500";
const labelClass = "block text-xs text-zinc-400 mb-1";
const metadataGrid = "grid w-full grid-cols-[max-content_minmax(0,1fr)]";
const perspectives = ["close", "medium", "distant", "interior", "exterior"];

function suggestions(recordings: Recording[], field: "location" | "mic") {
  const values = recordings
    .map((recording) => recording[field])
    .filter((value): value is string => Boolean(value));
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function MetaRow({
  label,
  value,
}: {
  label: string;
  value: string | number | null;
}) {
  return (
    <>
      <span className="text-xs text-zinc-500 py-1.5 pr-1 border-b border-zinc-800 whitespace-nowrap">
        {label}
      </span>
      <span
        className="text-xs text-zinc-200 py-1.5 pl-2 border-b border-zinc-800 min-w-0"
        style={{ wordBreak: "normal", overflowWrap: "normal" }}
      >
        {value ?? "—"}
      </span>
    </>
  );
}

export function RecordingDetail() {
  const recording = useStore(
    (s) => s.recordings.find((r) => r.id === s.selectedRecordingId) ?? null,
  );
  const saveRecording = useStore((s) => s.saveRecording);

  const recordings = useStore((s) => s.recordings);
  const formId = useId();
  const [draft, setDraft] = useState<Partial<RecordingDetails>>({});
  const [saving, setSaving] = useState(false);
  const locations = useMemo(
    () => suggestions(recordings, "location"),
    [recordings],
  );
  const mics = useMemo(() => suggestions(recordings, "mic"), [recordings]);

  if (!recording) return null;

  const { id } = recording;
  const fields = { ...recording, ...draft };
  const dirty = Object.entries(draft).some(
    ([field, value]) => recording[field as keyof RecordingDetails] !== value,
  );

  function edit(field: keyof RecordingDetails, value: string) {
    setDraft((current) => ({ ...current, [field]: value || null }));
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || saving) return;
    setSaving(true);
    const saved = await saveRecording(id, draft);
    if (saved) setDraft({});
    setSaving(false);
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {recording.presence === "missing" && (
        <div className="px-4 py-2.5 bg-amber-950/50 border-b border-amber-900/50 text-amber-400 text-xs">
          File not found — it may have been moved or deleted.
        </div>
      )}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
        <form onSubmit={handleSave} className="space-y-3">
          <div>
            <label htmlFor={`${formId}-title`} className={labelClass}>
              Title
            </label>
            <input
              id={`${formId}-title`}
              value={fields.title ?? ""}
              disabled={saving}
              onChange={(e) => edit("title", e.target.value)}
              className={fieldClass}
            />
          </div>
          <div>
            <label htmlFor={`${formId}-notes`} className={labelClass}>
              Notes
            </label>
            <textarea
              id={`${formId}-notes`}
              value={fields.notes ?? ""}
              disabled={saving}
              onChange={(e) => edit("notes", e.target.value)}
              rows={4}
              className={fieldClass}
            />
          </div>
          {(
            [
              { field: "location", label: "Location", options: locations },
              { field: "mic", label: "Mic", options: mics },
            ] as const
          ).map(({ field, label, options }) => (
            <div key={field}>
              <label htmlFor={`${formId}-${field}`} className={labelClass}>
                {label}
              </label>
              <input
                id={`${formId}-${field}`}
                list={`${formId}-${field}-options`}
                value={fields[field] ?? ""}
                disabled={saving}
                onChange={(e) => edit(field, e.target.value)}
                className={fieldClass}
              />
              <datalist id={`${formId}-${field}-options`}>
                {options.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </div>
          ))}
          <div>
            <label htmlFor={`${formId}-perspective`} className={labelClass}>
              Perspective
            </label>
            <select
              id={`${formId}-perspective`}
              value={fields.perspective ?? ""}
              disabled={saving}
              onChange={(e) => edit("perspective", e.target.value)}
              className={fieldClass}
            >
              <option value="">None</option>
              {perspectives.map((option) => (
                <option key={option} value={option}>
                  {option[0].toUpperCase() + option.slice(1)}
                </option>
              ))}
            </select>
          </div>
          {dirty && (
            <button
              type="submit"
              disabled={saving}
              className="bg-zinc-700 hover:bg-zinc-600 text-white text-xs px-4 py-2 rounded"
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
          )}
        </form>

        <div className={metadataGrid}>
          <MetaRow label="Device" value={recording.originator} />
          <MetaRow
            label="Recorded at"
            value={
              recording.recordedAt?.replace("T", " ").replace(/Z$/, " UTC") ??
              null
            }
          />
        </div>

        <details>
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wider text-zinc-400">
            File info
          </summary>
          <div className={`${metadataGrid} mt-2`}>
            <MetaRow label="File" value={recording.fileName} />
            <span className="text-xs text-zinc-500 py-1.5 pr-1 border-b border-zinc-800 whitespace-nowrap">
              Path
            </span>
            <button
              onClick={() => revealItemInDir(recording.filePath)}
              className="text-xs text-zinc-200 py-1.5 pl-2 border-b border-zinc-800 min-w-0 text-left truncate hover:text-white hover:underline cursor-pointer"
              title={recording.filePath}
            >
              {recording.filePath}
            </button>
            <MetaRow
              label="Format"
              value={recording.format?.toUpperCase() ?? null}
            />
            <MetaRow
              label="Sample rate"
              value={recording.sampleRate ? `${recording.sampleRate} Hz` : null}
            />
            <MetaRow
              label="Bit depth"
              value={recording.bitDepth ? `${recording.bitDepth}-bit` : null}
            />
            <MetaRow label="Channels" value={recording.channels} />
          </div>
        </details>
      </div>
    </div>
  );
}
