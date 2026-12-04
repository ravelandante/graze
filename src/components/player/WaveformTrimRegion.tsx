import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { TrimAudition } from "@hooks/useTrimAudition";
import type { TrimRegion } from "@hooks/useTrim";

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
  region: TrimRegion | null;
  editable: boolean;
  audition: TrimAudition | null;
  onSetRegion: (region: TrimRegion) => void;
  onSeek: (fraction: number) => void;
}

export function WaveformTrimRegion({
  duration,
  region,
  editable,
  audition,
  onSetRegion,
  onSeek,
}: Props) {
  const gesture = useRef<Gesture | null>(null);
  const [draft, setDraft] = useState<TrimRegion | null>(null);
  const visible = draft ?? region;
  const playhead = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!audition) return;
    let frame = 0;
    function draw() {
      if (!audition || !playhead.current) return;
      const time = Math.min(
        audition.span.end,
        audition.span.start + audition.player.currentTime,
      );
      playhead.current.style.left = `${(100 * time) / duration}%`;
      frame = requestAnimationFrame(draw);
    }
    draw();
    return () => cancelAnimationFrame(frame);
  }, [audition, duration]);

  function timeAt(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - left) / width)) * duration;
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
    const edge = (event.target as HTMLElement)
      .closest("[data-trim-edge]")
      ?.getAttribute("data-trim-edge");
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
      aria-hidden="true"
      onPointerDown={editable ? pointerDown : undefined}
      onPointerMove={editable ? pointerMove : undefined}
      onPointerUp={editable ? pointerUp : undefined}
      onLostPointerCapture={() => {
        gesture.current = null;
        setDraft(null);
      }}
    >
      {visible && (
        <>
          <div
            className="pointer-events-none absolute inset-y-0 bg-amber-400/15"
            style={{
              left: `${(visible.start / duration) * 100}%`,
              right: `${100 - (visible.end / duration) * 100}%`,
            }}
          />
          {(["start", "end"] as const).map((edge) => (
            <div
              key={edge}
              data-trim-edge={edge}
              className="absolute inset-y-0 grid w-3 cursor-ew-resize"
              style={{
                left: `clamp(0px, calc(${(visible[edge] / duration) * 100}% - 6px), calc(100% - 12px))`,
              }}
            >
              <div className="w-px justify-self-center bg-amber-400" />
            </div>
          ))}
        </>
      )}
      {audition && (
        <div
          ref={playhead}
          className="pointer-events-none absolute inset-y-0 w-px bg-white"
        />
      )}
    </div>
  );
}
