import { startDrag } from "@crabnebula/tauri-plugin-drag";
import { useEffect, useState } from "react";
import { useStore } from "@store";

// Native file drags reach the window as plain paths, so the recordings being dragged
// are kept here for drops onto collections. Missing and offline recordings have no
// file to drag but still join the collection.
let activeDrag: { ids: number[]; paths: string[] } | null = null;

export function draggedRecordingIds(paths: string[]): number[] | null {
  if (!activeDrag || paths.length !== activeDrag.paths.length) return null;
  const dragged = new Set(activeDrag.paths);
  return paths.every((path) => dragged.has(path)) ? activeDrag.ids : null;
}

function dragImage(count: number): string {
  const label = `${count} recording${count !== 1 ? "s" : ""}`;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d")!;
  const font = "12px system-ui, sans-serif";
  context.font = font;
  canvas.width = Math.ceil(context.measureText(label).width) + 22;
  canvas.height = 22;
  context.font = font;
  context.fillStyle = "#3f3f46";
  context.strokeStyle = "#52525b";
  context.beginPath();
  context.roundRect(0.5, 0.5, canvas.width - 1, canvas.height - 1, 6);
  context.fill();
  context.stroke();
  context.fillStyle = "#e4e4e7";
  context.textBaseline = "middle";
  context.fillText(label, 11, canvas.height / 2);
  return canvas.toDataURL("image/png");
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
        // Webview drags cannot leave the window, so a native file drag replaces it.
        e.preventDefault();
        // Drag the whole selection if this recording is part of it, else just this one
        const ids = selectedIds.has(recordingId)
          ? [...selectedIds]
          : [recordingId];
        const byId = new Map(
          useStore.getState().recordings.map((row) => [row.id, row]),
        );
        const paths = ids.flatMap((id) => {
          const recording = byId.get(id);
          return recording?.presence === "present" ? [recording.filePath] : [];
        });
        if (paths.length === 0) return;
        activeDrag = { ids, paths };
        startDrag({
          item: paths,
          icon: dragImage(paths.length),
          mode: "copy",
        }).catch((error: unknown) => {
          console.error("Could not start dragging recordings:", error);
        });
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
