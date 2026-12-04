import { Fragment, useRef, useState, type PointerEvent } from "react";
import type { TrimRegion } from "@hooks/useTrim";
import { trimNudge } from "./trimNudge";

type Gesture = {
  pointer: number;
  x: number;
  time: number;
  edge: keyof TrimRegion | null;
  original: TrimRegion | null;
  moved: boolean;
};

interface Props {
  duration: number;
  viewport: TrimRegion;
  region: TrimRegion | null;
  editable: boolean;
  onSetRegion: (region: TrimRegion) => void;
  onEditPoint: (edge: keyof TrimRegion, time: number) => void;
  getNudgeStep: () => number;
  onSeek: (fraction: number) => void;
}

export function WaveformTrimRegion({
  duration,
  viewport,
  region,
  editable,
  onSetRegion,
  onEditPoint,
  getNudgeStep,
  onSeek,
}: Props) {
  const gesture = useRef<Gesture | null>(null);
  const [draft, setDraft] = useState<TrimRegion | null>(null);
  const visible = draft ?? region;
  const span = viewport.end - viewport.start;
  const fractionAt = (time: number) => (time - viewport.start) / span;

  function timeAt(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (event.clientX - left) / width));
    return viewport.start + fraction * span;
  }

  function dragRegion(
    event: PointerEvent<HTMLDivElement>,
    start: Gesture,
  ): TrimRegion {
    const time = timeAt(event);
    const { edge, original } = start;
    if (original && edge === "start") {
      return { ...original, start: Math.min(time, original.end) };
    }
    if (original && edge === "end") {
      return { ...original, end: Math.max(time, original.start) };
    }
    if (original && start.time > original.start && start.time < original.end) {
      const length = original.end - original.start;
      const position = Math.max(
        0,
        Math.min(duration - length, original.start + time - start.time),
      );
      return { start: position, end: position + length };
    }
    return {
      start: Math.min(start.time, time),
      end: Math.max(start.time, time),
    };
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || gesture.current) return;
    const marker = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-trim-edge]",
    );
    const edge = marker?.dataset.trimEdge;
    if (marker) {
      marker.focus({ preventScroll: true });
    } else if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    gesture.current = {
      pointer: event.pointerId,
      x: event.clientX,
      time: timeAt(event),
      edge: edge === "start" || edge === "end" ? edge : null,
      original: region,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (start?.pointer !== event.pointerId) return;
    if (start.moved || Math.abs(event.clientX - start.x) >= 4) {
      start.moved = true;
      setDraft(dragRegion(event, start));
    }
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (start?.pointer !== event.pointerId) return;
    if (start.moved || Math.abs(event.clientX - start.x) >= 4) {
      onSetRegion(dragRegion(event, start));
    } else {
      onSeek(timeAt(event) / duration);
    }
    gesture.current = null;
    setDraft(null);
  }

  return (
    <div
      className={`absolute inset-0 z-10 ${editable ? "touch-none select-none" : "pointer-events-none"}`}
      onPointerDown={editable ? pointerDown : undefined}
      onPointerMove={editable ? pointerMove : undefined}
      onPointerUp={editable ? pointerUp : undefined}
      onLostPointerCapture={() => {
        gesture.current = null;
        setDraft(null);
      }}
    >
      {visible &&
        visible.end >= viewport.start &&
        visible.start <= viewport.end && (
          <>
            <div
              className="pointer-events-none absolute inset-y-0 bg-amber-400/15"
              style={{
                left: `${Math.max(0, fractionAt(visible.start) * 100)}%`,
                right: `${Math.max(0, 100 - fractionAt(visible.end) * 100)}%`,
              }}
            />
            {(["start", "end"] as const).map((edge) => {
              const fraction = fractionAt(visible[edge]);
              if (fraction < 0 || fraction > 1) return null;
              const position = `${fraction * 100}%`;
              return (
                <Fragment key={edge}>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!editable}
                    aria-label={
                      edge === "start" ? "Trim in marker" : "Trim out marker"
                    }
                    data-trim-edge={edge}
                    className="absolute inset-y-0 w-3 cursor-ew-resize focus-visible:outline focus-visible:outline-amber-500"
                    onKeyDown={(event) => {
                      const nudge = trimNudge(event, getNudgeStep);
                      if (nudge) {
                        event.preventDefault();
                        onEditPoint(edge, visible[edge] + nudge);
                      }
                    }}
                    style={{
                      left: `clamp(0px, calc(${position} - 6px), calc(100% - 12px))`,
                    }}
                  />
                  <div
                    data-trim-line={edge}
                    className="pointer-events-none absolute inset-y-0 w-px bg-amber-400"
                    style={{
                      left: `clamp(0px, calc(${position} - 0.5px), calc(100% - 1px))`,
                    }}
                  />
                </Fragment>
              );
            })}
          </>
        )}
    </div>
  );
}
