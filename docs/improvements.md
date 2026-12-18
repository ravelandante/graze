# Graze improvements

This plan records the decisions from the December 2026 improvements review, held as the redesign neared completion. It covers playback, waveform loading, Windows, dynamic collections, a map of locations, generative listening, and sound detection.

[Implementation progress](roadmap/README.md#improvements)

**Recommended order.** First, get a Windows build running to learn how much the Windows track involves. Then fix waveform loading, which does not depend on the engine, and replace the WebView's media element with native playback. Dynamic collections comes next. The full Windows milestone follows the engine so that Windows playback is checked only once. The map comes before Drift because place soundscapes start from the map. Sound detection depends on nothing else and can come at any point after native playback.

## Decisions

### Native playback

Playback moves from the WebView's media element to a Rust engine that decodes with Symphonia and plays through cpal, which uses CoreAudio on macOS and WASAPI on Windows. The engine reports positions from the samples it delivers to the output, so the playhead stays in step with the audio and `src/lib/playbackClock.ts` is removed. It also behaves the same in WebKit and WebView2.

The first release matches today's playback: play, pause, seek, loop, trim audition, level match with its limiter, and autoplay. It adds instant start, by decoding the beginning of neighbouring recordings ahead of time, and gapless loops. Output device selection, varispeed and pitch, and scrubbing wait for [Playback extras](#playback-extras).

### Waveforms

Graze draws its own waveform on a canvas that stays mounted, as the zoomed waveform and spectrogram already do, and WaveSurfer is removed. This avoids the 60–290 ms frame WebKit spends on each new WaveSurfer instance and the redraw from its resize observer.

Stored peaks are drawn as soon as a recording is selected, and the file version is checked afterwards. If the file changed on disk, the waveform is replaced when the new peaks arrive. A stale waveform can therefore show briefly after an outside edit, which the watcher usually catches first. Peaks are stored as binary instead of JSON, and the peaks for the rows above and below the selection are loaded ahead of time. The engine and the waveform share one definition of which recordings neighbour the selection.

### Windows

Graze ships on Windows as well as macOS. Testing uses a separate Windows PC. There is no CI on every push, because the GitHub Actions budget would not cover it. A manually triggered workflow builds the macOS and Windows releases. Until then, a manual **Build** workflow produces unsigned Windows, macOS, and Linux bundles for testing.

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

### Sound detection

An audio-classification model runs locally over every recording, in Inbox and Library, and finds where sounds such as speech, rain, birds, or traffic are present. The detections serve three jobs: suggesting tags, marking the waveform so long takes can be navigated, and flagging unwanted sounds for trimming or rejection. MediaPipe's audio classifier is not used directly because it has no desktop API that Rust can call; the same kind of model runs in Rust instead.

The model is either YAMNet or EfficientAT's `mn10_as`, chosen by comparing both on real recordings. Both recognise the AudioSet classes and are about 20 MB, so the model is bundled and analysis is on by default. Analysis runs in its own background queue, after peaks and below playback, and can be paused.

A mapping file turns AudioSet classes into about 30–40 lower-case tags, suggesting a broad tag alongside a specific one where useful, such as `stream` with `water`. It also marks which classes are unwanted by default, such as speech, vehicles, aircraft, dogs, music, and microphone wind noise. Settings lets each class be marked unwanted or not. Editing the tags each class suggests waits for a later milestone.

For each class, the library stores the segments where its score passes a low floor, with their confidence. Thresholds, the mapping, and the unwanted choices apply when detections are read, so changing them needs no re-analysis. Each recording also stores a summary embedding for a later **Find similar**. Settings can delete all analysis data, which also turns analysis off.

Suggested tags are never written to a file without being accepted. They appear as faded chips with their confidence in the detail panel, including for several selected recordings. Dismissing one is remembered until the file changes. Unwanted sounds and clipping are shown on the waveform, can be filtered, and never reject a recording on their own. **Trim to clean stretch** sets the trim points around the longest stretch with no unwanted sound.

### Playback extras

Output device selection, varispeed and pitch preview, and audible scrubbing, built on the native engine.

### Workflow refinements

Running a real recording workflow through Graze asked for three changes. The place search accepts typed coordinates as well as names. A title pattern, on by default, gives untitled recordings a title that is saved to the file: it stays automatic, following edits to its fields and changes to the pattern, until a title is typed. Pins gain a region, country and continent from the nearest gazetteer place, so that recordings can be browsed by place. A hierarchy built by hand, such as grouping locations under "Norfolk Coast", waits until the automatic one proves too coarse.

## Parked ideas

- **Find similar.** Offer **More like this**, as Sononym and Soundly do, from the embeddings stored by [Sound detection](#sound-detection).
- **Sound atlas.** Lay the library out by sonic similarity, with location as colour.
- **GPX geotagging.** Match a phone's GPS track to recordings by recording time.
- **Render soundscapes.** Render a Drift recipe to a file, or extend one recording to any length with crossfaded loops.
- **Editable tag mapping.** Let users change the tags each detected class suggests, to match their own conventions.
- **Handling-noise trim suggestions.** Propose trim points around bumps and clicks at the start and end of a take.
- **Bird species.** BirdNET, narrowed by the recording's location and date. Its models' licence may not allow commercial use.
- **Slate transcription.** Transcribe a spoken slate at the start of a take with Whisper to suggest a title or notes.
- **Speech warning on drag-out.** Warn before dragging out a recording with detected speech.
- **Text search by sound.** Search for sounds by description with a CLAP model, downloaded on request because of its size.
- **Waveform thumbnails, recently played, region drag-out, and rating.** Seen in other sound libraries. Left out until there is a felt need.

## Milestones

### Windows bring-up

- **Status.** In progress. [Track document](roadmap/windows-bring-up.md)
- **Scope.** Run a build on a Windows PC, widen the asset protocol scope beyond `$HOME` and `/Volumes`, and record what breaks.

### Waveform loading

- **Status.** Complete. [Track document](roadmap/waveform-loading.md)
- **Scope.** Binary peaks, drawing stored peaks before the version check, neighbour preloading, and a canvas waveform that replaces WaveSurfer.

### Native playback

- **Status.** Complete. [Track document](roadmap/native-playback.md)
- **Scope.** A Rust playback engine matching today's playback, with instant start and gapless loops, replacing the media element and the playback clock.

### Dynamic collections

- **Status.** In progress. [Track document](roadmap/dynamic-collections.md)
- **Scope.** Saved views as sidebar collections, starter collections, and the five filter improvements.

### Windows

- **Status.** Not started. [Track document](roadmap/windows.md)
- **Scope.** Fix the bring-up findings, verify Graze on the Windows PC, and add a manual release workflow for macOS and Windows.

### Map

- **Status.** Complete. [Track document](roadmap/map.md)
- **Scope.** Location coordinates, a bundled gazetteer and basemap, the globe and map view, and the detail-panel pin.

### Drift

- **Status.** Not started. [Track document](roadmap/drift.md)
- **Scope.** Generative listening from places, collections, and dynamic collections.

### Sound detection

- **Status.** Not started. [Track document](roadmap/sound-detection.md)
- **Scope.** A local audio-classification model, an analysis queue, tag suggestions, detection markers on the waveform, unwanted-sound filters, **Trim to clean stretch**, and analysis settings.

### Playback extras

- **Status.** In progress. [Track document](roadmap/playback-extras.md)
- **Scope.** Output device selection, varispeed and pitch, and scrubbing.

### Workflow refinements

- **Status.** In progress. [Track document](roadmap/workflow-refinements.md)
- **Scope.** Typed coordinates, a title pattern with saved automatic titles, and a place hierarchy derived from pins.
