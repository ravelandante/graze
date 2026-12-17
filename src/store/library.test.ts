import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@lib/db";
import { recording } from "../test/recording";
import { useStore } from ".";
import { catalogueDraftKey } from "./catalogueDrafts";

vi.mock("@tauri-apps/api/core");
vi.mock("@lib/db");

const native = vi.mocked(invoke);
const state = useStore.getState;
const folder = { id: 1, path: "/library", isDefault: true };

function nativeReplies(replies: Record<string, unknown>) {
  native.mockImplementation(async (command) => {
    if (!(command in replies))
      throw new Error(`Unexpected command: ${command}`);
    return replies[command];
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  useStore.setState(useStore.getInitialState(), true);
  useStore.setState({
    libraryFolders: [folder],
    startPeakComputation: vi.fn().mockResolvedValue(undefined),
  });
  vi.mocked(db.fetchLocationPins).mockResolvedValue(new Map());
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("imports copied recordings into Inbox without relinking an existing row", async () => {
  const added = recording(2, { status: "inbox" });
  const existing = recording(1, {
    audioHash: added.audioHash,
    presence: "missing",
  });
  useStore.setState({ recordings: [existing] });
  nativeReplies({
    import_recordings: [added.filePath],
    scan_recordings: {
      recordings: [added],
      presentPaths: [],
      missingPaths: [],
      offlineRoots: [],
      audioHashes: [],
    },
  });
  vi.mocked(db.fetchRecordingsByPaths).mockResolvedValue([added]);

  await state().importRecordings("/sd-card", "Ingest/{date}", "preview-1");

  expect(db.upsertRecordings).toHaveBeenCalledWith([added], [], false);
  expect(state().recordings).toEqual([existing, added]);
  expect(state().status).toBe("Imported 1 recording to Inbox.");
});

it("loads the library and refreshes a relinked recording under its original ID", async () => {
  const missing = recording(1, { presence: "missing", title: "Dawn chorus" });
  const relinked = {
    ...missing,
    filePath: "/library/dawn.wav",
    fileName: "dawn.wav",
    presence: "present" as const,
  };
  const membership = new Map([[4, new Set([missing.id])]]);
  vi.mocked(db.fetchRecordings).mockResolvedValue([missing]);
  vi.mocked(db.fetchCollections).mockResolvedValue([]);
  vi.mocked(db.fetchDynamicCollections).mockResolvedValue([]);
  vi.mocked(db.fetchMemberships).mockResolvedValue(membership);
  vi.mocked(db.fetchPeakVersions).mockResolvedValue(new Map());
  vi.mocked(db.fetchLibraryFolders).mockResolvedValue([folder]);
  vi.mocked(db.fetchRecordingsByPaths).mockResolvedValue([relinked]);
  nativeReplies({
    watch_paths: undefined,
    scan_recordings: {
      recordings: [relinked],
      presentPaths: [],
      missingPaths: [],
      offlineRoots: [],
      audioHashes: [],
    },
  });

  await state().loadAll();
  expect(state()).toMatchObject({
    libraryLoaded: true,
    scope: { kind: "library" },
  });
  await state().reconcileLibrary();

  expect(db.upsertRecordings).toHaveBeenCalledWith([relinked], [], true);
  expect(state().recordings).toEqual([relinked]);
  expect(state().recordingMemberships.get(missing.id)).toEqual(new Set([4]));
});

it("keeps recordings with an automatic title and restores rejected takes to their prior scopes", async () => {
  const kept = recording(1, { status: "inbox", location: "Wetland" });
  const inbox = recording(2, { status: "inbox" });
  useStore.setState({ recordings: [kept, inbox], titlePattern: "{location}" });

  await state().applyTriageDecision([kept.id], "keep");
  expect(db.setRecordingTitles).toHaveBeenCalledWith(
    new Map([[kept.id, "Wetland"]]),
  );
  await state().applyTriageDecision([kept.id, inbox.id], "reject");
  expect(state().recordings.map(({ status }) => status)).toEqual([
    "rejected",
    "rejected",
  ]);
  await state().applyTriageDecision([kept.id, inbox.id], "restore");

  expect(state().recordings).toMatchObject([
    { id: kept.id, status: "library", title: "Wetland" },
    { id: inbox.id, status: "inbox" },
  ]);
});

it("rolls back triage when it cannot save the decision", async () => {
  const original = recording(1, { status: "inbox" });
  useStore.setState({ recordings: [original] });
  vi.mocked(db.updateRecordingStatuses).mockRejectedValueOnce(
    new Error("Read-only database"),
  );

  await state().applyTriageDecision([original.id], "reject");

  expect(state().recordings).toEqual([original]);
  expect(state().status).toContain("Read-only database");
});

it("empties Rejected while retaining files that failed to move", async () => {
  const moved = recording(1, { status: "rejected" });
  const locked = recording(2, { status: "rejected" });
  const kept = recording(3);
  useStore.setState({
    recordings: [moved, locked, kept],
    selectedRecordingId: moved.id,
    selectedIds: new Set([moved.id, locked.id]),
  });
  nativeReplies({
    trash_recordings: [
      { path: moved.filePath, error: null },
      { path: locked.filePath, error: "File in use" },
    ],
  });

  await state().emptyRejected();

  expect(db.deleteRecordings).toHaveBeenCalledWith([moved.id]);
  expect(state()).toMatchObject({
    recordings: [locked, kept],
    selectedRecordingId: null,
    selectedIds: new Set([locked.id]),
    trashErrors: new Map([[locked.id, "File in use"]]),
  });
});

it("writes a catalogue edit and its latest tags together while keeping a custom title", async () => {
  const original = recording(1, { title: "Dawn chorus", mic: "Stereo" });
  useStore.setState({ recordings: [original], titlePattern: "{mic}" });
  nativeReplies({
    set_recordings_tag: { [original.id]: ["birds"] },
    write_catalogue_metadata: { fileVersion: "v2", fileSizeBytes: 5760008 },
  });

  await state().saveRecordings([original.id], { mic: "Binaural" });
  await state().setRecordingsTag([original.id], "birds", true);
  await vi.runOnlyPendingTimersAsync();

  expect(db.updateRecording).toHaveBeenCalledWith(
    original.id,
    expect.objectContaining({ mic: "Binaural", title: "Dawn chorus" }),
  );
  const writes = native.mock.calls.filter(
    ([command]) => command === "write_catalogue_metadata",
  );
  expect(writes).toEqual([
    [
      "write_catalogue_metadata",
      expect.objectContaining({
        fields: expect.objectContaining({
          mic: "Binaural",
          title: "Dawn chorus",
          tags: ["birds"],
        }),
      }),
    ],
  ]);
  expect(state().recordings).toMatchObject([
    { fileVersion: "v2", catalogueDirty: false },
  ]);
});

it("keeps an exact-selection draft after a partial save and retries outstanding changes", async () => {
  const first = recording(1);
  const second = recording(2);
  useStore.setState({ recordings: [first, second], titlePattern: null });
  const key = catalogueDraftKey([first.id, second.id]);
  const updates = vi.mocked(db.updateRecording);
  let finishFirstWrite!: () => void;
  const firstWrite = new Promise<void>((resolve) => {
    finishFirstWrite = resolve;
  });
  updates
    .mockReturnValueOnce(firstWrite)
    .mockRejectedValueOnce(new Error("Read-only database"))
    .mockResolvedValue(undefined);

  state().editCatalogueDraft([second.id, first.id], "notes", "Pair draft");
  const saving = state().saveCatalogueDraft(key);
  expect(state().catalogueDrafts.get(key)?.status).toBe("saving");
  await state().saveCatalogueDraft(key);
  state().editCatalogueDraft([first.id], "notes", "Single draft");
  finishFirstWrite();
  await saving;

  expect(state().recordings.map(({ notes }) => notes)).toEqual([
    "Pair draft",
    null,
  ]);
  expect(state().catalogueDrafts.get(key)).toMatchObject({
    changes: { notes: "Pair draft" },
    status: "failed",
  });

  await state().saveCatalogueDraft(key);
  expect(updates.mock.calls.map(([id]) => id)).toEqual([
    first.id,
    second.id,
    second.id,
  ]);
  expect(state().recordings.map(({ notes }) => notes)).toEqual([
    "Pair draft",
    "Pair draft",
  ]);
  expect(state().catalogueDrafts.has(key)).toBe(false);
  expect(state().catalogueDrafts.get(String(first.id))?.changes.notes).toBe(
    "Single draft",
  );
});

it("discards drafts containing a removed recording without saving them to the remaining subset", async () => {
  const removed = recording(1, { status: "rejected" });
  const kept = recording(2);
  useStore.setState({ recordings: [removed, kept] });
  nativeReplies({
    trash_recordings: [{ path: removed.filePath, error: null }],
  });
  const key = catalogueDraftKey([removed.id, kept.id]);
  state().editCatalogueDraft([removed.id, kept.id], "notes", "Pair draft");
  state().editCatalogueDraft([kept.id], "notes", "Single draft");

  const removing = state().emptyRejected();
  const saving = state().saveCatalogueDraft(key);
  await Promise.all([removing, saving]);

  expect(state().catalogueDrafts.has(key)).toBe(false);
  expect(state().catalogueDrafts.get(String(kept.id))?.changes.notes).toBe(
    "Single draft",
  );
  expect(state().recordings).toEqual([kept]);
  expect(db.updateRecording).not.toHaveBeenCalled();
});

it("applies a location pin to recordings that inherit it while preserving their own pins", async () => {
  const inherited = recording(1, { location: "Wetland" });
  const own = recording(2, {
    location: "Wetland",
    latitude: 51.5,
    longitude: -0.1,
    country: "United Kingdom",
  });
  useStore.setState({ recordings: [inherited, own], titlePattern: null });
  const point = { latitude: -34.06, longitude: 18.48 };
  const places = {
    region: "Western Cape",
    country: "South Africa",
    continent: "Africa",
  };
  vi.mocked(db.setLocationPin).mockResolvedValue(places);

  await expect(state().pinLocation("Wetland", point)).resolves.toBe(true);

  expect(state().locationPins.get("Wetland")).toEqual({ ...point, ...places });
  expect(state().recordings).toEqual([{ ...inherited, ...places }, own]);
});

it("refreshes organised paths without losing the selected recording", async () => {
  const original = recording(1, { title: "Dawn chorus" });
  const filePath = "/library/Dawn chorus.wav";
  const moved = {
    ...original,
    filePath,
    fileName: "Dawn chorus.wav",
    fileVersion: "v2",
  };
  const move = {
    id: original.id,
    fromPath: original.filePath,
    toPath: filePath,
  };
  useStore.setState({
    recordings: [original],
    peakVersions: new Map([[original.id, "v1"]]),
  });
  state().setSelectedRecordingId(original.id);
  nativeReplies({ apply_organise_moves: { moved: [move], issues: [] } });
  vi.mocked(db.fetchRecordingsByPaths).mockResolvedValue([moved]);

  await state().applyOrganiseMoves("{title}", [move]);

  expect(state().recordings).toEqual([moved]);
  expect(state().selectedRecordingId).toBe(original.id);
  expect(state().peakVersions.get(original.id)).toBe("v2");
});
