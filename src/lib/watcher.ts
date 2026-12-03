import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export function registerWatcherListener(
  onPathsChanged: (paths: string[]) => void,
): Promise<UnlistenFn> {
  return listen<{ paths: string[] }>("library:paths-changed", (event) =>
    onPathsChanged(event.payload.paths),
  );
}
