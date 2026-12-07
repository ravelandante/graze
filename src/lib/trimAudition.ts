import { convertFileSrc, invoke, Resource } from "@tauri-apps/api/core";
import type { TrimRegion } from "@hooks/useTrim";
import { createLevelChain, type LevelChain } from "./levelMatch";

export interface AuditionClip {
  currentTime(): number;
  play(from: number, loop: boolean): Promise<void>;
  setLoop(loop: boolean): void;
  limit(end: number): void;
  dispose(): void;
}

interface ClipEvents {
  ended: () => void;
  failed: (error: unknown) => void;
}

function bufferedClip(
  context: AudioContext,
  buffer: AudioBuffer,
  level: LevelChain,
  span: TrimRegion,
  events: ClipEvents,
): AuditionClip {
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(level.input);
  source.onended = events.ended;

  const duration = Math.min(buffer.duration, span.end - span.start);
  source.loopEnd = duration;
  let offset = 0;
  let startedAt = context.currentTime;
  let end = duration;

  function elapsed() {
    const seconds = offset + Math.max(0, context.currentTime - startedAt);
    return source.loop ? seconds % duration : Math.min(end, seconds);
  }

  return {
    currentTime: () => span.start + elapsed(),
    async play(from, loop) {
      source.loop = loop;
      offset = Math.min(duration, from - span.start);
      startedAt = context.currentTime;
      source.start(startedAt, offset);
    },
    setLoop(loop) {
      if (source.loop === loop) return;
      offset = elapsed();
      startedAt = context.currentTime;
      source.loop = loop;
    },
    limit(boundary) {
      offset = elapsed();
      startedAt = context.currentTime;
      source.loop = false;
      end = Math.min(duration, boundary - span.start);
      source.stop(startedAt + Math.max(0, end - offset));
    },
    dispose() {
      source.onended = null;
      source.disconnect();
      level.dispose();
      try {
        source.stop();
      } catch {
        // The clip can be discarded before it starts.
      }
    },
  };
}

function streamingClip(
  url: string,
  file: Resource,
  span: TrimRegion,
  gainDb: number | null,
  events: ClipEvents,
): AuditionClip {
  const player = new Audio(url);
  // Without Web Audio the element can only attenuate, so boosts are skipped.
  player.volume = Math.min(1, gainDb == null ? 1 : 10 ** (gainDb / 20));
  let loop = false;
  let end = span.end;
  let stopped = false;
  let frame = 0;
  let startTime = span.start;

  function currentTime() {
    if (player.readyState < HTMLMediaElement.HAVE_METADATA) return startTime;
    return Math.min(end, span.start + player.currentTime);
  }

  function onEnded() {
    if (!loop) {
      events.ended();
      return;
    }
    // Reload because WebKit can stall when it loops an asset URL natively.
    startTime = span.start;
    player.load();
    void player.play().catch(events.failed);
  }

  function onError() {
    events.failed(player.error?.message || "Could not load the audition audio");
  }

  player.addEventListener("ended", onEnded);
  player.addEventListener("error", onError);

  return {
    currentTime,
    async play(from, repeat) {
      loop = repeat;
      startTime = from;
      if (from > span.start) player.currentTime = from - span.start;
      await player.play();
    },
    setLoop(repeat) {
      loop = repeat;
    },
    limit(boundary) {
      loop = false;
      end = Math.min(span.end, boundary);
      cancelAnimationFrame(frame);
      if (end === span.end) return;
      function checkBoundary() {
        if (stopped || player.ended) return;
        if (currentTime() >= end) {
          player.pause();
          events.ended();
          return;
        }
        frame = requestAnimationFrame(checkBoundary);
      }
      checkBoundary();
    },
    dispose() {
      stopped = true;
      cancelAnimationFrame(frame);
      player.removeEventListener("ended", onEnded);
      player.removeEventListener("error", onError);
      player.pause();
      player.removeAttribute("src");
      player.load();
      void file.close().catch(console.error);
    },
  };
}

export async function prepareAuditionClip(
  filePath: string,
  span: TrimRegion,
  context: AudioContext | null,
  channels: number,
  gainDb: number | null,
  signal: AbortSignal,
  events: ClipEvents,
): Promise<AuditionClip> {
  const { path, rid, bytes } = await invoke<{
    path: string;
    rid: number;
    bytes: number;
  }>("prepare_trim_preview", {
    filePath,
    start: span.start,
    end: span.end,
  });
  const file = new Resource(rid);
  let streaming = false;
  try {
    signal.throwIfAborted();
    const url = convertFileSrc(path);
    // Bound both the WAV download and the resampled float buffer.
    const limit = 16 * 1024 * 1024;
    const decodedBytes =
      (span.end - span.start) * (context?.sampleRate ?? 0) * channels * 4;
    if (
      context?.state === "running" &&
      bytes <= limit &&
      decodedBytes <= 2 * limit
    ) {
      try {
        const response = await fetch(url, { signal });
        if (response.ok) {
          const buffer = await context.decodeAudioData(
            await response.arrayBuffer(),
          );
          signal.throwIfAborted();
          if (buffer.length > 0) {
            const level = await createLevelChain(context, gainDb);
            return bufferedClip(context, buffer, level, span, events);
          }
        }
      } catch {
        signal.throwIfAborted();
      }
    }

    const clip = streamingClip(url, file, span, gainDb, events);
    streaming = true;
    return clip;
  } finally {
    if (!streaming) await file.close().catch(console.error);
  }
}
