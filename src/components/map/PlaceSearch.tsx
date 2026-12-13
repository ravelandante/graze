import { useEffect, useRef, useState } from "react";
import { suggestPlaces, type Place } from "@lib/locations";

export function PlaceSearch({
  initialQuery,
  onPick,
  pickOnlyMatch = false,
  clearOnPick = false,
  className = "",
}: {
  initialQuery: string;
  onPick: (place: Place) => void;
  // Applies to the initial query only, so typing never moves the pin on its own.
  pickOnlyMatch?: boolean;
  clearOnPick?: boolean;
  className?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [places, setPlaces] = useState<Place[] | null>(null);
  const typed = useRef(false);
  const latest = useRef({ onPick, pickOnlyMatch });
  latest.current = { onPick, pickOnlyMatch };

  useEffect(() => {
    const name = query.trim();
    if (!name) {
      setPlaces(null);
      return;
    }
    const isInitial = !typed.current;
    let current = true;
    const timer = setTimeout(
      () =>
        void suggestPlaces(name).then((found) => {
          if (!current) return;
          setPlaces(found);
          if (isInitial && latest.current.pickOnlyMatch && found.length === 1)
            latest.current.onPick(found[0]);
        }),
      isInitial ? 0 : 150,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  function pick(place: Place) {
    onPick(place);
    if (clearOnPick) setQuery("");
  }

  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <input
        type="search"
        autoCorrect="off"
        spellCheck={false}
        value={query}
        onChange={(e) => {
          typed.current = true;
          setQuery(e.target.value);
        }}
        placeholder="Search for a place…"
        aria-label="Search for a place"
        className="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-white placeholder-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500"
      />
      {places?.length === 0 && (
        <p className="px-2 py-1 text-xs text-zinc-500">
          No place with this name was found.
        </p>
      )}
      {places && places.length > 0 && (
        <div className="flex max-h-32 flex-col overflow-y-auto">
          {places.map((place) => (
            <button
              key={`${place.latitude},${place.longitude}`}
              type="button"
              onClick={() => pick(place)}
              className="truncate rounded px-2 py-1 text-left text-xs text-zinc-300 hover:bg-zinc-800"
            >
              {place.name}
              <span className="text-zinc-500">
                {" "}
                {[place.region, place.country].filter(Boolean).join(", ")}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
