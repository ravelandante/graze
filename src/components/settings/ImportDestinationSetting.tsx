import { useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { loadImportDestination, saveSetting } from "@lib/settings";

export function ImportDestinationSetting() {
  const [saved, setSaved] = useState(loadImportDestination);
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const template = draft.trim();

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || template === saved) return;
    setSaving(true);
    setError(undefined);
    try {
      await invoke("validate_import_destination", { template });
      saveSetting("importDestination", template);
      setSaved(template);
    } catch (error) {
      setError(String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="space-y-2 border-b border-zinc-800 pb-5"
      onSubmit={(event) => void save(event)}
    >
      <label
        htmlFor="import-destination"
        className="text-sm font-semibold text-white"
      >
        Import destination
      </label>
      <input
        id="import-destination"
        value={draft}
        disabled={saving}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          setError(undefined);
        }}
        aria-describedby="import-destination-help"
        aria-invalid={Boolean(error)}
        autoCapitalize="off"
        spellCheck={false}
        className="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5 font-mono text-sm text-white"
      />
      <p id="import-destination-help" className="text-xs text-zinc-400">
        Relative to the default library folder. Use <code>/</code> between
        folders and <code>{"{date}"}</code> for the import date.
      </p>
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={saving || template === saved}
        className="rounded bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white enabled:cursor-pointer enabled:hover:bg-zinc-700 disabled:opacity-50"
      >
        Save destination
      </button>
    </form>
  );
}
