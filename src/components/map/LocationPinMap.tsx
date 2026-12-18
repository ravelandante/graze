import { useEffect, useLayoutEffect, useRef } from "react";
import { Marker, type MapMouseEvent } from "maplibre-gl";
import { useBasemap } from "@hooks/useBasemap";
import { roundPoint } from "@lib/locations";
import type { Point } from "@types";

export default function LocationPinMap({
  point,
  onPick,
}: {
  point: Point | null;
  onPick: (point: Point) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useBasemap(container);
  const latestPick = useRef(onPick);
  useLayoutEffect(() => {
    latestPick.current = onPick;
  }, [onPick]);

  const marker = useRef<Marker | null>(null);
  useEffect(() => {
    if (!map) return;
    const place = (event: MapMouseEvent) =>
      latestPick.current(roundPoint(event.lngLat.wrap()));
    map.on("click", place);
    return () => {
      map.off("click", place);
      marker.current?.remove();
      marker.current = null;
    };
  }, [map]);

  const latitude = point?.latitude;
  const longitude = point?.longitude;
  useEffect(() => {
    if (!map) return;
    if (latitude === undefined || longitude === undefined) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    const lngLat: [number, number] = [longitude, latitude];
    if (!marker.current) {
      const pin = new Marker({ draggable: true, color: "#fbbf24", scale: 0.7 })
        .setLngLat(lngLat)
        .addTo(map);
      pin.on("dragend", () =>
        latestPick.current(roundPoint(pin.getLngLat().wrap())),
      );
      marker.current = pin;
    } else {
      marker.current.setLngLat(lngLat);
    }
    if (!map.getBounds().contains(lngLat))
      map.jumpTo({ center: lngLat, zoom: Math.max(map.getZoom(), 5) });
  }, [map, latitude, longitude]);

  return (
    <>
      <div className="min-h-32 flex-1 overflow-hidden rounded">
        {/* MapLibre makes its container relative, so size it through the wrapper. */}
        <div ref={container} className="h-full w-full" />
      </div>
      {map && (
        <p className="text-xs text-zinc-500">
          {point
            ? "Click the map or drag the pin to move it."
            : "Click the map to place a pin."}
        </p>
      )}
    </>
  );
}
