# Windows

Milestone in progress. Part of the [improvements](../improvements.md#windows).

Graze ships on Windows alongside macOS. Testing uses a separate Windows PC; there is no CI on every push. [Windows bring-up](windows-bring-up.md) adds its findings here as steps.

- [ ] [Fix the bring-up findings](#fix-the-bring-up-findings)
- [ ] [Verify Graze on the Windows PC](#verify-graze-on-the-windows-pc)
- [ ] [Build releases on demand](#build-releases-on-demand)

## Fix the bring-up findings

To be broken into steps from the bring-up's list.

Findings so far:

- **Scan matches paths by their exact text.** `inspect_recordings` in `scan.rs` compares recordings by path string. If a path ever reaches it with `/` separators on Windows, one file would show up as two recordings. Native paths from the watcher and the folder walk always use `\`, so this only happens if another caller, such as the frontend, builds a path with `/`. Found when the Rust tests first ran on Windows in CI, where tests that built paths with `/` failed for this reason.
- **Saving fails on FAT32 and exFAT drives while the recording is loaded.** Trim commits and metadata edits replace the recording by renaming a finished copy over it, and Windows refuses to replace a file that is still open, with "Access is denied (os error 5)". The player keeps the loaded recording open. `install` in `catalogue.rs` uses `std::fs::rename`, which falls back to POSIX rename semantics. That fallback replaces open files on NTFS, but FAT32 and exFAT drives such as SD cards don't support it. The fix is for the player to release its file before the save installs the copy and to reopen it at the same position afterwards. Antivirus or the search indexer briefly holding the file can cause the same error on any drive, which a short retry would cover. Found when saving on the Windows PC failed with this error, before `install` replaced tempfile's `persist`.

## Verify Graze on the Windows PC

Run the verification of each completed milestone on the Windows PC, including native playback through WASAPI and Drag-out into Explorer and a DAW.

**Verification.** Every check passes on the Windows PC, or the exceptions are listed here with reasons.

## Build releases on demand

- [x] Add a manual workflow that checks the release version and builds both installers before creating a draft GitHub Release.
- [ ] Configure macOS signing and notarization and decide how to sign the Windows installer.
- [ ] Run the workflow on GitHub and verify both installers on clean machines or VMs before publishing.

Once [Draft release](../../.github/workflows/release.yml) is on the default branch, run it from GitHub Actions with the app version, for example `0.1.0`. When bumping the version, update `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `src-tauri/Cargo.lock` together. The workflow checks the version, runs frontend lint and tests and Rust tests on both platforms, then builds the universal macOS DMG and the Windows x64 NSIS setup executable. It attaches both to the draft `v<version>` release for the exact commit selected when running the workflow.

If a release asset upload fails, use the run's installer artifacts to complete the existing draft after checking its target commit, or remove the incomplete draft before rerunning. The workflow rejects an existing release or Git tag for that version.

The current installers lack distribution signatures. Review the notes and both assets before manually publishing a release. The separate [Build workflow](../../.github/workflows/build.yml) supplies workflow artifacts for testing on Windows, macOS, and Linux.

**Verification.** Install and launch both bundles on clean machines or VMs. Import and play a recording, open the bundled map, and check conversion, trimming, and probing with the [required audio tools](../windows-setup.md).
