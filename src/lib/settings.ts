import { LEVEL_MATCH_TARGET } from "./levelMatch";

type SettingMap = {
  isAutoplay: boolean;
  isInboxAutoplay: boolean;
  isLooping: boolean;
  isLevelMatching: boolean;
  levelMatchTarget: number;
  waveformHeight: number;
  tableColumnVisibility: Record<string, boolean>;
  playbarMode: "waveform" | "spectrogram";
  trimFadeMs: number;
  keepTrimOriginals: boolean;
  importDestination: string;
  organiseTemplate: string;
  titlePattern: string;
  autoTitles: boolean;
  autoOrganise: boolean;
  detailedMaps: boolean;
  pinOpen: boolean;
  /** Null follows the system default. The name shows while the device is not connected. */
  outputDevice: { id: string; name: string } | null;
};

export function loadImportDestination(): string {
  return loadSetting("importDestination", "Ingest/{date}");
}

export function loadOrganiseTemplate(): string {
  return loadSetting("organiseTemplate", "{year}/{date} {location} – {title}");
}

export const DEFAULT_TITLE_PATTERN = "{location} {date} {time}";

export function loadLevelMatchTarget(): number {
  const { default: fallback, min, max } = LEVEL_MATCH_TARGET;
  const stored = loadSetting("levelMatchTarget", fallback);
  return Number.isFinite(stored) && stored >= min && stored <= max
    ? stored
    : fallback;
}

export function loadTrimFadeMs(): number {
  const defaultFadeMs = 10;
  const stored = loadSetting("trimFadeMs", defaultFadeMs);
  return Number.isSafeInteger(stored) && stored >= 0 ? stored : defaultFadeMs;
}

export function loadSetting<K extends keyof SettingMap>(
  key: K,
  defaultValue: SettingMap[K],
): SettingMap[K] {
  try {
    const stored = localStorage.getItem(key);
    return stored !== null
      ? (JSON.parse(stored) as SettingMap[K])
      : defaultValue;
  } catch {
    return defaultValue;
  }
}

export function saveSetting<K extends keyof SettingMap>(
  key: K,
  value: SettingMap[K],
): void {
  localStorage.setItem(key, JSON.stringify(value));
}
