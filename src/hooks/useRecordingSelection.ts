import { useEffect, useState } from "react";
import { useStore } from "@store";

export const RECORDING_DRAG_TYPE = "application/graze-recordings";

function createDragGhost(count: number): HTMLElement {
  const el = document.createElement("div");
  el.style.cssText =
    "position:fixed;top:-100px;left:-100px;background:#3f3f46;color:#e4e4e7;" +
    "border:1px solid #52525b;border-radius:6px;padding:3px 10px;" +
    "font-size:12px;font-family:system-ui,sans-serif;white-space:nowrap;pointer-events:none;";
  el.textContent = `${count} recording${count !== 1 ? "s" : ""}`;
  document.body.appendChild(el);
  return el;
}

export function useRecordingSelection(displayedIds: number[]) {
  const selectedIds = useStore((s) => s.selectedIds);
  const setSelectedRecordingId = useStore((s) => s.setSelectedRecordingId);
  const [anchorId, setAnchorId] = useState<number | null>(null);

  useEffect(() => {
    if (anchorId !== null && !displayedIds.includes(anchorId))
      setAnchorId(null);
  }, [anchorId, displayedIds]);

  function handleClick(e: React.MouseEvent, recordingId: number) {
    const anchorIdx =
      e.shiftKey && anchorId !== null ? displayedIds.indexOf(anchorId) : -1;
    if (anchorIdx !== -1) {
      const clickIdx = displayedIds.indexOf(recordingId);
      const [lo, hi] = [
        Math.min(anchorIdx, clickIdx),
        Math.max(anchorIdx, clickIdx),
      ];
      setSelectedRecordingId(
        recordingId,
        new Set(displayedIds.slice(lo, hi + 1)),
      );
    } else if (e.metaKey || e.ctrlKey) {
      const next = new Set(selectedIds);
      let activeId: number | null = recordingId;
      if (next.delete(recordingId)) {
        const visible = new Set(displayedIds);
        const current = useStore.getState().selectedRecordingId;
        activeId =
          current !== null && next.has(current) && visible.has(current)
            ? current
            : ([...next].reverse().find((id) => visible.has(id)) ?? null);
      } else {
        next.add(recordingId);
      }
      setSelectedRecordingId(activeId, next);
      setAnchorId(recordingId);
    } else {
      setAnchorId(recordingId);
      setSelectedRecordingId(recordingId, new Set([recordingId]));
    }
  }

  function handleMouseDown(e: React.MouseEvent) {
    if (e.shiftKey || e.metaKey || e.ctrlKey) e.preventDefault();
  }

  function getDragProps(recordingId: number) {
    return {
      draggable: true,
      onDragStart(e: React.DragEvent) {
        // Drag the whole selection if this recording is part of it, else just this one
        const dragIds = selectedIds.has(recordingId)
          ? selectedIds
          : new Set([recordingId]);
        e.dataTransfer.setData(
          RECORDING_DRAG_TYPE,
          JSON.stringify([...dragIds]),
        );
        e.dataTransfer.effectAllowed = "copy";
        const ghost = createDragGhost(dragIds.size);
        e.dataTransfer.setDragImage(ghost, 10, 10);
        setTimeout(() => ghost.remove(), 0);
      },
    };
  }

  return {
    selectedIds,
    handleClick,
    handleMouseDown,
    getDragProps,
  };
}
