// A metadata save rewrites the file but copies its audio unchanged, so
// whatever was decoded from the old version still holds for the new one.
const previousVersions = new Map<string, string>();

export function noteMetadataRewrite(from: string, to: string) {
  previousVersions.set(to, from);
}

/** The version that metadata saves leading to `version` started from. */
export function audioVersion(version: string) {
  const seen = new Set<string>();
  let current = version;
  for (;;) {
    seen.add(current);
    const previous = previousVersions.get(current);
    if (previous === undefined || seen.has(previous)) return current;
    current = previous;
  }
}

/** Whether metadata saves alone lead between the two versions. */
export function hasSameAudio(from: string, to: string) {
  return audioVersion(from) === audioVersion(to);
}
