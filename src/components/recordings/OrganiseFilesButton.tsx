import { useState } from "react";
import { Modal } from "@components/common/Modal";
import {
  previewOrganiseMoves,
  type OrganisePreview,
  type OrganiseResult,
} from "@lib/organise";
import { loadOrganiseTemplate } from "@lib/settings";
import { useStore } from "@store";

export function OrganiseFilesButton() {
  const hasRecordings = useStore((s) =>
    s.recordings.some(
      ({ status, presence }) => status === "library" && presence === "present",
    ),
  );
  const applyMoves = useStore((s) => s.applyOrganiseMoves);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [template, setTemplate] = useState("");
  const [preview, setPreview] = useState<OrganisePreview>();
  const [result, setResult] = useState<OrganiseResult>();
  const [error, setError] = useState<string>();

  async function loadPreview() {
    const savedTemplate = loadOrganiseTemplate();
    setIsOpen(true);
    setIsLoading(true);
    setTemplate(savedTemplate);
    setError(undefined);
    setPreview(undefined);
    setResult(undefined);
    try {
      setPreview(await previewOrganiseMoves(savedTemplate));
    } catch (error) {
      setError(String(error));
    } finally {
      setIsLoading(false);
    }
  }

  async function apply() {
    if (!preview?.moves.length || isApplying) return;
    setIsApplying(true);
    try {
      setResult(await applyMoves(template, preview.moves));
    } catch (error) {
      setError(String(error));
    } finally {
      setIsApplying(false);
    }
  }

  const busy = isLoading || isApplying;
  const moveCount = preview?.moves.length ?? 0;
  const canApply = !error && !result && moveCount > 0;
  const issues = [...(preview?.issues ?? []), ...(result?.issues ?? [])];

  return (
    <>
      <button
        type="button"
        disabled={!hasRecordings}
        onClick={() => void loadPreview()}
        className="rounded px-2 py-0.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent"
      >
        Organise files…
      </button>
      {isOpen && (
        <Modal
          title="Organise files"
          wide
          onClose={() => {
            if (!busy) setIsOpen(false);
          }}
        >
          <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
              {isLoading && (
                <p role="status" className="text-sm text-zinc-300">
                  Preparing preview…
                </p>
              )}
              {error && (
                <p role="alert" className="text-sm text-red-300">
                  {error}
                </p>
              )}
              {!error &&
                preview &&
                !result &&
                (preview.moves.length ? (
                  <>
                    <p className="text-sm text-zinc-300">
                      Review the moves for kept recordings across your library
                      folders.
                    </p>
                    <table className="w-full table-fixed text-left text-xs">
                      <thead className="border-b border-zinc-700 text-zinc-400">
                        <tr>
                          <th
                            scope="col"
                            className="w-1/2 pb-2 pr-3 font-medium"
                          >
                            Current path
                          </th>
                          <th scope="col" className="w-1/2 pb-2 font-medium">
                            New path
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800 text-zinc-200">
                        {preview.moves.map(({ id, fromPath, toPath }) => (
                          <tr key={id} className="align-top">
                            <td className="py-2 pr-3 wrap-anywhere">
                              {fromPath}
                            </td>
                            <td className="py-2 wrap-anywhere">{toPath}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                ) : (
                  <p className="text-sm text-zinc-300">
                    No file moves are available.
                  </p>
                ))}
              {result && (
                <p role="status" className="text-sm text-zinc-200">
                  Moved {result.moved.length}{" "}
                  {result.moved.length === 1 ? "recording" : "recordings"}.
                </p>
              )}
              {issues.length > 0 && (
                <div className="space-y-2 text-xs text-amber-300">
                  <h3 className="font-medium">
                    {issues.length}{" "}
                    {issues.length === 1 ? "file could" : "files could"} not be
                    moved
                  </h3>
                  <ul className="space-y-2">
                    {issues.map(({ path, error }) => (
                      <li key={path} className="wrap-anywhere">
                        <div className="text-zinc-200">{path}</div>
                        <div>{error}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-zinc-800 px-5 py-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => setIsOpen(false)}
                className="rounded px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
              >
                {canApply ? "Cancel" : "Close"}
              </button>
              {error && (
                <button
                  type="button"
                  onClick={() => void loadPreview()}
                  className="rounded bg-zinc-700 px-3 py-1.5 text-sm text-white hover:bg-zinc-600"
                >
                  Refresh preview
                </button>
              )}
              {canApply && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void apply()}
                  className="rounded bg-zinc-700 px-3 py-1.5 text-sm text-white hover:bg-zinc-600 disabled:opacity-50"
                >
                  {isApplying
                    ? "Moving…"
                    : `Move ${moveCount} ${moveCount === 1 ? "file" : "files"}`}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
