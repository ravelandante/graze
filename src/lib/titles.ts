import type { Recording } from "@types";

// The organise path template's tokens, rendered the same way, so that a title and a path built
// from the same fields agree.
const TOKENS = [
  "year",
  "month",
  "date",
  "time",
  "location",
  "region",
  "country",
  "device",
  "mic",
  "original",
] as const;
type Token = (typeof TOKENS)[number];
type Part = { literal: string } | { token: Token };

export type TitleFields = Pick<
  Recording,
  | "recordedAt"
  | "location"
  | "region"
  | "country"
  | "originator"
  | "mic"
  | "fileName"
  | "originalFileName"
>;

export function parseTitlePattern(pattern: string): Part[] {
  if (!pattern.trim()) throw new Error("Enter a title pattern.");
  if (pattern.includes("/")) throw new Error("A title can't contain /.");
  const parts: Part[] = [];
  let rest = pattern;
  for (;;) {
    const open = rest.indexOf("{");
    const literal = open === -1 ? rest : rest.slice(0, open);
    if (literal.includes("}"))
      throw new Error("Unexpected closing brace in the title pattern.");
    parts.push({ literal });
    if (open === -1) return parts;
    const close = rest.indexOf("}", open);
    if (close === -1) throw new Error("Close each token with a closing brace.");
    const name = rest.slice(open + 1, close);
    if (name === "title")
      throw new Error("A title pattern can't contain {title}.");
    if (!(TOKENS as readonly string[]).includes(name))
      throw new Error(`Unknown title token {${name}}.`);
    parts.push({ token: name as Token });
    rest = rest.slice(close + 1);
  }
}

let cached: { pattern: string; parts: Part[] | null } | undefined;

function cachedParts(pattern: string): Part[] | null {
  if (cached?.pattern !== pattern) {
    let parts: Part[] | null;
    try {
      parts = parseTitlePattern(pattern);
    } catch {
      parts = null;
    }
    cached = { pattern, parts };
  }
  return cached.parts;
}

// null when every token is empty, so that an untitled recording stays untitled.
export function renderTitle(
  pattern: string,
  recording: TitleFields,
): string | null {
  const parts = cachedParts(pattern);
  if (!parts) return null;
  const [day, clock = ""] = (recording.recordedAt ?? "").split("T");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
  const time = /^([01]\d|2[0-3]):[0-5]\d/.test(clock)
    ? clock.slice(0, 5).replace(":", "-")
    : "";
  const name = recording.originalFileName || recording.fileName;
  const dot = name.lastIndexOf(".");
  const values: Record<Token, string> = {
    year: date.slice(0, 4),
    month: date.slice(5, 7),
    date,
    time,
    location: recording.location?.trim() ?? "",
    region: recording.region ?? "",
    country: recording.country ?? "",
    device: recording.originator?.trim() ?? "",
    mic: recording.mic?.trim() ?? "",
    original: dot > 0 ? name.slice(0, dot) : name,
  };
  if (parts.every((part) => !("token" in part) || !values[part.token]))
    return null;

  let rendered = "";
  let literal = "";
  let skippedToken = false;
  for (const part of parts) {
    if ("literal" in part) {
      literal =
        rendered === "" && skippedToken
          ? trimSeparators(part.literal, "start")
          : part.literal;
      continue;
    }
    const value = values[part.token];
    skippedToken = !value;
    rendered += skippedToken ? trimSeparators(literal, "end") : literal + value;
    literal = "";
  }
  if (!skippedToken || trimSeparators(literal, "end") !== "")
    rendered += literal;
  return rendered.trim() || null;
}

const SEPARATOR = /[\s\-–—_.,+]/u;

function trimSeparators(text: string, side: "start" | "end"): string {
  const chars = [...text];
  if (side === "start") {
    while (chars.length && SEPARATOR.test(chars[0])) chars.shift();
  } else {
    while (chars.length && SEPARATOR.test(chars[chars.length - 1])) chars.pop();
  }
  return chars.join("");
}

type Titled = TitleFields & Pick<Recording, "title" | "status">;

// A title is automatic while it is empty in the Library or still equals what the pattern made from
// the fields before the edit, so a typed title is never overwritten. Untitled Inbox recordings
// stay untitled until they are kept.
export function nextTitle(
  before: Titled,
  after: Titled,
  pattern: string | null,
): string | null {
  if (!pattern) return after.title;
  if (!after.title?.trim())
    return after.status === "library"
      ? (renderTitle(pattern, after) ?? after.title)
      : after.title;
  if (
    after.title === before.title &&
    before.title === renderTitle(pattern, before)
  )
    return renderTitle(pattern, after);
  return after.title;
}

// Titles that still follow the previous pattern, with what the new one makes of them.
export function retitles(
  recordings: (TitleFields & Pick<Recording, "id" | "title">)[],
  from: string,
  to: string,
): Map<number, string | null> {
  const titles = new Map<number, string | null>();
  for (const recording of recordings) {
    if (!recording.title?.trim()) continue;
    if (recording.title !== renderTitle(from, recording)) continue;
    const title = renderTitle(to, recording);
    if (title !== recording.title) titles.set(recording.id, title);
  }
  return titles;
}

// Untitled Library recordings with what the pattern makes of them, leaving out those it can't title.
export function emptyTitles(
  recordings: (TitleFields & Pick<Recording, "id" | "title" | "status">)[],
  pattern: string,
): Map<number, string> {
  const titles = new Map<number, string>();
  for (const recording of recordings) {
    if (recording.status !== "library" || recording.title?.trim()) continue;
    const title = renderTitle(pattern, recording);
    if (title) titles.set(recording.id, title);
  }
  return titles;
}
