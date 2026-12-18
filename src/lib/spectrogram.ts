import { invoke } from "@tauri-apps/api/core";
import { audioVersion } from "./metadataRewrites";

export const SPECTROGRAM_COLUMNS = 2000;
export const SPECTROGRAM_BANDS = 256;

// Each spectrogram is about 512 KB; keep only what view switching revisits.
const MAX_CACHED = 4;

// Keyed by audio version, since a metadata save leaves the spectrogram as it was.
const cache = new Map<string, Uint8Array>();
const inFlight = new Map<string, Promise<Uint8Array>>();

async function currentVersion(filePath: string) {
  const [version] = await invoke<(string | null)[]>("file_versions", {
    paths: [filePath],
  });
  if (!version) throw new Error("Could not read the file version");
  return version;
}

async function compute(filePath: string, version: string) {
  const buffer = await invoke<ArrayBuffer>("compute_spectrogram", {
    filePath,
    version,
    columns: SPECTROGRAM_COLUMNS,
  });
  return new Uint8Array(buffer);
}

function remember(key: string, data: Uint8Array) {
  cache.delete(key); // re-insert so this entry becomes the newest
  cache.set(key, data);
  for (const oldest of cache.keys()) {
    if (cache.size <= MAX_CACHED) break;
    cache.delete(oldest);
  }
}

/** Resolves to `SPECTROGRAM_COLUMNS × SPECTROGRAM_BANDS` levels, column by column. */
export function loadSpectrogram(filePath: string, version: string | null) {
  const key = `${filePath}\n${version && audioVersion(version)}`;
  const cached = cache.get(key);
  if (cached) {
    remember(key, cached);
    return Promise.resolve(cached);
  }
  let request = inFlight.get(key);
  if (!request) {
    request = (async () => {
      let computedVersion = version ?? (await currentVersion(filePath));
      let data = await compute(filePath, computedVersion);
      // An empty result means the file changed mid-computation. The watcher may
      // not cover this file, so read the new version rather than wait for it.
      if (data.length === 0) {
        computedVersion = await currentVersion(filePath);
        data = await compute(filePath, computedVersion);
      }
      if (data.length !== SPECTROGRAM_COLUMNS * SPECTROGRAM_BANDS) {
        throw new Error("The file changed while preparing the spectrogram");
      }
      // Cache under the version the data describes, which the row will catch up to.
      remember(`${filePath}\n${audioVersion(computedVersion)}`, data);
      return data;
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, request);
  }
  return request;
}
