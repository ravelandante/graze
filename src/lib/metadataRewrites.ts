// A metadata save rewrites the file but copies its audio unchanged, so
// whatever was decoded from the old version still holds for the new one.
const previousVersions = new Map<string, string>();
// Saved versions by their size, modification time, device and inode.
const savedVersions = new Map<string, string>();

// Moments after a save, macOS can attach privacy attributes such as
// com.apple.macl to a file in Downloads or another protected folder, which
// changes only its ctime.
const ATTRIBUTE_SECONDS = 5;

// Unix versions are size:mtime:dev:ino:ctime_seconds:ctime_nanoseconds.
function parse(version: string) {
  const parts = version.split(":");
  if (parts.length !== 6) return null;
  return { identity: parts.slice(0, 4).join(":"), ctime: Number(parts[4]) };
}

export function noteMetadataRewrite(from: string, to: string) {
  previousVersions.set(to, from);
  const saved = parse(to);
  if (saved) savedVersions.set(saved.identity, to);
}

function previousVersion(version: string) {
  const previous = previousVersions.get(version);
  if (previous !== undefined) return previous;
  const current = parse(version);
  if (!current) return undefined;
  const saved = savedVersions.get(current.identity);
  const savedAt = saved === undefined ? null : parse(saved)?.ctime;
  if (
    saved === undefined ||
    saved === version ||
    savedAt == null ||
    current.ctime < savedAt ||
    current.ctime - savedAt > ATTRIBUTE_SECONDS
  )
    return undefined;
  return saved;
}

/** The version that metadata saves leading to `version` started from. */
export function audioVersion(version: string) {
  const seen = new Set<string>();
  let current = version;
  for (;;) {
    seen.add(current);
    const previous = previousVersion(current);
    if (previous === undefined || seen.has(previous)) return current;
    current = previous;
  }
}

/** Whether metadata saves alone lead between the two versions. */
export function hasSameAudio(from: string, to: string) {
  return audioVersion(from) === audioVersion(to);
}
