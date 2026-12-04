type SettingMap = {
  isAutoplay: boolean;
  isInboxAutoplay: boolean;
  isLooping: boolean;
  waveformHeight: number;
  tableColumnVisibility: Record<string, boolean>;
  playbarMode: "waveform" | "spectrogram";
  trimFadeMs: number;
  keepTrimOriginals: boolean;
  importDestination: string;
  organiseTemplate: string;
  autoOrganise: boolean;
};

export function loadImportDestination(): string {
  return loadSetting("importDestination", "Ingest/{date}");
}

export function loadOrganiseTemplate(): string {
  return loadSetting("organiseTemplate", "{year}/{date} {location} – {title}");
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
