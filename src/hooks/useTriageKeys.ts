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
      const { selectedRecordingId, selectedIds, scope, setRecordingsStatus } =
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
        if (!status) return;
        // Selected recordings hidden by a filter or search are left alone.
        const selected = ids.filter((id) => selectedIds.has(id));
        const targets = new Set(
          selected.length > 0 ? selected : index === -1 ? [] : [ids[index]],
        );
        if (targets.size === 0) return;
        e.preventDefault();
        const first = ids.findIndex((id) => targets.has(id));
        const remaining = ids.filter((id) => !targets.has(id));
        select(remaining[Math.min(first, remaining.length - 1)] ?? null);
        void setRecordingsStatus([...targets], status);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [displayedIds, togglePlay]);
}
