# Graze redesign

This plan records the product decisions from the December 2026 redesign review. It replaces the fragmented import, editing, and playback features with one model built around two jobs.

[Implementation progress](roadmap/README.md)

**Recommended order.** Build the foundation and the triage loop first so that new card dumps can be triaged end to end, then the trim workflow that triage depends on. Next, make the library worth keeping with the catalogue fields and embedded metadata. Land missing-file handling and automatic relinking before Graze starts moving files with Organise. Ingest, level matching, and drag-out are conveniences on top.

## Product model

Graze has two jobs:

1. **Triage.** Skim a fresh recorder dump quickly, keep the good takes, trim them, and reject the rest.
2. **Library.** Keep the kept recordings as a long-term sound library that is catalogued and arranged nicely, both in the app and on disk.

Every feature is judged by whether it speeds up *listen → decide → trim → label → find again*.

### Library folders own the files

- Library folders are the only source of recordings. The user picks one or more on first launch, with `~/Music/Graze` prefilled, and can add, remove, or relocate them in Settings.
- Each library folder is scanned recursively and watched. A file is in the library if and only if it is inside a library folder.
- There is no ad hoc file or folder import. Recordings enter by appearing in a library folder, whether copied by Finder or by Ingest.
- The folder layout is never shown in the app. Collections and tags are the only organising concepts in the UI.
- Graze moves and renames files only inside their own library folder, and only through Organise or a committed trim.

### Statuses

Each recording has one status:

| Status | Meaning |
| --- | --- |
| `inbox` | New in a library folder and not yet triaged. Every newly discovered file starts here. |
| `library` | Kept. Part of the catalogued library. |
| `rejected` | Hidden from Inbox and Library and shown in the Rejected view. **Empty rejected…** moves the files to the macOS Trash and deletes the rows. |

Presence is tracked separately from status: a recording can be present, missing, or offline.

### Cuts

| Feature | Reason |
| --- | --- |
| Import files, Import folder, Watch folder, and the Watched Folders modal | Replaced by library folders in Settings. |
| Remove from library | Deleted the row but left the file, so the watcher could re-add it. Replaced by Reject for present files and Forget for missing files. |
| Normalize button that writes a sibling file | Destroys the true level of field recordings and duplicates files. Replaced by playback level matching. |
| Trim button that writes a sibling file | Duplicates files. Replaced by trims committed in place. |
| Saved trim markers that limit playback | Gave trim two meanings and caused the replay-after-trim bug. Trim now only means cutting the file. |
| Trim and Normalize tabs on the expanded playbar | Trim controls move to a strip attached to the waveform. |
| Stereo/mono toggle | The waveform shows the real channels. |
| Auto-advance | Continuous playback suits a music player, not a sound library, and its interaction with Autoplay caused playback bugs. |
| Multi-collection sidebar selection and the "(multiple)" row | The sidebar selects one scope. Combining collections is a filter. |
| `does not contain`, `is not`, and `≠` filter operators | Rarely useful. |
| Artist, originator reference, and BWF description in the UI | Not meaningful for a personal field-recording library. The values stay in the database when present. |
| `recording_edits` table and trim bounds columns | Removed by the clean-break schema. |

### Clean break

The existing database holds 20 test recordings from two folders in `~/Downloads`. The redesign starts with a fresh database and writes no migration code.

### Parked ideas

- **Rating.** 1–5 stars as a column alongside keep or reject.
- **Split into takes.** Save several regions of one recording as separate library files that inherit metadata and collections, with each time reference offset by the region start. Trim internals treat one region as a special case of many so that this is an extension.
- **Smart collections.** Save a search and filter combination as a live collection.
- **UCS categories.** An optional controlled vocabulary for tag suggestions.
- **iXML import.** Scene, take, notes, track names, and the circled flag. The current Tascam DR-05X writes only `bext`, `fmt`, and `data` chunks.
- **Export dialog.** Format conversion, normalization for a destination, rename templates, and a destination folder.
- **Native playback.** Play audio from Rust instead of the WebView's media element and report an output-accurate position to the UI. WebKit's `currentTime` runs ahead at playback start and then freezes for 60–300 ms to resync. `src/lib/playbackClock.ts` works around this by easing the waveform playhead through the freeze, at the cost of the playhead running up to about 75 ms ahead of the audio for a moment and briefly holding on resume. Native playback would remove that workaround. Native playback would also enable gapless playback, output device selection, and lower start latency, but it replaces the element that WaveSurfer, trim stops, looping, and seeking rely on.

