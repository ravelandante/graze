import { useEffect, useState, type RefObject } from "react";
import { Map as MapLibreMap, type ErrorEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { basemapStyle } from "@lib/basemap";
import { attachDetailedTiles } from "@lib/detailedTiles";
import { useStore } from "@store";

// Returns the map once its style has loaded, so callers can add sources and layers.
export function useBasemap(container: RefObject<HTMLDivElement | null>) {
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const detailedMaps = useStore((s) => s.detailedMaps);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let instance: MapLibreMap;
    try {
      instance = new MapLibreMap({
        container: element,
        style: basemapStyle(),
        center: [20, 0],
        zoom: 1.5,
        attributionControl: { compact: true },
      });
    } catch (error) {
      setFailure({ error });
      return;
    }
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
    const onError = ({ error }: ErrorEvent) => setFailure({ error });
    const onLoad = () => {
      instance.off("error", onError);
      setMap(instance);
    };
    instance.on("error", onError);
    instance.once("load", onLoad);
    return () => {
      instance.off("error", onError);
      instance.off("load", onLoad);
      setMap(null);
      instance.remove();
    };
  }, [container]);

  useEffect(() => {
    if (map && detailedMaps) return attachDetailedTiles(map);
  }, [map, detailedMaps]);

  // MapLibre's asynchronous startup errors need to reach the React boundary too.
  if (failure) throw failure.error;
  return map;
}
