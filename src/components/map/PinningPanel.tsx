import { useEffect, useMemo, useRef, useState } from "react";
import {
  Marker,
  type Map as MapLibreMap,
  type MapMouseEvent,
} from "maplibre-gl";
import { Check, ChevronLeft, X } from "lucide-react";
import { useStore } from "@store";
import {
  formatPlaces,
  formatPoint,
  recordingPoint,
  roundPoint,
} from "@lib/locations";
import type { Point } from "@types";
import { PlaceSearch } from "./PlaceSearch";

type Target = (
  { kind: "location"; name: string } | { kind: "recordings"; ids: number[] }
) & {
  // The place search starts from this, and is empty once there is a pin.
  query: string;
};

const PIN = "#fbbf24";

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
  const [query, setQuery] = useState("");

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
      .map(([name, count]) => ({ name, count, pin: locationPins.get(name) }))
      .sort(
        (a, b) =>
          Number(!!a.pin) - Number(!!b.pin) || a.name.localeCompare(b.name),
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

  function pickPlace({ latitude, longitude }: Point) {
    const next = { latitude, longitude };
    setPoint(next);
    flyTo(next);
  }

  function start(next: Target, from: Point | null) {
    setTarget(next);
    setPoint(from);
    if (from) flyTo(from);
  }

  function chooseRecordings() {
    const first = selected[0];
    const from = recordingPoint(first, locationPins);
    start(
      {
        kind: "recordings",
        ids: selected.map(({ id }) => id),
        query: from ? "" : (first.location ?? ""),
      },
      from,
    );
  }

  function back() {
    setTarget(null);
    setPoint(null);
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

  async function removeLocationPin() {
    if (target?.kind !== "location") return;
    if (await pinLocation(target.name, null)) back();
  }

  useEffect(() => {
    if (!target) return;
    const place = (event: MapMouseEvent) =>
      setPoint(roundPoint(event.lngLat.wrap()));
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
        setPoint(roundPoint(marker.current!.getLngLat().wrap())),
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
            {shownLocations.map(({ name, count, pin }) => (
              <button
                key={name}
                type="button"
                onClick={() =>
                  start(
                    { kind: "location", name, query: pin ? "" : name },
                    pin ?? null,
                  )
                }
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm text-zinc-200">{name}</span>
                  {pin && (
                    <span className="truncate text-xs text-zinc-500">
                      {formatPlaces(pin)}
                    </span>
                  )}
                </span>
                <span className="text-xs tabular-nums text-zinc-500">
                  {count}
                </span>
                <Check
                  size={12}
                  strokeWidth={2}
                  className={`shrink-0 ${pin ? "text-amber-400" : "invisible"}`}
                  aria-label={pin ? "Pinned" : undefined}
                />
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="flex min-h-0 flex-col gap-1 overflow-y-auto p-2">
            <PlaceSearch
              initialQuery={target.query}
              onPick={pickPlace}
              pickOnlyMatch
            />
            <p className="px-2 py-1 text-xs text-zinc-500">
              Click the map to place the pin, or drag it.
            </p>
            {point && (
              <p className="select-text px-2 text-xs tabular-nums text-zinc-400">
                {formatPoint(point)}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 border-t border-zinc-800 px-3 py-2">
            {target.kind === "location" && locationPins.has(target.name) && (
              <button
                type="button"
                onClick={() => void removeLocationPin()}
                className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700"
              >
                Remove pin
              </button>
            )}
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
