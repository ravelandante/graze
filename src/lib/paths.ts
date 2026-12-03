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

// Each file must belong to exactly one library folder.
export function findOverlappingFolder(
  path: string,
  folders: string[],
  separator: string,
): string | undefined {
  return folders.find(
    (folder) =>
      isWithinPaths(path, new Set([folder]), separator) ||
      isWithinPaths(folder, new Set([path]), separator),
  );
}
