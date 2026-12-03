// Created from Rust so the WebView does not need permission to create directories.
#[tauri::command]
pub async fn create_library_folder(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())
}
