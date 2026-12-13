// Zoom 0–5 of a Protomaps planet build, built by scripts/build-basemap.sh. Embedding it avoids
// resolving a resource path on each platform.
static WORLD: &[u8] = include_bytes!("../resources/world.pmtiles");

/// Returns the bytes the map's PMTiles reader asks for, cut short at the end of the archive.
// Async so that tile reads stay off the main thread, where Tauri runs synchronous commands.
#[tauri::command]
pub async fn read_basemap(offset: usize, length: usize) -> tauri::ipc::Response {
    let start = offset.min(WORLD.len());
    let end = start.saturating_add(length).min(WORLD.len());
    tauri::ipc::Response::new(WORLD[start..end].to_vec())
}
