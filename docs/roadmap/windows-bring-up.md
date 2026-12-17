# Windows bring-up

Milestone in progress. Part of the [improvements](../improvements.md#windows-bring-up).

A short first look at Windows, so that the [Windows](windows.md) milestone is planned from known problems rather than guesses. Fixes beyond the asset scope wait until after [Native playback](native-playback.md), so that playback is checked on Windows only once.

- [ ] [Build and run Graze on a Windows PC](#build-and-run-graze-on-a-windows-pc)
- [ ] [Widen the asset protocol scope](#widen-the-asset-protocol-scope)
- [ ] [Record what breaks](#record-what-breaks)

## Build and run Graze on a Windows PC

Set up a separate Windows PC with the Rust, Node, and WebView2 prerequisites for Tauri, following [Windows setup](../windows-setup.md). `npm run tauri dev` and `npm run tauri build` both succeed there.

**Verification.** Graze launches on the Windows PC, completes first-run setup with a library folder, and lists its recordings. Rust tests pass on Windows.

## Widen the asset protocol scope

`assetProtocol.scope` in `tauri.conf.json` allows only `$HOME/**`, `/Volumes/**`, and the trim preview cache, so a library on another Windows drive cannot play. The scope follows the configured library folders instead, either by adding them at runtime through Tauri's scope API or by a broader static scope chosen for each platform.

**Verification.** A library folder on a second drive on the Windows PC, such as `D:\Recordings`, plays. On macOS, libraries in the home folder and on an external volume still play, and a file outside every library folder cannot be loaded through the asset protocol.

## Record what breaks

Walk through every feature on the Windows PC and list each problem in the [Windows](windows.md) track document, with what happened and where the cause likely is. Areas to check:

- Triage, trim commits, and the originals folder.
- The watcher, relinking by fingerprint, and offline detection when a drive is removed, which is modelled on `/Volumes`.
- Path comparison with drive letters and case-insensitive names.
- **Empty rejected…**, which uses the Recycle Bin, and its wording.
- Organise and Import, including file names that are invalid on Windows.
- Shortcuts, menus, fonts, and WebView2 rendering.
- Playback, noted briefly, since the engine replaces it.
- Whether playback follows a change of the system's default output, which cpal does only on some backends. If it does not, the engine has to reopen the output as it does when a chosen device is unplugged.

**Verification.** The Windows track document lists the findings as steps.
