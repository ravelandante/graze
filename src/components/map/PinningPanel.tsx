import { useEffect, useMemo, useRef, useState } from "react";
import {
  Marker,
  type Map as MapLibreMap,
  type MapMouseEvent,
} from "maplibre-gl";
import { Check, ChevronLeft, X } from "lucide-react";
import { useStore } from "@store";
import { recordingPoint, suggestPlaces, type Place } from "@lib/locations";
import type { Point } from "@types";

type Target =
  { kind: "location"; name: string } | { kind: "recordings"; ids: number[] };

const PIN = "#fbbf24";

// Six decimals is about 10 cm, so a clicked point is stored without float noise.
function round(value: number) {
  return Math.round(value * 1e6) / 1e6;
}

function toPoint({ lat, lng }: { lat: number; lng: number }): Point {
  return { latitude: round(lat), longitude: round(lng) };
}

export function PinningPanel({
  map,
  onClose,
}: {
  map: MapLibreMap;
  onClose: () => void;
}) {
  const recordings = useStore((s) => s.recordings);
  const locationPins = useStore((s) => s.locationPins);
  const selectedIds = useStore((s) => s.selectedIds);
  const pinLocation = useStore((s) => s.pinLocation);
  const setRecordingsPoint = useStore((s) => s.setRecordingsPoint);
  const [target, setTarget] = useState<Target | null>(null);
  const [point, setPoint] = useState<Point | null>(null);
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [query, setQuery] = useState("");
  const search = useRef(0);

  const library = useMemo(
    () => recordings.filter(({ status }) => status === "library"),
    [recordings],
  );
  const selected = library.filter(({ id }) => selectedIds.has(id));

  // Unpinned locations come first, since they are the ones left to place.
  const locations = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { location } of library)
      if (location) counts.set(location, (counts.get(location) ?? 0) + 1);
    return [...counts]
      .map(([name, count]) => ({ name, count, pinned: locationPins.has(name) }))
      .sort(
        (a, b) =>
          Number(a.pinned) - Number(b.pinned) || a.name.localeCompare(b.name),
      );
  }, [library, locationPins]);
  const term = query.trim().toLowerCase();
  const shownLocations = term
    ? locations.filter(({ name }) => name.toLowerCase().includes(term))
    : locations;

  function flyTo({ latitude, longitude }: Point) {
    map.flyTo({
      center: [longitude, latitude],
      zoom: Math.max(map.getZoom(), 5),
    });
  }

  function pickPlace(place: Place) {
    const next = { latitude: place.latitude, longitude: place.longitude };
    setPoint(next);
    flyTo(next);
  }

  function start(next: Target, from: Point | null, name: string | null) {
    setTarget(next);
    setPoint(from);
    setPlaces(null);
    const request = ++search.current;
    if (from) flyTo(from);
    else if (name)
      void suggestPlaces(name).then((found) => {
        // A slower search for an earlier choice must not replace this one's.
        if (search.current !== request) return;
        setPlaces(found);
        if (found.length === 1) pickPlace(found[0]);
      });
  }

  function chooseRecordings() {
    const first = selected[0];
    start(
      { kind: "recordings", ids: selected.map(({ id }) => id) },
      recordingPoint(first, locationPins),
      first.location,
    );
  }

  function back() {
    search.current++;
    setTarget(null);
    setPoint(null);
    setPlaces(null);
  }

  async function save() {
    if (!target || !point) return;
    const saved =
      target.kind === "location"
        ? await pinLocation(target.name, point)
        : await setRecordingsPoint(target.ids, point);
    if (saved) back();
  }

  async function removeOwnPoints() {
    if (target?.kind !== "recordings") return;
    if (await setRecordingsPoint(target.ids, null)) back();
  }

  useEffect(() => {
    if (!target) return;
    const place = (event: MapMouseEvent) =>
      setPoint(toPoint(event.lngLat.wrap()));
    map.on("click", place);
    return () => {
      map.off("click", place);
    };
  }, [map, target]);

  const marker = useRef<Marker | null>(null);
  useEffect(() => {
    if (!point) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    if (!marker.current) {
      marker.current = new Marker({ draggable: true, color: PIN })
        .setLngLat([point.longitude, point.latitude])
        .addTo(map);
      marker.current.on("dragend", () =>
        setPoint(toPoint(marker.current!.getLngLat().wrap())),
      );
    } else {
      marker.current.setLngLat([point.longitude, point.latitude]);
    }
  }, [map, point]);
  useEffect(
    () => () => {
      marker.current?.remove();
      marker.current = null;
    },
    [],
  );

  const targetRecordings =
    target?.kind === "recordings"
      ? library.filter(({ id }) => target.ids.includes(id))
      : [];
  const hasOwnPoints = targetRecordings.some(
    ({ latitude }) => latitude !== null,
  );

  return (
    <div className="absolute inset-x-3 bottom-3 flex max-h-[60%] flex-col rounded-lg border border-zinc-700 bg-zinc-900/95 shadow-lg">
      <div className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
        {target && (
          <button
            type="button"
            onClick={back}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-white"
            title="Back"
          >
            <ChevronLeft size={12} strokeWidth={2} />
          </button>
        )}
        <span className="flex-1 truncate text-xs text-zinc-300">
          {!target
            ? "Pin a location"
            : target.kind === "location"
              ? target.name
              : `${target.ids.length} ${target.ids.length === 1 ? "recording" : "recordings"}`}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-white"
          title="Stop pinning"
        >
          <X size={12} strokeWidth={2} />
        </button>
      </div>

      {!target ? (
        <>
          <div className="flex flex-col gap-2 border-b border-zinc-800 p-2">
            {selected.length > 0 && (
              <button
                type="button"
                onClick={chooseRecordings}
                className="rounded bg-zinc-800 px-2 py-1.5 text-left text-xs text-zinc-200 hover:bg-zinc-700"
              >
                Give the {selected.length} selected{" "}
                {selected.length === 1 ? "recording" : "recordings"} their own
                point
              </button>
            )}
            <input
              type="text"
              autoCorrect="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a location…"
              aria-label="Find a location"
              className="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-sm text-white placeholder-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500"
            />
          </div>
          <div className="overflow-y-auto py-1">
            {shownLocations.length === 0 && (
              <p className="px-3 py-2 text-xs text-zinc-500">
                {locations.length === 0
                  ? "No Library recordings have a location yet."
                  : "No matching locations."}
              </p>
            )}
            {shownLocations.map(({ name, count, pinned }) => (
              <button
                key={name}
                type="button"
                onClick={() =>
                  start(
                    { kind: "location", name },
                    locationPins.get(name) ?? null,
                    name,
                  )
                }
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800"
              >
                <span className="flex-1 truncate text-sm text-zinc-200">
                  {name}
                </span>
                <span className="text-xs tabular-nums text-zinc-500">
                  {count}
                </span>
                <Check
                  size={12}
                  strokeWidth={2}
                  className={`shrink-0 ${pinned ? "text-amber-400" : "invisible"}`}
                  aria-label={pinned ? "Pinned" : undefined}
                />
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="overflow-y-auto py-1">
            {places && places.length > 1 && (
              <p className="px-3 pt-1 pb-0.5 text-xs text-zinc-500">
                Places with this name
              </p>
            )}
            {places?.map((place) => (
              <button
                key={`${place.latitude},${place.longitude}`}
                type="button"
                onClick={() => pickPlace(place)}
                className="flex w-full flex-col px-3 py-1.5 text-left hover:bg-zinc-800"
              >
                <span className="truncate text-sm text-zinc-200">
                  {place.name}
                </span>
                <span className="truncate text-xs text-zinc-500">
                  {[place.region, place.country].filter(Boolean).join(", ")}
                </span>
              </button>
            ))}
            <p className="px-3 py-1.5 text-xs text-zinc-500">
              {places?.length === 0 && !point
                ? "No place with this name was found. "
                : ""}
              Click the map to place the pin, or drag it.
            </p>
          </div>
          <div className="flex items-center gap-2 border-t border-zinc-800 px-3 py-2">
            {hasOwnPoints && (
              <button
                type="button"
                onClick={() => void removeOwnPoints()}
                className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700"
              >
                Use location's pin
              </button>
            )}
            <span className="flex-1" />
            <button
              type="button"
              onClick={back}
              className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={!point}
              className="rounded bg-amber-400 px-2 py-1 text-xs font-medium text-zinc-900 hover:bg-amber-300 disabled:opacity-40"
            >
              Save pin
            </button>
          </div>
        </>
      )}
    </div>
  );
}
