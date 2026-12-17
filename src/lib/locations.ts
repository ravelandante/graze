import { invoke } from "@tauri-apps/api/core";
import type { Places, Point, Recording } from "@types";

// A recording's own point overrides its location's pin.
export function recordingPoint(
  recording: Recording,
  pins: Map<string, Point>,
): Point | null {
  if (recording.latitude !== null && recording.longitude !== null)
    return { latitude: recording.latitude, longitude: recording.longitude };
  return (recording.location && pins.get(recording.location)) || null;
}

// Like the point, a recording's own places override its location's.
export function recordingPlaces(
  recording: Recording,
  pins: Map<string, Places>,
): Places | null {
  if (recording.latitude !== null) {
    const { region, country, continent } = recording;
    return country === null
      ? null
      : { region: region ?? "", country, continent: continent ?? "" };
  }
  return (recording.location && pins.get(recording.location)) || null;
}

export interface Country {
  name: string;
  continent: string;
  regions: string[];
}

let countries: Promise<Country[]> | undefined;

// The gazetteer's countries never change while Graze runs.
export function fetchCountries(): Promise<Country[]> {
  return (countries ??= invoke<Country[]>("countries").catch(
    (error: unknown) => {
      countries = undefined;
      throw error;
    },
  ));
}

export function formatPlaces({ region, country, continent }: Places): string {
  return [region, country, continent].filter(Boolean).join(", ");
}

// Six decimals is about 10 cm, so a clicked point is stored without float noise.
export function roundPoint({ lat, lng }: { lat: number; lng: number }): Point {
  const round = (value: number) => Math.round(value * 1e6) / 1e6;
  return { latitude: round(lat), longitude: round(lng) };
}

export interface Place extends Point {
  name: string;
  region: string;
  country: string;
}

// A query that reads as coordinates is not also searched as a name.
export interface Suggestions {
  coordinates: Point | null;
  places: Place[];
}

export function suggestPlaces(name: string): Promise<Suggestions> {
  return invoke<Suggestions>("suggest_places", { name });
}

export function formatPoint({ latitude, longitude }: Point): string {
  return `${latitude}, ${longitude}`;
}
