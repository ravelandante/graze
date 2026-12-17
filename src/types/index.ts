export type RecordingStatus = "inbox" | "library" | "rejected";
export type TriageDecision = "keep" | "reject" | "restore";
export type RecordingPresence = "present" | "missing" | "offline";

export type Scope =
  | { kind: RecordingStatus }
  | { kind: "collection"; id: number }
  | { kind: "dynamic"; id: number }
  | { kind: "map" };

export interface Recording {
  id: number;
  libraryFolderId: number;
  filePath: string;
  fileName: string;
  // The name the file had when Graze first saw it, kept through renames.
  originalFileName: string;
  title: string | null;
  artist: string | null;
  notes: string | null;
  tags: string[];
  location: string | null;
  mic: string | null;
  perspective: string | null;
  // The recording's own point, which overrides its location's pin.
  latitude: number | null;
  longitude: number | null;
  // The own point's places, or else the location pin's, null without either. Kept in step with
  // the pins by withLocationPlaces.
  region: string | null;
  country: string | null;
  continent: string | null;
  // BWF bext chunk fields
  originator: string | null; // device/recorder name
  originatorReference: string | null;
  timeReference: number | null; // sample offset from midnight
  bwfDescription: string | null;
  // Derived
  recordedAt: string | null; // BWF date/time or file creation time in UTC
  durationSeconds: number | null;
  sampleRate: number | null;
  bitDepth: number | null;
  channels: number | null;
  format: string | null; // 'wav' | 'mp3'
  fileSizeBytes: number | null;
  fileVersion: string | null;
  audioHash: string | null;
  // Measured with the peaks, so null until they are computed for this file version.
  loudnessLufs: number | null;
  samplePeak: number | null;
  importedAt: string;
  status: RecordingStatus;
  catalogueDirty: boolean;
  statusBeforeRejection: Exclude<RecordingStatus, "rejected"> | null;
  presence: RecordingPresence;
}

export interface Point {
  latitude: number;
  longitude: number;
}

// From the gazetteer place nearest a pin. A far pin's region is empty.
export interface Places {
  region: string;
  country: string;
  continent: string;
}

export type Pin = Point & Places;

export type PinTarget =
  { kind: "location"; name: string } | { kind: "recordings"; ids: number[] };

export type RecordingDetails = Pick<
  Recording,
  "title" | "notes" | "location" | "mic" | "perspective"
>;

export type RecordingColumn = keyof Recording;
export type RecordingColumnVisibility = Partial<
  Record<RecordingColumn, boolean>
>;

export interface LibraryFolder {
  id: number;
  path: string;
  isDefault: boolean;
}

export interface Collection {
  id: number;
  name: string;
  description: string | null;
  createdAt: string;
}

export interface RecordingCollection {
  recordingId: number;
  collectionId: number;
}
