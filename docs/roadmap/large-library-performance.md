# Large-library performance

Milestone complete.

- [x] [Virtualize recording rows](#virtualize-recording-rows)
- [x] [Defer recording search and measure typing latency](#defer-recording-search)
- [x] [Reduce column resize updates and measure resize responsiveness](#limit-column-resize-updates)
- [x] [Use path sets for import and watcher lookups](#use-path-sets-for-batch-lookups)
- [x] [Fetch affected recording rows and patch the store](#refresh-only-affected-recordings)
- [x] [Reuse known paths at startup and deduplicate overlapping folder listings](#skip-known-and-duplicate-paths-at-startup)
- [x] [Share one bounded waveform queue](#share-one-bounded-waveform-queue)
- [x] [Render the selected waveform from native peaks when they arrive](#render-the-waveform-from-native-peaks)
- [x] [Track file versions for queued work and persisted peaks](#track-peak-file-versions)
- [x] [Batch bulk recording deletion](#batch-bulk-recording-deletion)
- [x] [Batch collection edits](#batch-collection-edits)

## Virtualize recording rows

The table mounts the rows near the viewport and uses spacer rows to maintain the scroll height. Sorting, range selection, and context actions use the full filtered result set.

In a headless Chromium fixture with 20,000 recordings and a 600 px viewport, the table went from 20,000 mounted recording rows to 25 at either end and 31 in the middle. The fixture verified the sticky header, sorting, Shift-click across unmounted rows, context menu target counts, dragging a selection to a collection, column visibility, viewport resizing, and shrinking results. Frontend lint and the production build passed.

A native macOS WKWebView fixture confirmed the initial and middle row counts, the sticky header, and final row alignment.

## Defer recording search

The search input updates immediately. A deferred query drives the table results, their empty state, and the player's filtered queue. Collection and column filters still apply immediately.

In headless Chromium with 20,000 recordings and 50 sampled edits per run, the 95th-percentile time from `beforeinput` to the document's `input` listener dropped from 22.6–26.4 ms to 1.4–3.0 ms across two before-and-after runs and a final rerun. Time to the next animation-frame callback fell from 32.9–76.3 ms to 26.1–27.4 ms. The fixture verified case-insensitive matching, empty results, clearing search, collection filtering, rapid typing, and Next staying within the filtered queue. Frontend lint and the production build passed.

## Limit column resize updates

Column resizing uses the latest pointer position once per animation frame during a drag. Mouse release applies its position immediately. The drag also ends on window blur or when the table disappears.

In a headless Chromium fixture with 20,000 recordings, 100 mouse moves over about 435 ms produced 25 column width updates, down from 100. Both runs had 27 animation frame callbacks and ended at the same width. The 95th-percentile time from the most recent move to a width update rose from 0.9 ms to 5.3 ms. The fixture verified minimum widths, the final mouse position, resizing the last column, header and body alignment, and cleanup on blur and empty results. Frontend lint and the production build passed.

## Use path sets for batch lookups

Explicit imports, watched-folder scans, and watcher add and remove batches use a path set for their recording lookups. The actions preserve library order when handing recordings to waveform generation.

In three runs of the import action against 20,000 recordings and 20,000 paths, elapsed time dropped from 764–812 ms to 9–20 ms with mocked Tauri IPC. The large import still made 40,004 calls and fetched 20,000 recording rows. The small watcher add fixture still made nine calls and fetched 20,000 recording rows. The watcher remove fixture made one call and fetched no rows in both versions. The fixtures verified duplicate paths, waveform target order, and preservation of unrelated rows. Frontend lint and the production build passed.

## Refresh only affected recordings

Imports, watched-folder additions, and watcher add events query SQLite by path and merge the results into the current library. The merge preserves existing trim edits, collection memberships, and waveform state. Recordings stay ordered by newest import timestamp, with the recording ID breaking ties.

An in-memory SQLite fixture with a mocked Tauri bridge measured a two-file watcher addition against 20,000 recordings. Returned recording rows fell from 20,000 to two and bridge calls from seven to four. It took 13 ms, down from 166 ms. Importing 10,000 new files into that library returned 10,000 rows instead of 30,000 and made 20,001 bridge calls instead of 20,004. It took about 209 ms, down from 600 ms. The fixture verified indexed lookup, duplicate and quoted paths, a query for 40,000 paths, and preservation of a trim edit, missing status, and deletion that finished during a pending read. Frontend lint and the production build passed.

## Skip known and duplicate paths at startup

After loading the library and registering the watches, Graze scans all watched folders in one native call. The scan checks each exact path against the paths already in the library and those encountered earlier in the scan before extracting metadata. Startup merges the newly inserted rows and still checks all recordings for missing or returning files.

A Rust filesystem test verified that a known path and overlapping roots yield one candidate for the new file. In a SQLite fixture with 20,000 known recordings and two new paths, a mocked overlapping scan reduced metadata candidates from 20,003 to two. Reconciliation after the initial load made nine bridge calls instead of 20,014 and fetched two recording rows instead of 20,002. The warm restart fetched zero recording rows after the initial load. The fixture also verified missing and returning files, trim edits, collections, and waveform availability. Rust tests, frontend lint, and the production build passed.

## Share one bounded waveform queue

Imports and selection share one two-job peak queue. Pending work for the selected recording gets the next available slot, and requests for a recording already queued, running, or cached avoid a duplicate computation. A running job checks the recording's path, size, and availability before publishing its result. Full file-version tracking is a separate step.

A controlled IPC fixture verified the two-job limit across overlapping batches, selection priority, cached and missing files, cleanup after removal, stale results after a size change, and retry after failure. Frontend lint and the production build passed.

## Render the waveform from native peaks

The playbar shows a placeholder while peaks load and renders the waveform when they arrive. Playback keeps using the shared audio element. An unknown duration uses the audio element's metadata, and a failed peak load or computation offers a retry. A malformed saved peak array is regenerated through the shared queue.

A headless Chromium fixture with real audio playback and mocked native peak responses verified playback before peaks arrived, preservation of playback position, unknown duration, malformed cache recovery, retry, missing-file recovery, and cache reuse. The fixture recorded zero waveform fetches and zero Web Audio decodes. Frontend lint and the production build passed.

## Track peak file versions

Queued jobs and persisted peaks use a file version built from size, modification time, and platform file identity where available. Startup reuses its presence check to collect versions. Imports, selection, and watched-file changes also check the current version. The decoder checks the opened file before decoding and checks the path again afterward. Version 2 of the database leaves legacy peaks unstamped so they are regenerated before reuse.

The Rust tests verified migration from version 1 and rejection of a same-size Unix replacement with the original modification time. A SQLite fixture verified version-matched reads and replacement writes. A Chromium fixture with mocked watcher and native responses verified that a changed file evicts the displayed peaks and a stale completion cannot replace the new waveform. Rust tests, frontend lint, and the production build passed.

## Batch bulk recording deletion

Bulk removal sends the selected recording IDs in one SQLite delete. SQLite cascades the deletion to their trim edits and collection memberships. Graze updates its recordings, selection, memberships, and waveform state after the delete succeeds. A failure leaves the selection available for retry and shows an error.

In a SQLite fixture with a mocked Tauri bridge, removing 10,000 recordings took one database call instead of 10,000 and ran in 18 ms instead of 103 ms. A trigger aborted the batch on the second recording and rolled back the first deletion. The fixture verified that both SQLite and the store retained their previous state, then verified a successful retry, preservation of recordings outside the batch and their edits, and a batch with 40,000 IDs. Chromium verified the context menu error, unchanged selection, and successful retry. Frontend lint and the production build passed.

## Batch collection edits

Drag-and-drop and the recording context menu both apply collection membership changes with one SQLite statement. Overlapping edits run in order, and the store updates both membership maps after SQLite commits.

In a SQLite fixture with a mocked Tauri bridge, adding or removing 10,000 recordings took one database call instead of 10,000 for each operation. Addition took 5 ms instead of 50 ms, and removal took 6 ms instead of 32 ms. Injected failures rolled back both kinds of edit and left both store maps intact. The fixture also verified retry, overlapping edits, and a recording deleted while an addition was pending. Chromium verified drag-and-drop and context-menu edits, failure feedback, and retry. Frontend lint and the production build passed.
