import { useEffect, useMemo, useRef, useState } from "react";
import { GeoJSONSource, LngLatBounds, type MapMouseEvent } from "maplibre-gl";
import { MapPin, X } from "lucide-react";
import { useStore } from "@store";
import { useBasemap } from "@hooks/useBasemap";
import { formatDuration, type ColumnFilter } from "@lib/filterColumns";
import { recordingPoint } from "@lib/locations";
import { shortcutsBlocked } from "@lib/shortcuts";
import { PinningPanel } from "./PinningPanel";

const SOURCE = "recordings";
const PIN = "#fbbf24";
const OUTLINE = "#18181b";
const SELECTED = "#ffffff";

export default function MapView({
  onDisplayedIdsChange,
}: {
  onDisplayedIdsChange: (ids: number[]) => void;
}) {
  const recordings = useStore((s) => s.recordings);
  const locationPins = useStore((s) => s.locationPins);
  const selectedRecordingId = useStore((s) => s.selectedRecordingId);
  const setSelectedRecordingId = useStore((s) => s.setSelectedRecordingId);
  const container = useRef<HTMLDivElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const map = useBasemap(container);
  const [listedIds, setListedIds] = useState<Set<number> | null>(null);
  const [pinning, setPinning] = useState(false);
  // Read by the click handler, which is registered once per map.
  const pinningRef = useRef(false);
  pinningRef.current = pinning;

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
        properties: { id: recording.id },
        geometry: {
          type: "Point",
          coordinates: [point.longitude, point.latitude],
        },
      });
    }
    return { pins, unplaced };
  }, [recordings, locationPins]);

  const listed = useMemo(
    () =>
      listedIds &&
      recordings.filter(
        ({ id, status }) => status === "library" && listedIds.has(id),
      ),
    [recordings, listedIds],
  );

  useEffect(() => {
    onDisplayedIdsChange(listed?.map(({ id }) => id) ?? []);
  }, [listed, onDisplayedIdsChange]);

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
    map.addLayer({
      id: "selected-pin",
      type: "circle",
      source: SOURCE,
      filter: ["==", ["get", "id"], -1],
      paint: {
        "circle-opacity": 0,
        "circle-radius": 9,
        "circle-stroke-color": SELECTED,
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

  useEffect(() => {
    if (!map?.getLayer("selected-pin")) return;
    map.setFilter("selected-pin", [
      "all",
      ["!", ["has", "point_count"]],
      ["==", ["get", "id"], selectedRecordingId ?? -1],
    ]);
  }, [map, pins, selectedRecordingId]);

  useEffect(() => {
    if (!map) return;
    const canvas = map.getCanvas();
    async function handleClick(event: MapMouseEvent) {
      // While pinning, a click places the pin instead.
      if (pinningRef.current) return;
      const features = map!.queryRenderedFeatures(event.point, {
        layers: ["clusters", "pins"],
      });
      const cluster = features.find(({ layer }) => layer.id === "clusters");
      if (cluster) {
        const source = map!.getSource(SOURCE) as GeoJSONSource;
        const leaves = await source.getClusterLeaves(
          cluster.properties.cluster_id as number,
          cluster.properties.point_count as number,
          0,
        );
        setListedIds(new Set(leaves.map(({ properties }) => properties!.id)));
      } else {
        // Recordings at the same point stack, so every pin under the cursor is listed.
        const ids = new Set<number>(
          features.map(({ properties }) => properties.id),
        );
        setListedIds(ids.size ? ids : null);
        if (ids.size === 1) setSelectedRecordingId([...ids][0]);
      }
    }
    const pointer = () => (canvas.style.cursor = "pointer");
    const grab = () => (canvas.style.cursor = "");
    map.on("click", handleClick);
    for (const layer of ["clusters", "pins"]) {
      map.on("mouseenter", layer, pointer);
      map.on("mouseleave", layer, grab);
    }
    return () => {
      map.off("click", handleClick);
      for (const layer of ["clusters", "pins"]) {
        map.off("mouseenter", layer, pointer);
        map.off("mouseleave", layer, grab);
      }
    };
  }, [map, setSelectedRecordingId]);

  useEffect(() => {
    if (!listed) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !shortcutsBlocked(event))
        setListedIds(null);
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [listed]);

  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [selectedRecordingId]);

  const locations = [
    ...new Set(listed?.flatMap(({ location }) => location ?? [])),
  ];

  function showInLibrary() {
    const filter: ColumnFilter =
      locations.length === 1
        ? { column: "location", operator: "is", value: locations[0] }
        : {
            column: "location",
            operator: "is_any_of",
            value: "",
            values: locations,
          };
    // Other filters and the search would hide some of the listed recordings.
    const { clearAllFilters, setSearchQuery, setColumnFilters, setScope } =
      useStore.getState();
    clearAllFilters();
    setSearchQuery("");
    setColumnFilters([filter]);
    setScope({ kind: "library" });
  }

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
      {map && !pinning && (
        <button
          type="button"
          onClick={() => {
            setListedIds(null);
            setPinning(true);
          }}
          className="absolute right-3 top-3 flex items-center gap-1.5 rounded bg-zinc-900/90 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
        >
          <MapPin size={12} strokeWidth={2} />
          Pin
        </button>
      )}
      {map && pinning && (
        <PinningPanel map={map} onClose={() => setPinning(false)} />
      )}
      {!pinning && listed && listed.length > 0 && (
        <div className="absolute inset-x-3 bottom-3 flex max-h-[50%] flex-col rounded-lg border border-zinc-700 bg-zinc-900/95 shadow-lg">
          <div className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
            <span className="flex-1 text-xs text-zinc-400">
              {listed.length} {listed.length === 1 ? "recording" : "recordings"}
            </span>
            <button
              type="button"
              onClick={showInLibrary}
              disabled={locations.length === 0}
              title={
                locations.length === 0
                  ? "These recordings have no location to filter by"
                  : undefined
              }
              className="rounded px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700 disabled:text-zinc-500 disabled:hover:bg-transparent"
            >
              Show in Library
            </button>
            <button
              type="button"
              onClick={() => setListedIds(null)}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-white"
              title="Close"
            >
              <X size={12} strokeWidth={2} />
            </button>
          </div>
          <div className="overflow-y-auto py-1">
            {listed.map((recording) => {
              const selected = recording.id === selectedRecordingId;
              return (
                <button
                  key={recording.id}
                  ref={selected ? selectedRow : undefined}
                  type="button"
                  onClick={() => setSelectedRecordingId(recording.id)}
                  className={`flex w-full flex-col px-3 py-1.5 text-left ${
                    selected ? "bg-zinc-700" : "hover:bg-zinc-800"
                  }`}
                >
                  <span className="truncate text-sm text-zinc-200">
                    {recording.title || recording.fileName}
                  </span>
                  <span className="truncate text-xs text-zinc-500">
                    {[
                      recording.location,
                      recording.durationSeconds !== null &&
                        formatDuration(recording.durationSeconds),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
