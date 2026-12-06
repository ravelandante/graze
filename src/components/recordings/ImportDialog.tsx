import { useEffect, useState } from "react";
import { Modal } from "@components/common/Modal";
import { previewImport, type ImportPreview } from "@lib/ingest";
import { loadImportDestination } from "@lib/settings";
import { useStore } from "@store";

export function ImportDialog({
  source,
  onClose,
}: {
  source: string;
  onClose: () => void;
}) {
  const importRecordings = useStore((s) => s.importRecordings);
  const [template] = useState(loadImportDestination);
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<ImportPreview>();
  const [error, setError] = useState<string>();
  const [isImporting, setIsImporting] = useState(false);

  useEffect(() => {
    let active = true;
    void previewImport(source, template).then(
      (result) => {
        if (active) setPreview(result);
      },
      (error: unknown) => {
        if (active) setError(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, [source, template, attempt]);

  function refresh() {
    setPreview(undefined);
    setError(undefined);
    setAttempt((current) => current + 1);
  }

  async function apply() {
    if (!preview?.newCount || isImporting || error) return;
    setIsImporting(true);
    try {
      await importRecordings(source, template, preview.revision);
      onClose();
    } catch (error) {
      setError(String(error));
      setIsImporting(false);
    }
  }

  const canImport = !error && Boolean(preview?.newCount);
  const closeLabel = canImport || (!preview && !error) ? "Cancel" : "Close";

  return (
    <Modal
      title="Import recordings"
      onClose={() => {
        if (!isImporting) onClose();
      }}
    >
      <p className="mb-3 wrap-anywhere text-xs text-zinc-400">{source}</p>
      {error ? (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      ) : preview ? (
        <div role="status" className="space-y-1 text-sm text-zinc-300">
          <p>{preview.newCount} new</p>
          <p>
            {preview.skippedCount}{" "}
            {preview.skippedCount === 1 ? "duplicate" : "duplicates"} to skip
          </p>
          {preview.newCount === 0 && preview.skippedCount === 0 && (
            <p>No WAV or MP3 files found in this folder.</p>
          )}
        </div>
      ) : (
        <p role="status" className="text-sm text-zinc-300">
          Checking recordings…
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          disabled={isImporting}
          onClick={onClose}
          className="rounded px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
        >
          {closeLabel}
        </button>
        {error && (
          <button
            type="button"
            onClick={refresh}
            className="rounded bg-zinc-700 px-3 py-1.5 text-sm text-white hover:bg-zinc-600"
          >
            Refresh preview
          </button>
        )}
        {canImport && (
          <button
            type="button"
            disabled={isImporting}
            onClick={() => void apply()}
            className="rounded bg-zinc-700 px-3 py-1.5 text-sm text-white hover:bg-zinc-600 disabled:opacity-50"
          >
            {isImporting ? "Importing…" : "Import"}
          </button>
        )}
      </div>
    </Modal>
  );
}
