# Large-library performance

Milestone in progress.

- [x] [Virtualize recording rows](#virtualize-recording-rows)
- [x] [Defer recording search and measure typing latency](#defer-recording-search)
- [x] [Reduce column resize updates and measure resize responsiveness](#limit-column-resize-updates)
- [ ] Make import and watcher updates proportional to the batch.
- [ ] Limit and deduplicate waveform work.
- [ ] Batch bulk deletion and collection edits.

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
