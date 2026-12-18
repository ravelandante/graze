import type {
  ErrorEvent,
  LayerSpecification,
  Map as MapLibreMap,
} from "maplibre-gl";
import { WORLD } from "./basemap";

const DETAIL = "detail";
// The bundled basemap stops at zoom 5, so detailed tiles take over from 6.
const MIN_ZOOM = 6;
const STYLE_URL = "https://tiles.openfreemap.org/styles/dark";
// Plain text, because a link would navigate the app's own window.
const ATTRIBUTION =
  "OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors";

// The bundled land and background stay as a base wherever detailed tiles are missing.
const BUNDLED_BASE = new Set(["background", "earth"]);

interface DetailedStyle {
  tiles: string;
  layers: LayerSpecification[];
}

let detailedStyle: Promise<DetailedStyle> | null = null;

// The style is fetched once per session; a failed fetch is retried on the next attempt.
function loadDetailedStyle(): Promise<DetailedStyle> {
  detailedStyle ??= fetch(STYLE_URL)
    .then((response) => {
      if (!response.ok) throw new Error(`${response.status}`);
      return response.json();
    })
    .then(adaptStyle)
    .catch((error: unknown) => {
      detailedStyle = null;
      throw error;
    });
  return detailedStyle;
}

function adaptStyle(style: {
  sources: Record<string, { type: string; url?: string }>;
  layers: LayerSpecification[];
}): DetailedStyle {
  const source = Object.entries(style.sources).find(
    ([, { type }]) => type === "vector",
  );
  if (!source?.[1].url) throw new Error("The style has no vector source.");
  const [name, { url }] = source;
  const layers = style.layers.flatMap((layer): LayerSpecification[] => {
    // An opaque background would hide the bundled basemap where tiles fail to load.
    if (layer.type === "background" || !("source" in layer)) return [];
    if (layer.source !== name) return [];
    if ((layer.maxzoom ?? 24) <= MIN_ZOOM) return [];
    // Icons would need OpenFreeMap's sprite sheet too, and the style only uses
    // them for one-way arrows and small-scale city dots.
    if (layer.type === "symbol" && layer.layout?.["icon-image"]) {
      if (!layer.layout["text-field"]) return [];
      const layout = { ...layer.layout };
      delete layout["icon-image"];
      layer = { ...layer, layout };
    }
    return [
      {
        ...layer,
        id: `${DETAIL}-${layer.id}`,
        source: DETAIL,
        minzoom: Math.max(layer.minzoom ?? 0, MIN_ZOOM),
      } as LayerSpecification,
    ];
  });
  return { tiles: url, layers };
}

// Adds detailed tiles from zoom 6 while they load, and falls back to the
// bundled basemap when they do not. Returns a function that removes them.
export function attachDetailedTiles(map: MapLibreMap): () => void {
  let detached = false;
  // A removed map has no style, so its layers can no longer be changed.
  let mapRemoved = false;
  const onRemove = () => (mapRemoved = true);
  map.once("remove", onRemove);
  let layerIds: string[] = [];
  const bundled = map
    .getStyle()
    .layers.filter(
      (layer) =>
        "source" in layer &&
        layer.source === WORLD &&
        !BUNDLED_BASE.has(layer.id),
    )
    .map(({ id, minzoom, maxzoom }) => ({
      id,
      minzoom: minzoom ?? 0,
      maxzoom: maxzoom ?? 24,
    }));

  function limitBundled(limited: boolean) {
    for (const { id, minzoom, maxzoom } of bundled)
      map.setLayerZoomRange(
        id,
        minzoom,
        limited ? Math.min(maxzoom, MIN_ZOOM) : maxzoom,
      );
  }

  function remove() {
    for (const id of layerIds) if (map.getLayer(id)) map.removeLayer(id);
    layerIds = [];
    if (map.getSource(DETAIL)) map.removeSource(DETAIL);
    limitBundled(false);
  }

  async function add() {
    if (map.getSource(DETAIL)) return;
    let style: DetailedStyle;
    try {
      style = await loadDetailedStyle();
    } catch {
      return;
    }
    if (detached || map.getSource(DETAIL)) return;
    // Below the app's own layers, such as recording pins.
    const layers = map.getStyle().layers;
    let before: string | undefined;
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      if ("source" in layer && layer.source === WORLD) {
        before = layers[i + 1]?.id;
        break;
      }
    }
    map.addSource(DETAIL, {
      type: "vector",
      url: style.tiles,
      attribution: ATTRIBUTION,
    });
    for (const layer of style.layers) map.addLayer(layer, before);
    layerIds = style.layers.map(({ id }) => id);
    limitBundled(true);
  }

  const onError = (event: ErrorEvent & { sourceId?: string }) => {
    if (event.sourceId === DETAIL) remove();
  };
  const onOnline = () => void add();

  map.on("error", onError);
  window.addEventListener("online", onOnline);
  void add();

  return () => {
    detached = true;
    map.off("error", onError);
    map.off("remove", onRemove);
    window.removeEventListener("online", onOnline);
    if (!mapRemoved) remove();
  };
}
