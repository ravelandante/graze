# Sound detection

Milestone not started. Part of the [improvements](../improvements.md#sound-detection).

A local audio-classification model finds where sounds are present in each recording. The detections suggest tags, mark the waveform, and flag unwanted sounds.

- [ ] [Choose the model](#choose-the-model)
- [ ] [Analyse recordings in the background](#analyse-recordings-in-the-background)
- [ ] [Store detections and embeddings](#store-detections-and-embeddings)
- [ ] [Map classes to tags](#map-classes-to-tags)
- [ ] [Prototype the markers](#prototype-the-markers)
- [ ] [Mark detections on the waveform](#mark-detections-on-the-waveform)
- [ ] [Suggest tags](#suggest-tags)
- [ ] [Filter and trim around unwanted sounds](#filter-and-trim-around-unwanted-sounds)
- [ ] [Add analysis settings](#add-analysis-settings)

## Choose the model

YAMNet and EfficientAT's `mn10_as` run as ONNX in Rust, through `tract` or `ort`, over about 20 recordings covering rain, streams, birds, wind, traffic, and speech. The model whose per-window results more often match what is heard is kept. `tract` is preferred because it is pure Rust and needs nothing extra on Windows. If `mn10_as` does not run without a fight, YAMNet is kept. The classes that fire on these recordings feed the tag mapping.

**Verification.** The chosen model's output in Rust matches its reference implementation on the same audio. The comparison and its result are recorded here.

## Analyse recordings in the background

A queue modelled on the peak queue analyses every recording in Inbox and Library, selected recording first, after peaks and below playback. It shares the decoder and resampler with the peak pass, downmixes to mono at 16 kHz, and smooths scores into segments. Results are tied to the file version and an analysis version, so a changed file or a new model re-analyses.

**Verification.** A new recording is analysed without being selected. Selecting one moves it to the front of the queue. Trimming a recording re-analyses it. Playback does not stutter while analysis runs.

## Store detections and embeddings

For each class whose score passes a floor of about 0.1, the library stores the segments with their start, end, peak, and mean confidence. Each recording also stores the mean and maximum of its embeddings for a later **Find similar**.

**Verification.** A five-minute recording stores a few kilobytes of segments. Raising a display threshold hides weaker segments without re-analysis.

## Map classes to tags

A data file maps AudioSet classes to about 30–40 lower-case tags, with a broad tag alongside a specific one where useful, such as `stream` with `water`. It marks the classes unwanted by default: speech, vehicles, aircraft, dogs, music, and microphone wind noise. It also holds the thresholds for suggesting and showing a class.

**Verification.** Each tag in the file is suggested by at least one of the test recordings or is deliberately kept for a common sound.

## Prototype the markers

A throwaway prototype shows the same detections two ways: a lane under the waveform with one row per class, and tinted regions over the waveform. The design that reads better on overlapping sounds and trim regions is kept.

**Verification.** The choice and its reason are recorded here.

## Mark detections on the waveform

The chosen design shows mapped and unwanted classes in the waveform, spectrogram, and zoomed views. Clicking a detection seeks to it, and `[` and `]` jump to the previous and next detection boundary. Unwanted sounds share one warning colour, so clean stretches show as the gaps. Clipping, found from full-scale runs of samples in the analysis pass, is marked the same way.

**Verification.** Markers line up with the audio at every zoom. `[` and `]` move the playhead between boundaries. A clipped recording shows where it clips.

## Suggest tags

Suggested tags appear as faded chips with their confidence beside the detail panel's tags, in Inbox and Library. Clicking one accepts it and writes it like any tag. `T` accepts all of them. With several recordings selected, a chip shows how many it applies to, such as "rain · 7 of 9", and accepting it tags those. A dismissed suggestion stays dismissed until the file changes.

**Verification.** Accepting a suggestion writes the tag into the file. Nothing is written without accepting. A dismissed suggestion does not return after restarting, and can return after a trim.

## Filter and trim around unwanted sounds

Filters find recordings with a given unwanted sound, such as "Has speech". Unanalysed recordings match neither the filter nor its negation. **Trim to clean stretch** sets the trim points around the longest stretch with no unwanted sound, with a short margin, and leaves applying the trim to the user. Unwanted sounds never change a recording's status.

**Verification.** "Has speech" lists the recordings with detected speech. **Trim to clean stretch** places the points so that auditioning the trim plays no unwanted sound.

## Add analysis settings

Settings has an **Analysis** section. **Pause analysis** stops the queue. Each class from the mapping file can be marked unwanted or not, starting from the file's defaults, and the change shows straight away without re-analysis. **Delete analysis data** shows the space used and, after confirming, deletes detections, embeddings, and dismissed suggestions and turns analysis off. Accepted tags stay in the files.

**Verification.** Pausing stops analysis until resumed. Marking speech as wanted removes its warning markers and filter matches. Deleting analysis data frees the space shown and nothing is analysed until analysis is turned back on.
