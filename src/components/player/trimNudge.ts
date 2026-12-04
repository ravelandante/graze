import type { KeyboardEvent } from "react";

export function trimNudge(
  event: KeyboardEvent,
  getStep: () => number,
  editing = false,
) {
  if (event.altKey || event.ctrlKey || event.metaKey) return 0;
  switch (event.key) {
    case "ArrowUp":
      return getStep();
    case "ArrowDown":
      return -getStep();
    case "ArrowRight":
      return editing ? 0 : getStep();
    case "ArrowLeft":
      return editing ? 0 : -getStep();
    default:
      return 0;
  }
}
