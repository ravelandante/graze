// A metadata save rewrites the file but copies its audio unchanged, so
// whatever was decoded from the old version still holds for the new one.
const previousVersions = new Map<string, string>();

export function noteMetadataRewrite(from: string, to: string) {
  previousVersions.set(to, from);
}

/** Whether `to` came from `from` by metadata saves alone. */
export function hasSameAudio(from: string, to: string) {
  const seen = new Set<string>();
  for (let version: string | undefined = to; version;) {
    if (version === from) return true;
    if (seen.has(version)) return false;
    seen.add(version);
    version = previousVersions.get(version);
  }
  return false;
}
