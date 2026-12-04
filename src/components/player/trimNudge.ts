import type { KeyboardEvent } from "react";

export function trimNudge(event: KeyboardEvent, editing = false) {
  if (event.altKey || event.ctrlKey || event.metaKey) return 0;
  switch (event.key) {
    case "ArrowUp":
      return 0.001;
    case "ArrowDown":
      return -0.001;
    case "ArrowRight":
      return editing ? 0 : 0.001;
    case "ArrowLeft":
      return editing ? 0 : -0.001;
    default:
      return 0;
  }
}
