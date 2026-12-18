# Playback, browsing, and UI reliability

Milestone in progress. Follow-up to the [audit roadmap](../roadmap.md#playback-browsing-and-ui-reliability).

- [x] [Bind playback to the selected recording](#bind-playback-to-the-selected-recording)
- [x] [Keep browsing available when the map fails](#keep-browsing-available-when-the-map-fails)
- [x] [Preserve unsaved catalogue edits](#preserve-unsaved-catalogue-edits)
- [ ] [Reconcile selection when the view changes](#reconcile-selection-when-the-view-changes)
- [ ] [Keep keyboard focus with the active control](#keep-keyboard-focus-with-the-active-control)
- [x] [Batch waveform summary updates](#batch-waveform-summary-updates)
- [x] [Leave the map without blanking the window](#leave-the-map-without-blanking-the-window)
- [x] [Label the map only in bundled scripts](#label-the-map-only-in-bundled-scripts)
- [x] [Keep playing through a metadata save](#keep-playing-through-a-metadata-save)
- [x] [Keep the waveform through a metadata save](#keep-the-waveform-through-a-metadata-save)
- [x] [Keep the trim region through a metadata save](#keep-the-trim-region-through-a-metadata-save)
- [x] [Keep the spectrogram through a metadata save](#keep-the-spectrogram-through-a-metadata-save)

## Bind playback to the selected recording

Selecting a missing or offline take pauses the old track but leaves it loaded. Pressing Play can resume that track under the new take's name.

Unload the native track and reset the playhead when the selection is empty or unavailable. Enable Play, Stop, and Seek only when the selected recording's path and file version match the track the engine has finished loading. Apply the same check to shortcuts, waveform seeking, and trim audition. If loading fails, surface the error alongside the selected recording and offer a retry for that recording.

**Verification.** Switch from a playable take to a missing or offline take and try Play by mouse and keyboard. Repeat while an earlier load is still pending and after the selected file changes version. Confirm that only the matching take can play, including after reconnecting an offline folder or retrying a failed load. Check ordinary play, pause, stop, seek, Autoplay, and trim audition with a playable file in the desktop app.

**Result.** A Chromium fixture with mocked Tauri IPC passed Play, Space, Stop, waveform seek, trim preview, Autoplay, unload on empty or unavailable selection, stale load rejection, reconnect, file version changes, and retry. Frontend tests, lint, and the production build passed. All 108 Rust tests passed across two runs, with the macOS Trash test rerun outside the sandbox. Physical audio output and native watcher delivery remain to be verified in the desktop app.

## Keep browsing available when the map fails

A WebGL2 initialization error in the detail panel can clear the entire app on recording selection.

Initialize the detail map only when the Pin section is open and can display a map. Catch initialization failures and display an inline fallback in both the detail panel and the Map view. Keep the detail panel's place search and coordinate entry available through the fallback. Use a map-local error boundary for failures while loading or rendering the map component.

**Verification.** With WebGL2 disabled, select a recording, edit and save its metadata, and play it. Open the Pin section and the Map view and check that each shows the fallback. Pin a recording by entering coordinates. With WebGL2 available, confirm that a collapsed Pin section defers initialization and that reopening it and navigating between recordings still works.

**Result.** Chromium with mocked Tauri IPC verified both fallbacks with WebGL2 disabled, a rejected basemap request, and rejected map component imports. Metadata save, playback, place search, and coordinate pinning still worked. With WebGL2 enabled and Graze's basemap assets, a collapsed Pin section and a mixed-point selection deferred initialization. Opening and reopening Pin worked, and switching between recordings with Pin open updated the marker. Frontend tests, lint, and the production build passed.

## Preserve unsaved catalogue edits

The metadata editor holds its draft locally and remounts when the selection changes, which discards typed edits.

Keep drafts in memory for the session, keyed by the exact set of recording IDs being edited. Restore the draft when the user returns to that selection, including after sorting or filtering. Save applies to those IDs and clears the draft after a successful save. Cancel explicitly discards it. Keep failed or partially saved drafts available for retry and drop drafts for selections containing a recording removed from the library.

**Verification.** Type notes, switch recordings or scopes, then return and check that the text is restored. Repeat with a multi-selection, change the sort order, and confirm a different selection has its own draft. Check Save, Cancel, and a partially failed save. Confirm that a draft for a multi-selection never applies to a subset automatically.

**Result.** Chromium with mocked Tauri IPC verified draft restoration across scopes, selection order, sorting, and filtering. It also verified that a pending save survives navigation, a partial save retains the draft for retry, a successful save clears it, and Cancel restores committed values. Store tests verified that retry skips already saved recordings and a queued removal discards affected drafts without saving to a subset. All 19 frontend tests, lint, and the production build passed.

## Reconcile selection when the view changes

The detail panel filters its selection to the current view while the playbar keeps using the old active recording. Switching from Library to Inbox can leave the old Library take playing beside an empty detail panel.

Reconcile the active recording and multi-selection together against the current view's displayed IDs once its results are ready. Preserve the active take if it remains visible. If it leaves the view, clear the active take and stop playback without automatically choosing a replacement. Keep any other selected IDs that are still visible. Use the same selection for the rows, detail panel, playbar, and trim, including when opening or closing a Map results list.

**Verification.** While playing a Library take, switch to Inbox, a regular collection, a dynamic collection, and Map. Confirm playback stops when the take leaves the view and continues when it stays visible. Repeat with search, filters, a sort change, and a mixed selection. Check that Next and the arrow keys use the current displayed order and that trim cannot act on a hidden take.

## Keep keyboard focus with the active control

The global Space shortcut intercepts the normal activation of focused buttons. Settings also opens without moving focus into the dialog.

Let focused interactive controls handle the keys they use for activation or navigation. Keep Graze's playback, trim, and triage shortcuts available when browsing the list, including when a row has focus. In the shared modal, move focus to a meaningful initial control, make the background inert, keep Tab and Shift+Tab inside the dialog, and restore focus to the opener on close. A native modal dialog can provide the focus containment and inert background.

**Verification.** Tab to Settings and open it with Space without changing playback. Check Tab, Shift+Tab, Escape, and focus restoration, including when Settings is opened by shortcut. Repeat with a confirmation dialog and verify that its cancel action receives initial focus. In the recordings list, verify that Space, arrow keys, and triage shortcuts still work and that text fields and sliders keep their usual keys.

## Batch waveform summary updates

Every completed waveform job copies the recordings array and invalidates its ID index. With native decoding and rendering excluded, a benchmark at `4f1f158` took 0.19 s for 2,000 results and 4.04 s for 8,000.

Keep the two-worker queue and the selected recording's priority. Publish the selected waveform as soon as it is ready. Collect completed loudness and peak summaries and apply them to the latest recordings array in short batches. Recheck the recording ID, path, and file version before applying each summary so a watcher update or deletion can supersede queued work. Keep file-version and cache bookkeeping current without copying the recordings array for each job.

**Verification.** Rerun the mocked 2,000- and 8,000-result benchmarks and record elapsed time, recordings-array updates, and ID-index rebuilds. Confirm that array updates and rebuilds happen per batch. In a large library fixture, check search and selection responsiveness during peak generation, prompt display of the selected waveform, and eventual refresh of loudness and peak filters. Verify that stale results and deleted recordings stay out of the batch.

**Result.** The mocked queue benchmark used immediately resolving jobs and measured through publication of the final summary, including the 32 ms batch window. Times are the median of three runs, with native decoding and rendering excluded.

| Results | Revision | Elapsed | Recordings-array updates | ID-index rebuilds |
| ---: | --- | ---: | ---: | ---: |
| 2,000 | `4f1f158` | 189.3 ms | 2,000 | 2,000 |
| 2,000 | Batched | 35.8 ms | 1 | 1 |
| 8,000 | `4f1f158` | 3,747.2 ms | 8,000 | 8,000 |
| 8,000 | Batched | 39.4 ms | 1 | 1 |

An 8,000-recording Chromium fixture with staggered mock IPC verified that search and selection worked with both workers occupied. The selected recording took the next free slot and displayed its waveform with only 32 jobs started. The loudness and peak filters picked up newly published summaries. The fixture recorded 84 array updates and 84 index rebuilds. Store tests verified that moved, replaced, offline, and deleted recordings and results superseded by a newer file version were skipped. All 20 frontend tests, lint, and the production build passed.

## Leave the map without blanking the window

With Detailed maps on, leaving the map blanked the whole window. The map hook removes the MapLibre map before the detailed tiles detach, and detaching then reset layer zoom ranges on a map without a style. The error escaped React's unmount and took down the root. Dev builds usually kept Detailed maps off, because settings are stored per origin.

Skip the detailed tiles' own cleanup once the map has been removed, since removing the map discards its layers and sources anyway.

**Verification.** With Detailed maps on, open the map, then return to the Library, Inbox, and a collection in a release build. Repeat with Detailed maps off and while detailed tiles are still loading.

**Result.** Lint, the frontend tests, and the production build passed.

## Label the map only in bundled scripts

Protomaps labels add the local name in its own script beneath the English one. Graze bundles glyphs only for Latin, Greek, and Cyrillic, so names such as Arabic ones requested missing glyph ranges and logged a warning for each. MapLibre then drew them with a system font, and right-to-left text came out unshaped and in reverse order.

Show the English name, or the local name when no English one exists and its script is bundled or drawn with a system font, as Chinese, Japanese, and Korean are. Leave other labels out.

**Verification.** Open the map and pan over North Africa, the Middle East, Israel, Thailand, and East Asia. Check that no glyph-range warnings are logged, labels have one line, and places without an English name in an unsupported script have no label.

**Result.** The rewritten style passed MapLibre's style validation, and no label expression kept the second line. Lint, the frontend tests, and the production build passed.

## Keep playing through a metadata save

Saving catalogue fields or adding a tag rewrites the file, which changes its version, so the player reloaded the recording and restarted it from the beginning.

A metadata save copies the audio unchanged, and the engine keeps reading the file it opened, which the replacement leaves intact on macOS and Windows. Record each version a metadata save produced along with the version it replaced. When the selected recording moves to a version with the same audio, and the engine has the previous one loaded, adopt the new version without reloading. Any other change, such as a trim or an edit outside Graze, still reloads.

Moments after a save, macOS can attach privacy attributes such as `com.apple.macl` to a file in Downloads or another protected folder. That changes only the file's ctime, so the watcher saw a new version and reloaded anyway, and the rescan discarded the stored peaks and loudness. Treat a version that differs from a saved one only in a ctime up to five seconds later as the same audio, and move the stored peaks and loudness to it before the rescan records it.

**Verification.** While a recording plays, edit a field and save, add a tag, and save twice in quick succession. Confirm that playback continues without a gap, and that seeking, Stop, Loop, and trim work afterwards. Repeat while paused. Edit the file in another app and confirm that it reloads.

**Result.** Logging in the desktop app showed the save adopted without a reload, then a second change differing only in ctime, from `com.apple.macl` on a recording in Downloads. Matching the logged versions treated the attribute change as the same audio and rejected a later ctime, a different modification time, and Windows versions. Lint, the frontend tests, and the production build passed.

## Keep the waveform through a metadata save

After a metadata save, the waveform briefly showed its loading placeholder. The save moves the stored peaks to the new file version, but the following file check saw the version change and dropped the cached peaks, so the playbar waited for them to be read back.

Treat a version produced by metadata saves as unchanged audio when checking files, and keep the cached peaks.

**Verification.** Save fields and add tags on the selected recording, while playing and while paused, and confirm that the waveform stays drawn without its placeholder. Edit the file in another app and confirm that the waveform is recomputed.

**Result.** Lint, the frontend tests, and the production build passed.

## Keep the trim region through a metadata save

A pending trim region belonged to the recording's exact file version, so saving catalogue fields or adding a tag discarded it and ended any audition.

Key the region to the version the chain of metadata saves started from, since those saves leave the audio as it was. A running audition likewise treats the saved file as the one it started on, so stopping it still clears its range and restores the playhead.

**Verification.** Set a trim region, then save a field and add a tag. Confirm that the region and a running audition stay, and that applying the trim afterwards cuts the saved file and keeps the new metadata. Edit the file in another app and confirm that the region is cleared.

**Result.** Lint, the frontend tests, and the production build passed.

## Keep the spectrogram through a metadata save

The spectrogram reloaded and recomputed after every metadata save, because both the view and its cache were keyed by the exact file version.

Key both to the version the chain of metadata saves started from, and compute against the current version only when the audio has changed.

**Verification.** In spectrogram mode, save a field and add a tag, and confirm that the spectrogram stays without its loading placeholder. Switch to the waveform and back. Edit the file in another app and confirm that the spectrogram is recomputed.

**Result.** Lint, the frontend tests, and the production build passed.
