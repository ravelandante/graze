import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { loadOrganiseTemplate, loadSetting, saveSetting } from "@lib/settings";
import { useStore } from "@store";

type Preview = {
  template: string;
  recordingId: number | null;
} & ({ path: string | null } | { error: string });

export function OrganiseTemplateSetting() {
  const [savedTemplate, setSavedTemplate] = useState(loadOrganiseTemplate);
  const [draft, setDraft] = useState(savedTemplate);
  const [preview, setPreview] = useState<Preview>();
  const example = useStore(({ recordings, selectedRecordingId }) => {
    return (
      recordings.find((recording) => recording.id === selectedRecordingId) ??
      recordings.find(
        ({ status, presence }) =>
          status === "library" && presence === "present",
      ) ??
      recordings.find(({ presence }) => presence === "present") ??
      recordings[0]
    );
  });
  const recordingId = example?.id ?? null;
  const template = draft.trim();

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void invoke<string | null>("preview_organise_template", {
        template,
        recordingId,
      }).then(
        (path) => {
          if (active) setPreview({ template, recordingId, path });
        },
        (error: unknown) => {
          if (active)
            setPreview({ template, recordingId, error: String(error) });
        },
      );
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [template, recordingId, example]);

  const current =
    preview?.template === template && preview.recordingId === recordingId
      ? preview
      : undefined;
  const error = current && "error" in current ? current.error : undefined;
  const path = current && "path" in current ? current.path : null;

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!current || error || savedTemplate === template) return;
        saveSetting("organiseTemplate", template);
        setSavedTemplate(template);
      }}
    >
      <div className="space-y-1.5">
        <label
          htmlFor="organise-template"
          className="text-sm font-semibold text-white"
        >
          Organise path template
        </label>
        <input
          id="organise-template"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          aria-describedby="organise-template-help organise-template-preview"
          aria-invalid={Boolean(error)}
          autoCapitalize="off"
          spellCheck={false}
          className="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5 font-mono text-sm text-white"
        />
        <p
          id="organise-template-help"
          className="text-xs leading-relaxed text-zinc-400"
        >
          Use <code>/</code> to create folders. Available tokens are{" "}
          <code>
            {
              "{year} {month} {date} {time} {title} {location} {region} {country} {device} {mic} {original}"
            }
          </code>
          . Graze adds the file extension.
        </p>
      </div>
      <div
        id="organise-template-preview"
        aria-live="polite"
        className="space-y-1 text-xs"
      >
        {error ? (
          <p className="text-red-400">{error}</p>
        ) : path && example ? (
          <>
            <p className="text-zinc-400">Example from {example.fileName}</p>
            <code className="block wrap-anywhere text-sm text-zinc-200">
              {path}
            </code>
          </>
        ) : (
          <p className="text-zinc-400">
            {current
              ? "Add a recording to see an example."
              : "Updating example…"}
          </p>
        )}
      </div>
      <button
        type="submit"
        disabled={!current || Boolean(error) || savedTemplate === template}
        className="rounded bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white enabled:cursor-pointer enabled:hover:bg-zinc-700 disabled:opacity-50"
      >
        Save template
      </button>
      <div className="space-y-1 border-t border-zinc-800 pt-3">
        <label className="flex items-center justify-between gap-4 text-sm font-semibold text-white">
          Automatically organise files
          <input
            type="checkbox"
            defaultChecked={loadSetting("autoOrganise", false) === true}
            aria-describedby="auto-organise-description"
            onChange={({ currentTarget }) =>
              saveSetting("autoOrganise", currentTarget.checked)
            }
          />
        </label>
        <p id="auto-organise-description" className="text-xs text-zinc-400">
          Use the saved template when you keep a recording or edit its details
          in a way that changes the path.
        </p>
      </div>
    </form>
  );
}
