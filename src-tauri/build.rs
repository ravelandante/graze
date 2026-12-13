fn main() {
    // The basemap stays out of git so that rebuilding it does not grow the repository.
    println!("cargo:rerun-if-changed=resources/world.pmtiles");
    if !std::path::Path::new("resources/world.pmtiles").exists() {
        panic!("resources/world.pmtiles is missing. Run scripts/build-basemap.sh to build it.");
    }
    tauri_build::build()
}
