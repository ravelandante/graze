import { useEffect, useState, type RefObject } from "react";
import { Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { basemapStyle } from "@lib/basemap";

// Returns the map once its style has loaded, so callers can add sources and layers.
export function useBasemap(container: RefObject<HTMLDivElement | null>) {
  const [map, setMap] = useState<MapLibreMap | null>(null);

  useEffect(() => {
    const instance = new MapLibreMap({
      container: container.current!,
      style: basemapStyle(),
      center: [20, 0],
      zoom: 1.5,
      attributionControl: { compact: true },
    });
    instance.once("load", () => setMap(instance));
    return () => {
      setMap(null);
      instance.remove();
    };
  }, [container]);

  return map;
}
