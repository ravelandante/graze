# Windows setup

How to build and run Graze on a Windows PC for testing. Part of [Windows bring-up](roadmap/windows-bring-up.md).

## Prerequisites

Install these once, in this order. Use PowerShell; winget ships with Windows 10 and 11.

1. **Microsoft C++ Build Tools**, with the **Desktop development with C++** workload. It provides the MSVC compiler, linker, and Windows SDK that Rust and the bundled SQLite need.

   ```powershell
   winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
   ```

2. **WebView2.** Windows 11 includes it. On Windows 10, install the Evergreen runtime if `Microsoft Edge WebView2 Runtime` is missing from installed apps.

   ```powershell
   winget install Microsoft.EdgeWebView2Runtime
   ```

3. **Rust**, through rustup, with the default MSVC toolchain.

   ```powershell
   winget install Rustlang.Rustup
   ```

4. **Node LTS** and **Git**.

   ```powershell
   winget install OpenJS.NodeJS.LTS Git.Git
   ```

5. **ffmpeg and ffprobe.** Graze runs them by name for conversion, trimming, and probing, so they must be on `PATH`.

   ```powershell
   winget install Gyan.FFmpeg
   ```

Open a new terminal afterwards so the updated `PATH` takes effect, then check that each tool runs:

```powershell
cargo --version; node --version; git --version; ffmpeg -version; ffprobe -version
```

## Build and run

```powershell
git clone <repository URL> graze
cd graze
npm install
npm run tauri dev
```

The first build compiles every dependency and takes several minutes.

Run the Rust tests and a release build:

```powershell
cd src-tauri
cargo test
cd ..
npm run tauri build
```

The installers are written to `src-tauri\target\release\bundle\`, as `msi\` and `nsis\`.

## Checking from the Mac

`cargo check` for a Windows target runs on the Mac without a Windows SDK, which catches compile errors in `cfg(windows)` code before a trip to the PC. The bundled SQLite and the Windows resource file need a C compiler and `llvm-rc` for Windows, so stand-ins that only create their output files are passed instead; `cargo check` never links, so nothing they would have produced is used.

```sh
rustup target add x86_64-pc-windows-msvc
scripts/check-windows.sh
```