### Known issues

Carried over from the [audit roadmap](roadmap.md#issues):

- **Replay after a trim ends.** Fixed, and obsolete once trim markers no longer limit playback.
- **Playhead stutter on playback start.** Worked around by smoothing the waveform playhead. Native playback would fix it properly.
- **Playback interruption when switching views.** Fixed.
- **Spectrogram downloads and decodes the whole file.** Its WaveSurfer instance fetches the entire recording through the asset protocol and decodes it in the WebView. On long recordings this costs memory and may starve the playing audio element of data. Computing the spectrogram data in Rust, like the waveform peaks, would avoid both. Planned in the [spectrogram track](roadmap/spectrogram.md).
- **Mounting a waveform stalls WebKit's rendering.** Each new WaveSurfer instance finishes its JavaScript drawing in about 1 ms, but the next frame then takes 60–290 ms to render, probably the deferred canvas work. About 100 ms later, WaveSurfer's resize observer discards and redraws every canvas at the same size, which costs a second slow frame of 60–110 ms. This shows as a hitch when selecting a recording. The playbar keeps both views mounted so that switching views avoids it. Record a Web Inspector Timeline of a selection to find which rendering phase is slow before changing anything.
- **White space when overscrolling.** Fixed.

## Milestones

### Foundation

- **Status.** Not started. [Track document](roadmap/foundation.md)
- **Scope.** A fresh schema with status, tags, and the new fields. Library folders with first-run setup and a Settings window on `⌘,`. Removal of the import menu, the Watched Folders modal, Remove from library, `recording_edits`, and trim bounds.

### Triage loop

- **Status.** Not started. [Track document](roadmap/triage-loop.md)
- **Scope.** Inbox, Library, and Rejected scopes in the sidebar. Keyboard triage with `↑`/`↓`, `Space`, `K`, and `X`. Playback toggles reduced to Autoplay and Loop. Empty rejected to the Trash.

### Trim

- **Status.** Not started. [Track document](roadmap/trim.md)
- **Scope.** A prototyped trim strip, `I`/`O` at the playhead, region drag, loop and jump to the cut points, zoom, editable times, and nudging. Sample-accurate commits on Keep and on Apply trim, automatic fades, an optional originals folder, and a shifted BWF time reference.

### Catalogue

- **Status.** Not started. [Track document](roadmap/catalogue.md)
- **Scope.** The new detail panel with tags and collection chips, multi-edit, a native embedded-metadata writer that replaces the FFmpeg remux, and the simplified search and filters.

### Missing files and relinking

- **Status.** Not started. [Track document](roadmap/missing-and-relink.md)
- **Scope.** Offline library folders shown separately from missing files, automatic relinking by fingerprint, and Forget for missing recordings.

### Organise

- **Status.** Not started. [Track document](roadmap/organise.md)
- **Scope.** A path template with a live example, a preview-then-apply action for Library recordings, and an opt-in automatic mode.

### Ingest

- **Status.** Not started. [Track document](roadmap/ingest.md)
- **Scope.** Copy new recordings from a card or folder into the default library folder with duplicate detection, then offer to eject.

### Level match

- **Status.** Not started. [Track document](roadmap/level-match.md)
- **Scope.** Integrated loudness computed in the peak pass and a playback gain toggle with a cap and a limiter.

### Drag-out

- **Status.** Not started. [Track document](roadmap/drag-out.md)
- **Scope.** Drag recordings from the table into other apps as files.
