import { useEffect, type RefObject } from "react";
import { useStore } from "@store";
import type { RecordingStatus, Scope } from "@types";

function isTextEntry(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLSelectElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  return !["button", "checkbox", "radio", "range", "submit"].includes(
    target.type,
  );
}

function decisionFor(key: string, scope: Scope): RecordingStatus | null {
  if (scope.kind === "inbox") {
    if (key === "k") return "library";
    if (key === "x") return "rejected";
  }
  if (scope.kind === "library" && key === "x") return "rejected";
  if (scope.kind === "rejected" && key === "k") return "inbox";
  return null;
}

export function useTriageKeys(
  displayedIds: RefObject<number[]>,
  togglePlay: () => void,
) {
  useEffect(() => {
    function select(id: number | null) {
      useStore.setState({
        selectedIds: id === null ? new Set() : new Set([id]),
      });
      useStore.getState().setSelectedRecordingId(id);
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTextEntry(e.target)) return;
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;

      const ids = displayedIds.current;
      const { selectedRecordingId, scope, setRecordingsStatus } =
        useStore.getState();
      const index =
        selectedRecordingId === null ? -1 : ids.indexOf(selectedRecordingId);
      const key = e.key.toLowerCase();
      // Holding an arrow scrubs through the list; holding K or X must not
      // decide a run of recordings.
      if (e.repeat && key !== "arrowdown" && key !== "arrowup") return;

      if (key === " ") {
        e.preventDefault();
        if (selectedRecordingId !== null) togglePlay();
      } else if (key === "arrowdown" || key === "arrowup") {
        e.preventDefault();
        const next =
          index === -1
            ? 0
            : Math.max(
                0,
                Math.min(
                  ids.length - 1,
                  index + (key === "arrowdown" ? 1 : -1),
                ),
              );
        if (ids[next] !== undefined && next !== index) select(ids[next]);
      } else {
        const status = decisionFor(key, scope);
        if (!status || index === -1) return;
        e.preventDefault();
        const remaining = ids.filter((id) => id !== selectedRecordingId);
        select(remaining[index] ?? remaining[index - 1] ?? null);
        void setRecordingsStatus([ids[index]], status);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [displayedIds, togglePlay]);
}
