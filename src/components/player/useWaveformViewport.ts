import { useEffect, useState, type RefObject } from "react";
import type { TrimRegion } from "@hooks/useTrim";

type PinchEvent = Event & { clientX: number; scale: number };

// The waveform stays mounted across recordings, so a zoom belongs to the
// recording it was made on and is dropped when `source` changes.
export function useWaveformViewport(
  ref: RefObject<HTMLDivElement | null>,
  source: string,
  duration: number,
  enabled: boolean,
) {
  const [zoom, setZoom] = useState<{
    source: string;
    viewport: TrimRegion;
  } | null>(null);
  const viewport = zoom?.source === source ? zoom.viewport : null;

  useEffect(() => {
    const element = ref.current;
    if (!element || !enabled || !Number.isFinite(duration) || duration <= 0)
      return;
    const target = element;
    let pinchScale = 1;

    function setViewport(
      update: (current: TrimRegion | null) => TrimRegion | null,
    ) {
      setZoom((zoom) => {
        const current = zoom?.source === source ? zoom.viewport : null;
        const next = update(current);
        if (next === current) return zoom;
        return next && { source, viewport: next };
      });
    }

    function zoom(factor: number, clientX: number) {
      const bounds = target.getBoundingClientRect();
      const anchor = Math.max(
        0,
        Math.min(1, (clientX - bounds.left) / bounds.width),
      );
      if (!Number.isFinite(anchor) || !Number.isFinite(factor) || factor <= 0)
        return;
      setViewport((current) => {
        const oldSpan = current ? current.end - current.start : duration;
        const span = Math.max(Math.min(0.25, duration), oldSpan * factor);
        if (span >= duration) return null;
        const start = Math.max(
          0,
          Math.min(
            duration - span,
            (current?.start ?? 0) + (oldSpan - span) * anchor,
          ),
        );
        if (current?.start === start && current.end === start + span)
          return current;
        return { start, end: start + span };
      });
    }

    function wheel(event: WheelEvent) {
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? target.clientWidth
            : 1;
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        zoom(Math.exp(event.deltaY * unit * 0.008), event.clientX);
      } else if (target.hasAttribute("data-waveform-zoomed")) {
        event.preventDefault();
        const delta = event.deltaX || event.deltaY;
        const width = target.clientWidth;
        if (width <= 0) return;
        setViewport((current) => {
          if (!current) return current;
          const span = current.end - current.start;
          const start = Math.max(
            0,
            Math.min(
              duration - span,
              current.start + (delta * unit * span) / width,
            ),
          );
          return start === current.start
            ? current
            : { start, end: start + span };
        });
      }
    }

    function beginPinch(event: Event) {
      event.preventDefault();
      pinchScale = 1;
    }

    function pinch(event: Event) {
      event.preventDefault();
      const { scale, clientX } = event as PinchEvent;
      zoom(pinchScale / scale, clientX);
      pinchScale = scale;
    }

    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("gesturestart", beginPinch);
    element.addEventListener("gesturechange", pinch);
    return () => {
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("gesturestart", beginPinch);
      element.removeEventListener("gesturechange", pinch);
    };
  }, [ref, source, duration, enabled]);

  return enabled ? viewport : null;
}
