import { useEffect, useRef, useState } from "react";
import { Marker, type MapMouseEvent } from "maplibre-gl";
import { ChevronRight } from "lucide-react";
import { useStore } from "@store";
import { useBasemap } from "@hooks/useBasemap";
import {
  formatPoint,
  recordingPlaces,
  recordingPoint,
  roundPoint,
} from "@lib/locations";
import { loadSetting, saveSetting } from "@lib/settings";
import type { PinTarget, Point, Recording } from "@types";
import { PlaceSearch } from "./PlaceSearch";
import { PlacesEditor } from "./PlacesEditor";

type Target = "location" | "recordings";

const PIN = "#fbbf24";

function samePoint(a: Point | null, b: Point | null) {
  return a?.latitude === b?.latitude && a?.longitude === b?.longitude;
}

export default function LocationPin({ selection }: { selection: Recording[] }) {
  const locationPins = useStore((s) => s.locationPins);
  const pinLocation = useStore((s) => s.pinLocation);
  const setRecordingsPoint = useStore((s) => s.setRecordingsPoint);
  const container = useRef<HTMLDivElement>(null);
  const map = useBasemap(container);
  const [open, setOpen] = useState(() => loadSetting("pinOpen", true));

  function toggleOpen() {
    saveSetting("pinOpen", !open);
    setOpen(!open);
  }

  // MapLibre only fits its canvas to the container when told to, and it was hidden.
  useEffect(() => {
    if (open) map?.resize();
  }, [map, open]);

  const ids = selection.map(({ id }) => id);
  const key = ids.join(",");
  const points = selection.map((recording) =>
    recordingPoint(recording, locationPins),
  );
  // undefined when the selected recordings sit at different points.
  const point = points.every((p) => samePoint(p, points[0]))
    ? points[0]
    : undefined;
  const location = selection.every(
    ({ location }) => location === selection[0].location,
  )
    ? selection[0].location
    : null;
  const hasOwnPoints = selection.some(({ latitude }) => latitude !== null);

  // A recording that already has its own point is most likely being fine-tuned.
  const defaultTarget: Target =
    location && !hasOwnPoints ? "location" : "recordings";
  const [choice, setChoice] = useState<{ key: string; target: Target }>();
  const target = choice?.key === key ? choice.target : defaultTarget;

  async function save(next: Point) {
    if (target === "location" && location) await pinLocation(location, next);
    else await setRecordingsPoint(ids, next);
  }

  // Read by map handlers, which are registered once per map.
  const latest = useRef(save);
  latest.current = save;

  useEffect(() => {
    if (!map) return;
    const place = (event: MapMouseEvent) =>
      void latest.current(roundPoint(event.lngLat.wrap()));
    map.on("click", place);
    return () => {
      map.off("click", place);
    };
  }, [map]);

  const marker = useRef<Marker | null>(null);
  useEffect(() => {
    if (!map) return;
    if (!point) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    const lngLat: [number, number] = [point.longitude, point.latitude];
    if (!marker.current) {
      marker.current = new Marker({ draggable: true, color: PIN, scale: 0.7 })
        .setLngLat(lngLat)
        .addTo(map);
      marker.current.on(
        "dragend",
        () =>
          void latest.current(roundPoint(marker.current!.getLngLat().wrap())),
      );
    } else {
      marker.current.setLngLat(lngLat);
    }
    if (!map.getBounds().contains(lngLat))
      map.jumpTo({ center: lngLat, zoom: Math.max(map.getZoom(), 5) });
  }, [map, point]);

  const mixed = point === undefined;
  const places = point ? recordingPlaces(selection[0]) : null;
  // Corrections go to wherever the shown places come from.
  const placesTarget: PinTarget | null = selection.every(
    ({ latitude }) => latitude !== null,
  )
    ? { kind: "recordings", ids }
    : !hasOwnPoints && location
      ? { kind: "location", name: location }
      : null;

  const summary = mixed
    ? "Different places"
    : point === null
      ? "Not pinned"
      : [
          location,
          places
            ? [places.region, places.country].filter(Boolean).join(", ")
            : formatPoint(point),
        ]
          .filter(Boolean)
          .join(" · ");

  // The map stays mounted while hidden, so it is not rebuilt between selections.
  return (
    <section className="flex flex-col gap-2 border-t border-zinc-800 px-6 py-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={toggleOpen}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs text-zinc-400 hover:text-zinc-200"
        >
          <ChevronRight
            size={12}
            strokeWidth={2.5}
            className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          />
          Pin
          {!open && (
            <span className="ml-1 truncate text-zinc-500">{summary}</span>
          )}
        </button>
        {open && !mixed && location && (
          <div className="flex rounded bg-zinc-800 p-0.5 text-xs">
            {(
              [
                ["location", location],
                [
                  "recordings",
                  selection.length === 1
                    ? "This recording"
                    : "These recordings",
                ],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={target === value}
                onClick={() => setChoice({ key, target: value })}
                className={`max-w-32 truncate rounded px-2 py-0.5 ${
                  target === value
                    ? "bg-zinc-600 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className={`flex flex-col gap-2 ${open ? "" : "hidden"}`}>
        {mixed && (
          <p className="text-xs text-zinc-500">
            The selected recordings are at different places.
          </p>
        )}
        {!mixed && (
          // Remounted once there is a pin, so suggestions for the location's name go away.
          <PlaceSearch
            key={`${key}:${target}:${point === null}`}
            initialQuery={point === null ? (location ?? "") : ""}
            onPick={({ latitude, longitude }) =>
              void save({ latitude, longitude })
            }
            clearOnPick
          />
        )}
        <div
          className={`h-40 overflow-hidden rounded ${mixed ? "hidden" : ""}`}
        >
          {/* Sized rather than positioned, because MapLibre's unlayered stylesheet makes it relative. */}
          <div ref={container} className="h-full w-full" />
        </div>
        {places && (
          <PlacesEditor key={key} places={places} target={placesTarget} />
        )}
        <div
          className={`flex items-center gap-2 text-xs text-zinc-500 ${mixed ? "hidden" : ""}`}
        >
          <span className="flex-1">
            {point
              ? "Click the map or drag the pin to move it."
              : "Click the map to place a pin."}
            {point && (
              <span className="block select-text tabular-nums text-zinc-400">
                {formatPoint(point)}
              </span>
            )}
          </span>
          {target === "location" && location && locationPins.has(location) && (
            <button
              type="button"
              onClick={() => void pinLocation(location, null)}
              className="max-w-48 truncate rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
            >
              Remove {location}'s pin
            </button>
          )}
          {hasOwnPoints && (
            <button
              type="button"
              onClick={() => void setRecordingsPoint(ids, null)}
              className="max-w-48 truncate rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
            >
              {location ? `Use ${location}'s pin` : "Remove pin"}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
