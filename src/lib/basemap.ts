import { invoke } from "@tauri-apps/api/core";
import {
  addProtocol,
  setWorkerUrl,
  type StyleSpecification,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { PMTiles, Protocol, type Source } from "pmtiles";

export const WORLD = "world";

// Plain text, because a link would navigate the app's own window.
export const MAP_ATTRIBUTION =
  "© OpenStreetMap contributors · Natural Earth · Protomaps · GeoNames";

// The tiles are embedded in the app and read through Rust, so the map works offline.
const world: Source = {
  getKey: () => WORLD,
  getBytes: async (offset, length) => ({
    data: await invoke<ArrayBuffer>("read_basemap", { offset, length }),
  }),
};

let protocolAdded = false;

export function basemapStyle(): StyleSpecification {
  if (!protocolAdded) {
    // MapLibre finds its worker beside its own module, which Vite's dependency
    // pre-bundling moves.
    setWorkerUrl(workerUrl);
    const protocol = new Protocol();
    protocol.add(new PMTiles(world));
    addProtocol("pmtiles", protocol.tile);
    protocolAdded = true;
  }
  // MapLibre needs absolute URLs, and the origin differs between platforms.
  const assets = `${location.origin}/map`;
  return {
    version: 8,
    projection: { type: "globe" },
    glyphs: `${assets}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${assets}/sprites/dark`,
    sources: {
      [WORLD]: {
        type: "vector",
        url: `pmtiles://${WORLD}`,
        attribution: MAP_ATTRIBUTION,
      },
    },
    layers: layers(WORLD, namedFlavor("dark"), { lang: "en" }),
  };
}
