import { useEffect, useRef } from "react";
import { Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { basemapStyle } from "@lib/basemap";

export function Basemap() {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const map = new MapLibreMap({
      container: container.current!,
      style: basemapStyle(),
      center: [20, 0],
      zoom: 1.5,
      attributionControl: { compact: true },
    });
    return () => map.remove();
  }, []);

  return <div ref={container} className="h-full w-full" />;
}
