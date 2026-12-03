export const TRASH_NAME = navigator.userAgent.includes("Windows")
  ? "Recycle Bin"
  : "Trash";

export function isWithinPaths(
  path: string,
  roots: Set<string>,
  separator: string,
) {
  if (roots.has(path)) return true;
  let boundary = path.lastIndexOf(separator);
  while (boundary >= 0) {
    if (
      roots.has(path.slice(0, boundary)) ||
      roots.has(path.slice(0, boundary + 1))
    ) {
      return true;
    }
    if (boundary === 0) break;
    boundary = path.lastIndexOf(separator, boundary - 1);
  }
  return false;
}

export function folderName(path: string, separator: string) {
  return path.split(separator).filter(Boolean).pop() ?? path;
}

export function normalizeFolderPath(path: string, separator: string) {
  return path.length > 1 && path.endsWith(separator) ? path.slice(0, -1) : path;
}

// Each file must belong to exactly one library folder. The default file systems on
// Windows and macOS ignore case, so differently cased paths can name the same folder.
export function findOverlappingFolder(
  path: string,
  folders: string[],
  separator: string,
): string | undefined {
  const candidate = path.toLowerCase();
  return folders.find((folder) => {
    const existing = folder.toLowerCase();
    return (
      isWithinPaths(candidate, new Set([existing]), separator) ||
      isWithinPaths(existing, new Set([candidate]), separator)
    );
  });
}
