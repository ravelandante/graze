import { useState } from "react";
import { Pencil } from "lucide-react";
import { useStore } from "@store";
import { fetchCountries, formatPlaces, type Country } from "@lib/locations";
import type { PinTarget, Places } from "@types";

const selectClass =
  "w-full rounded bg-zinc-800 px-2 py-1 text-xs text-white focus:outline-none focus:ring-1 focus:ring-zinc-500";

// Null target when the selection mixes recordings with their own point and ones using their
// location's, since one correction cannot be meant for both.
export function PlacesEditor({
  places,
  target,
}: {
  places: Places;
  target: PinTarget | null;
}) {
  const correctPlaces = useStore((s) => s.correctPlaces);
  const setStatus = useStore((s) => s.setStatus);
  const [countries, setCountries] = useState<Country[]>([]);
  const [draft, setDraft] = useState<Places | null>(null);
  const [saving, setSaving] = useState(false);

  async function startEditing() {
    try {
      setCountries(await fetchCountries());
      setDraft(places);
    } catch (error) {
      setStatus(`Could not load the countries. ${String(error)}`);
    }
  }

  async function save(next: Places | null) {
    if (!target) return;
    setSaving(true);
    if (await correctPlaces(target, next)) setDraft(null);
    setSaving(false);
  }

  if (!draft)
    return (
      <div className="flex items-center gap-2 text-xs">
        <span className="flex-1 truncate text-zinc-300">
          {formatPlaces(places)}
        </span>
        {target && (
          <button
            type="button"
            onClick={() => void startEditing()}
            aria-label="Correct places"
            title="Correct places"
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Pencil size={12} strokeWidth={1.5} />
          </button>
        )}
      </div>
    );

  const country = countries.find(({ name }) => name === draft.country);
  const continents = [...new Set(countries.map(({ continent }) => continent))];
  continents.sort();

  return (
    <div className="flex flex-col gap-2 rounded bg-zinc-900 p-2 text-xs">
      <div className="grid grid-cols-3 gap-2">
        <label className="flex flex-col gap-1 text-zinc-400">
          Region
          <select
            value={draft.region}
            onChange={(e) => setDraft({ ...draft, region: e.target.value })}
            className={selectClass}
          >
            <option value="">None</option>
            {country?.regions.map((region) => (
              <option key={region} value={region}>
                {region}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-zinc-400">
          Country
          <select
            value={draft.country}
            onChange={(e) => {
              const next = countries.find(
                ({ name }) => name === e.target.value,
              );
              if (next)
                setDraft({
                  region: next.regions.includes(draft.region)
                    ? draft.region
                    : "",
                  country: next.name,
                  continent: next.continent,
                });
            }}
            className={selectClass}
          >
            {countries.map(({ name }) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-zinc-400">
          Continent
          <select
            value={draft.continent}
            onChange={(e) => setDraft({ ...draft, continent: e.target.value })}
            className={selectClass}
          >
            {continents.map((continent) => (
              <option key={continent} value={continent}>
                {continent}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void save(null)}
          disabled={saving}
          className="rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
        >
          Use nearest place
        </button>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => setDraft(null)}
          disabled={saving}
          className="rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void save(draft)}
          disabled={saving}
          className="rounded bg-zinc-600 px-2 py-0.5 text-white hover:bg-zinc-500 disabled:opacity-40"
        >
          Save
        </button>
      </div>
    </div>
  );
}
