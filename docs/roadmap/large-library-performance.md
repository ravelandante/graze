# Large-library performance

Milestone in progress.

- [x] [Virtualize recording rows](#virtualize-recording-rows)
- [ ] Defer recording search and measure typing latency.
- [ ] Reduce column resize updates and measure resize responsiveness.
- [ ] Make import and watcher updates proportional to the batch.
- [ ] Limit and deduplicate waveform work.
- [ ] Batch bulk deletion and collection edits.

## Virtualize recording rows

The table mounts the rows near the viewport and uses spacer rows to maintain the scroll height. Sorting, range selection, and context actions use the full filtered result set.

In a headless Chromium fixture with 20,000 recordings and a 600 px viewport, the table went from 20,000 mounted recording rows to 25 at either end and 31 in the middle. The fixture verified the sticky header, sorting, Shift-click across unmounted rows, context menu target counts, dragging a selection to a collection, column visibility, viewport resizing, and shrinking results. Frontend lint and the production build passed.

A native macOS WKWebView fixture confirmed the initial and middle row counts, the sticky header, and final row alignment.
