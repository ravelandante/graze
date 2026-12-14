# Windows

Milestone not started. Part of the [improvements](../improvements.md#windows).

Graze ships on Windows alongside macOS. Testing uses a separate Windows PC; there is no CI on every push. [Windows bring-up](windows-bring-up.md) adds its findings here as steps.

- [ ] [Fix the bring-up findings](#fix-the-bring-up-findings)
- [ ] [Verify Graze on the Windows PC](#verify-graze-on-the-windows-pc)
- [ ] [Build releases on demand](#build-releases-on-demand)

## Fix the bring-up findings

To be broken into steps from the bring-up's list.

Findings so far:

- **Scan matches paths by their exact text.** `inspect_recordings` in `scan.rs` compares recordings by path string. If a path ever reaches it with `/` separators on Windows, one file would show up as two recordings. Native paths from the watcher and the folder walk always use `\`, so this only happens if another caller, such as the frontend, builds a path with `/`. Found when the Rust tests first ran on Windows in CI, where tests that built paths with `/` failed for this reason.

## Verify Graze on the Windows PC

Run the verification of each completed milestone on the Windows PC, including native playback through WASAPI and Drag-out into Explorer and a DAW.

**Verification.** Every check passes on the Windows PC, or the exceptions are listed here with reasons.

## Build releases on demand

A GitHub Actions workflow, started manually, builds the macOS and Windows installers and attaches them to a draft release. Code signing for each platform is decided here.

The **Build** workflow in `.github/workflows/build.yml` is the starting point. It builds unsigned Windows, macOS, and Linux bundles as workflow artifacts for testing, optionally runs the Rust tests on each platform, and takes `world.pmtiles` from the `basemap-20261213` release because the basemap is not in git.

**Verification.** One run produces a macOS bundle and a Windows installer, and both install and launch on a clean machine or VM.
