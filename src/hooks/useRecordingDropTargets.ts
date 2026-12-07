import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { draggedRecordingIds } from "./useRecordingSelection";

const TARGET_ATTRIBUTE = "data-recording-drop-target";

function targetAt(position: { x: number; y: number }): number | null {
  // Drag positions are physical pixels relative to the webview.
  const element = document
    .elementFromPoint(
      position.x / window.devicePixelRatio,
      position.y / window.devicePixelRatio,
    )
    ?.closest(`[${TARGET_ATTRIBUTE}]`);
  const id = Number(element?.getAttribute(TARGET_ATTRIBUTE));
  return element && Number.isSafeInteger(id) ? id : null;
}

export function useRecordingDropTargets(
  onDrop: (recordingIds: number[], targetId: number) => void,
) {
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const onDropRef = useRef(onDrop);
  useEffect(() => {
    onDropRef.current = onDrop;
  });

  useEffect(() => {
    // Only drags of Graze recordings count; files from other apps are ignored.
    let ids: number[] | null = null;
    const listening = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "enter") {
        ids = draggedRecordingIds(payload.paths);
      }
      if (payload.type === "leave" || !ids) {
        setDragOverId(null);
        return;
      }
      const target = targetAt(payload.position);
      if (payload.type === "drop") {
        setDragOverId(null);
        if (target !== null) onDropRef.current(ids, target);
        ids = null;
      } else {
        setDragOverId(target);
      }
    });
    return () => {
      void listening.then((unlisten) => unlisten());
    };
  }, []);

  function getDropProps(targetId: number) {
    return { [TARGET_ATTRIBUTE]: targetId };
  }

  return { dragOverId, getDropProps };
}
