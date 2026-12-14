import { useEffect, useState, type RefObject } from "react";
import { Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { basemapStyle } from "@lib/basemap";
import { attachDetailedTiles } from "@lib/detailedTiles";
import { useStore } from "@store";

// Returns the map once its style has loaded, so callers can add sources and layers.
export function useBasemap(container: RefObject<HTMLDivElement | null>) {
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const detailedMaps = useStore((s) => s.detailedMaps);

  useEffect(() => {
    const instance = new MapLibreMap({
      container: container.current!,
      style: basemapStyle(),
      center: [20, 0],
      zoom: 1.5,
      attributionControl: { compact: true },
    });
    // MapLibre opens the compact attribution when it first fills, covering
    // small maps; the info button still opens it. Closing it in the same data
    // event, which runs after MapLibre's handler, keeps it from flashing open.
    function closeAttribution() {
      const attribution = instance
        .getContainer()
        .querySelector(".maplibregl-compact");
      if (!attribution) return;
      attribution.classList.remove("maplibregl-compact-show");
      instance.off("styledata", closeAttribution);
      instance.off("sourcedata", closeAttribution);
    }
    instance.on("styledata", closeAttribution);
    instance.on("sourcedata", closeAttribution);
    instance.once("load", () => setMap(instance));
    return () => {
      setMap(null);
      instance.remove();
    };
  }, [container]);

  useEffect(() => {
    if (map && detailedMaps) return attachDetailedTiles(map);
  }, [map, detailedMaps]);

  return map;
}
