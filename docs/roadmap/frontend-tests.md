# Frontend tests

Milestone in progress.

- [x] Set up Vitest and cover library workflows.
- [ ] Cover browsing and audio workflows.

Run `npm test` for a single run or `npm run test:watch` while editing. The
suite uses the existing Vite config and runs in Node with native and persistence
boundaries mocked.

The library checks cover startup, import, reconciliation and relinking, triage,
emptying Rejected, catalogue edits and tags, location pins, and file organisation.
