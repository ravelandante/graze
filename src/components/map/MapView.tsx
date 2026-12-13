import { useEffect, useMemo, useRef } from "react";
import { GeoJSONSource, LngLatBounds } from "maplibre-gl";
import { useStore } from "@store";
import { useBasemap } from "@hooks/useBasemap";
import { recordingPoint } from "@lib/locations";

const SOURCE = "recordings";
const PIN = "#fbbf24";
const OUTLINE = "#18181b";

export default function MapView() {
  const recordings = useStore((s) => s.recordings);
  const locationPins = useStore((s) => s.locationPins);
  const container = useRef<HTMLDivElement>(null);
  const map = useBasemap(container);

  const { pins, unplaced } = useMemo(() => {
    const pins: GeoJSON.FeatureCollection<GeoJSON.Point> = {
      type: "FeatureCollection",
      features: [],
    };
    let unplaced = 0;
    for (const recording of recordings) {
      if (recording.status !== "library") continue;
      const point = recordingPoint(recording, locationPins);
      if (!point) {
        unplaced++;
        continue;
      }
      pins.features.push({
        type: "Feature",
        id: recording.id,
        properties: {},
        geometry: {
          type: "Point",
          coordinates: [point.longitude, point.latitude],
        },
      });
    }
    return { pins, unplaced };
  }, [recordings, locationPins]);

  useEffect(() => {
    if (!map) return;
    const source = map.getSource(SOURCE);
    if (source instanceof GeoJSONSource) {
      void source.setData(pins);
      return;
    }
    map.addSource(SOURCE, {
      type: "geojson",
      data: pins,
      cluster: true,
      clusterRadius: 40,
    });
    map.addLayer({
      id: "clusters",
      type: "circle",
      source: SOURCE,
      filter: ["has", "point_count"],
      paint: {
        "circle-color": PIN,
        "circle-radius": ["step", ["get", "point_count"], 12, 10, 16, 100, 20],
        "circle-stroke-color": OUTLINE,
        "circle-stroke-width": 2,
      },
    });
    map.addLayer({
      id: "cluster-counts",
      type: "symbol",
      source: SOURCE,
      filter: ["has", "point_count"],
      layout: {
        "text-field": ["get", "point_count_abbreviated"],
        "text-font": ["Noto Sans Medium"],
        "text-size": 11,
      },
      paint: { "text-color": OUTLINE },
    });
    map.addLayer({
      id: "pins",
      type: "circle",
      source: SOURCE,
      filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-color": PIN,
        "circle-radius": 6,
        "circle-stroke-color": OUTLINE,
        "circle-stroke-width": 2,
      },
    });
    // Frame the recordings when the map opens, but not after later edits.
    if (pins.features.length) {
      const bounds = new LngLatBounds();
      for (const { geometry } of pins.features)
        bounds.extend(geometry.coordinates as [number, number]);
      map.fitBounds(bounds, { padding: 60, maxZoom: 5, animate: false });
    }
  }, [map, pins]);

  return (
    <div className="relative flex-1 min-h-0">
      {/* Sized rather than positioned, because MapLibre's unlayered stylesheet makes it relative. */}
      <div ref={container} className="h-full w-full" />
      {unplaced > 0 && (
        <div className="absolute left-3 top-3 rounded bg-zinc-900/90 px-2 py-1 text-xs text-zinc-300">
          {unplaced} {unplaced === 1 ? "recording" : "recordings"} not on the
          map
        </div>
      )}
    </div>
  );
}
