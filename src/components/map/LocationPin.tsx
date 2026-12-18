import { lazy, Suspense, useState } from "react";
import { useStore } from "@store";
import { formatPoint, recordingPlaces, recordingPoint } from "@lib/locations";
import type { PinTarget, Point, Recording } from "@types";
import { MapBoundary, MapUnavailable } from "./MapBoundary";
import { PlaceSearch } from "./PlaceSearch";
import { PlacesEditor } from "./PlacesEditor";

const LocationPinMap = lazy(() => import("./LocationPinMap"));

type Target = "location" | "recordings";

function samePoint(a: Point | null, b: Point | null) {
  return a?.latitude === b?.latitude && a?.longitude === b?.longitude;
}

/** The collapsed pin panel is this tall, so the heading must fit it. */
export const PIN_HEADER_HEIGHT = 40;

export default function LocationPin({
  selection,
  collapsed,
}: {
  selection: Recording[];
  collapsed: boolean;
}) {
  const locationPins = useStore((s) => s.locationPins);
  const pinLocation = useStore((s) => s.pinLocation);
  const setRecordingsPoint = useStore((s) => s.setRecordingsPoint);
  const open = !collapsed;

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

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div
        className="flex shrink-0 items-center gap-2 px-6"
        style={{ height: PIN_HEADER_HEIGHT }}
      >
        <h2 className="flex min-w-0 flex-1 items-center gap-1 text-xs font-normal text-zinc-400">
          Pin
          {!open && (
            <span className="ml-1 truncate text-zinc-500">{summary}</span>
          )}
        </h2>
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
      <div
        className={`min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-6 pb-3 ${open ? "flex" : "hidden"}`}
      >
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
        {open && !mixed && (
          <MapBoundary
            fallback={
              <div className="min-h-32 flex-1">
                <MapUnavailable hint="Search for a place or enter coordinates above." />
              </div>
            }
          >
            <Suspense fallback={<div className="min-h-32 flex-1" />}>
              <LocationPinMap
                point={point}
                onPick={(next) => void save(next)}
              />
            </Suspense>
          </MapBoundary>
        )}
        {places && (
          <PlacesEditor key={key} places={places} target={placesTarget} />
        )}
        <div
          className={`flex items-center gap-2 text-xs text-zinc-500 ${mixed ? "hidden" : ""}`}
        >
          <span className="flex-1">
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
