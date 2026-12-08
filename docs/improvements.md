# Graze improvements

This plan records the decisions from the December 2026 improvements review, held as the redesign neared completion. It covers playback, waveform loading, Windows, dynamic collections, a map of locations, and generative listening.

[Implementation progress](roadmap/README.md#improvements)

**Recommended order.** First, get a Windows build running to learn how much the Windows track involves. Then fix waveform loading, which does not depend on the engine, and replace the WebView's media element with native playback. Dynamic collections and the redesign's remaining Drag-out milestone come next. The full Windows milestone follows the engine so that Windows playback is checked only once. The map comes before Drift because place soundscapes start from the map.

## Decisions

### Native playback

Playback moves from the WebView's media element to a Rust engine that decodes with Symphonia and plays through cpal, which uses CoreAudio on macOS and WASAPI on Windows. The engine reports positions from the samples it delivers to the output, so the playhead stays in step with the audio and `src/lib/playbackClock.ts` is removed. It also behaves the same in WebKit and WebView2.

The first release matches today's playback: play, pause, seek, loop, trim audition, level match with its limiter, and autoplay. It adds instant start, by decoding the beginning of neighbouring recordings ahead of time, and gapless loops. Output device selection, varispeed and pitch, and scrubbing wait for [Playback extras](#playback-extras).

### Waveforms

Graze draws its own waveform on a canvas that stays mounted, as the zoomed waveform and spectrogram already do, and WaveSurfer is removed. This avoids the 60–290 ms frame WebKit spends on each new WaveSurfer instance and the redraw from its resize observer.

Stored peaks are drawn as soon as a recording is selected, and the file version is checked afterwards. If the file changed on disk, the waveform is replaced when the new peaks arrive. A stale waveform can therefore show briefly after an outside edit, which the watcher usually catches first. Peaks are stored as binary instead of JSON, and the peaks for the rows above and below the selection are loaded ahead of time. The engine and the waveform share one definition of which recordings neighbour the selection.

### Windows

Graze ships on Windows as well as macOS. Testing uses a separate Windows PC. There is no CI on every push, because the GitHub Actions budget would not cover it. A manually triggered workflow builds the macOS and Windows releases.

### Dynamic collections

A dynamic collection is a saved view: the search, column filters, and collection filters as they were when saved. Opening one applies its view visibly in the filter bar. Changing it offers **Update collection** and **Save as new**. It holds only Library recordings, like a regular collection. It appears among the collections in the sidebar with its own icon, and it is not a drop target because its membership is computed.

Two starter dynamic collections are created once and can be deleted: **Needs cataloguing** and **Recorded in the last 30 days**.

The filters improve alongside:

- Search matches each word of the query against any catalogue field, so `rain roof` finds a recording tagged `rain` with the title "Tin roof".
- Dates can be relative, such as "in the last 30 days" or "this year", so saved views stay current.
- Tags, location, and mic offer the existing values with counts. Picking several tags requires all of them.
- Loudness, peak, and "needs cataloguing" can be filtered.
- Collection filters say that they match any of the chosen collections.

### Map

Coordinates belong to locations. Each distinct location value, such as "Gqeberha", is pinned once and every recording with that location shares the pin. A recording can override it with its own point. When a location is first pinned, a bundled place-name list suggests where to put it. Location values name the overall place only. Finer detail, such as the area within it, goes in the title.

The map is MapLibre's globe projection, which flattens into a regular map as it zooms in. It works offline with a bundled low-detail world. Fetching detailed tiles is an opt-in setting, off by default.

A **Map** view in the sidebar replaces the table with the map. Pins cluster when zoomed out. Selecting a pin or cluster lists its recordings over the map, and **Show in Library** turns the selection into a location filter, which can be saved as a dynamic collection. The detail panel shows the selected recording's pin with **Set location on map**. The map shows Library recordings only.

### Drift

Drift is generative listening: an endless, layered playback of excerpts from a place, a collection, or a dynamic collection. Listening is the goal; nothing is saved. Place soundscapes, started from the map, are the main use.

Drift has two controls, density and skip. It runs on fixed defaults: excerpts of 20–90 s, equal-power crossfades of 8–15 s, level-matched gains, and no recording twice in a row. The playbar lists the recordings currently audible, each linking to its recording.

### Playback extras

Output device selection, varispeed and pitch preview, and audible scrubbing, built on the native engine.

## Parked ideas

- **Find similar.** Compute spectral features in the peak pass and offer **More like this**, as Sononym and Soundly do.
- **Sound atlas.** Lay the library out by sonic similarity, with location as colour.
- **GPX geotagging.** Match a phone's GPS track to recordings by recording time.
- **Render soundscapes.** Render a Drift recipe to a file, or extend one recording to any length with crossfaded loops.
- **Waveform thumbnails, recently played, region drag-out, and rating.** Seen in other sound libraries. Left out until there is a felt need.

## Milestones

### Windows bring-up

- **Status.** Not started. [Track document](roadmap/windows-bring-up.md)
- **Scope.** Run a build on a Windows PC, widen the asset protocol scope beyond `$HOME` and `/Volumes`, and record what breaks.

### Waveform loading

- **Status.** In progress. [Track document](roadmap/waveform-loading.md)
- **Scope.** Binary peaks, drawing stored peaks before the version check, neighbour preloading, and a canvas waveform that replaces WaveSurfer.

### Native playback

- **Status.** Not started. [Track document](roadmap/native-playback.md)
- **Scope.** A Rust playback engine matching today's playback, with instant start and gapless loops, replacing the media element and the playback clock.

### Dynamic collections

- **Status.** Not started. [Track document](roadmap/dynamic-collections.md)
- **Scope.** Saved views as sidebar collections, starter collections, and the five filter improvements.

### Drag-out

Carried over from the [redesign](redesign.md#drag-out). [Track document](roadmap/drag-out.md)

### Windows

- **Status.** Not started. [Track document](roadmap/windows.md)
- **Scope.** Fix the bring-up findings, verify Graze on the Windows PC, and add a manual release workflow for macOS and Windows.

### Map

- **Status.** Not started. [Track document](roadmap/map.md)
- **Scope.** Location coordinates, a bundled gazetteer and basemap, the globe and map view, and the detail-panel pin.

### Drift

- **Status.** Not started. [Track document](roadmap/drift.md)
- **Scope.** Generative listening from places, collections, and dynamic collections.

### Playback extras

- **Status.** Not started. [Track document](roadmap/playback-extras.md)
- **Scope.** Output device selection, varispeed and pitch, and scrubbing.
