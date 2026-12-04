import { invoke } from "@tauri-apps/api/core";
import { dirname, join } from "@tauri-apps/api/path";
import { Command } from "@tauri-apps/plugin-shell";
import { rename, remove } from "@tauri-apps/plugin-fs";
import type { RecordingInsert } from "./db";
import { loadTrimFadeMs } from "./settings";

async function runAudioTool(tool: "ffmpeg" | "ffprobe", args: string[]) {
  const output = await Command.create(tool, args).execute();
  if (output.code !== 0) {
    throw new Error(`${tool} exited ${output.code}: ${output.stderr}`);
  }
  return output;
}

async function ffmpeg(args: string[]) {
  return runAudioTool("ffmpeg", ["-nostdin", ...args]);
}

interface AudioStream {
  codec_name: string;
  sample_rate: string;
  channels: number;
  bits_per_sample?: number;
  bits_per_raw_sample?: string;
  duration_ts?: number;
  time_base: string;
}

async function probeAudio(path: string): Promise<AudioStream> {
  const result = await runAudioTool("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "a:0",
    "-show_streams",
    "-of",
    "json",
    path,
  ]);
  const { streams } = JSON.parse(result.stdout) as { streams: AudioStream[] };
  const stream = streams[0];
  if (
    !stream?.codec_name ||
    !(Number(stream.sample_rate) > 0) ||
    !stream.channels
  ) {
    throw new Error(`Could not determine the audio format of ${path}`);
  }
  return stream;
}

function bitDepth(stream: AudioStream) {
  return Number(stream.bits_per_raw_sample) || stream.bits_per_sample;
}

function exportCodec(input: AudioStream, format: "wav" | "mp3") {
  if (format === "mp3") return { encoder: "libmp3lame", codec: "mp3" };
  if (input.codec_name.startsWith("pcm_")) {
    return {
      encoder: input.codec_name,
      codec: input.codec_name,
      depth: bitDepth(input),
    };
  }
  return { encoder: "pcm_s16le", codec: "pcm_s16le", depth: 16 };
}

const LOUDNESS_TARGET = "loudnorm=I=-23:TP=-2:LRA=7";

async function measureLoudness(path: string) {
  const analysis = await ffmpeg([
    "-i",
    path,
    "-map",
    "0:a:0",
    "-af",
    `${LOUDNESS_TARGET}:print_format=json`,
    "-f",
    "null",
    "-",
  ]);
  const match = analysis.stderr.match(/\{[^{}]*"input_i"[^{}]*\}/);
  return match ? (JSON.parse(match[0]) as Record<string, string>) : null;
}

function normalizationFilter(stats: Record<string, string> | null) {
  if (!stats) return LOUDNESS_TARGET;

  const measurements = [
    { option: "measured_I", value: Number(stats.input_i), min: -99, max: 0 },
    { option: "measured_TP", value: Number(stats.input_tp), min: -99, max: 99 },
    { option: "measured_LRA", value: Number(stats.input_lra), min: 0, max: 99 },
    {
      option: "measured_thresh",
      value: Number(stats.input_thresh),
      min: -99,
      max: 0,
    },
  ];
  if (
    !measurements.every(({ value, min, max }) => value >= min && value <= max)
  ) {
    return LOUDNESS_TARGET;
  }
  return [
    LOUDNESS_TARGET,
    ...measurements.map(({ option, value }) => `${option}=${value}`),
    "linear=true",
  ].join(":");
}

async function encodeExport<T>(
  inputPath: string,
  input: AudioStream,
  filter: string,
  publish: (token: string, staged: string) => Promise<T>,
  expectedFrames?: number,
): Promise<T> {
  const format = /\.mp3$/i.test(inputPath) ? "mp3" : "wav";
  const { encoder, codec, depth } = exportCodec(input, format);
  const random = crypto.getRandomValues(new Uint8Array(16));
  const token = Array.from(random, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const staged = await join(
    await dirname(inputPath),
    `.graze-export-${token}.tmp`,
  );

  try {
    await ffmpeg([
      "-i",
      inputPath,
      "-map",
      "0:a:0",
      "-af",
      filter,
      "-c:a",
      encoder,
      "-ar",
      input.sample_rate,
      "-f",
      format,
      "-n",
      staged,
    ]);
    const output = await probeAudio(staged);
    if (
      output.codec_name !== codec ||
      output.sample_rate !== input.sample_rate ||
      output.channels !== input.channels ||
      (depth != null && bitDepth(output) !== depth)
    ) {
      throw new Error("Export does not match the intended audio format");
    }
    const frames = streamFrames(output);
    if (
      !(frames > 0) ||
      (expectedFrames != null && frames !== expectedFrames)
    ) {
      throw new Error("Export does not contain the requested audio");
    }
    return await publish(token, staged);
  } catch (error) {
    await invoke("finish_audio_export", {
      filePath: inputPath,
      token,
      kind: null,
    }).catch((cleanupError) =>
      console.warn("Could not remove staged export:", cleanupError),
    );
    throw error;
  }
}

export async function normalizeFile(inputPath: string): Promise<string> {
  const input = await probeAudio(inputPath);
  const analysis = await measureLoudness(inputPath);
  return encodeExport(
    inputPath,
    input,
    normalizationFilter(analysis),
    (token) =>
      invoke<string>("finish_audio_export", {
        filePath: inputPath,
        token,
        kind: "normalized",
      }),
  );
}

function streamFrames(stream: AudioStream) {
  const [num, den] = stream.time_base.split("/").map(Number);
  return Math.round(
    ((stream.duration_ts ?? NaN) * num * Number(stream.sample_rate)) / den,
  );
}

export async function writeFileMetadata(
  filePath: string,
  fields: { title?: string | null; comment?: string | null },
): Promise<void> {
  if (/\.wav$/i.test(filePath)) {
    return invoke("write_wave_tags", {
      filePath,
      title: fields.title ?? null,
      comment: fields.comment ?? null,
    });
  }
  const ext = filePath.match(/\.\w+$/)?.[0] ?? "";
  const tmpPath = filePath.slice(0, -ext.length) + ".graze_tmp" + ext;

  const metaArgs: string[] = [];
  metaArgs.push("-metadata", `title=${fields.title ?? ""}`);
  metaArgs.push("-metadata", `comment=${fields.comment ?? ""}`);

  try {
    await ffmpeg([
      "-i",
      filePath,
      "-codec",
      "copy",
      "-map_metadata", // carry all existing metadata forward first
      "0",
      ...metaArgs,
      "-y",
      tmpPath,
    ]);
    await rename(tmpPath, filePath);
  } catch (err) {
    // clean up temp file
    try {
      await remove(tmpPath);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export async function trimFile(
  inputPath: string,
  startSeconds: number,
  endSeconds: number,
  version: string,
  originalsRoot: string | null,
): Promise<RecordingInsert> {
  if (
    !Number.isFinite(startSeconds) ||
    !Number.isFinite(endSeconds) ||
    startSeconds < 0 ||
    endSeconds <= startSeconds
  ) {
    throw new Error("Invalid trim range");
  }

  const input = await probeAudio(inputPath);
  const rate = Number(input.sample_rate);
  const start = Math.round(startSeconds * rate);
  const end = Math.round(endSeconds * rate);
  if (
    !Number.isSafeInteger(end) ||
    end <= start ||
    !(end <= streamFrames(input))
  ) {
    throw new Error(
      "Trim range is outside the recording or contains no samples",
    );
  }
  const frames = end - start;
  const fadeFrames = Math.min(
    Math.round((loadTrimFadeMs() * rate) / 1000),
    Math.floor((frames - 1) / 2),
  );
  const filters = [
    `atrim=start_sample=${start}:end_sample=${end}`,
    "asetpts=PTS-STARTPTS",
  ];
  if (fadeFrames > 0) {
    // Both ramps reach silence on the boundary samples of the cut.
    filters.push(
      `afade=t=in:ns=${fadeFrames}`,
      `afade=t=out:ss=${frames - 1 - fadeFrames}:ns=${fadeFrames}`,
    );
  }
  // MP3 encoding adds frame padding and stores the playback boundaries as gapless metadata.
  const expectedFrames = /\.wav$/i.test(inputPath) ? frames : undefined;
  return encodeExport(
    inputPath,
    input,
    filters.join(","),
    async (token, staged) => {
      const stats = await measureLoudness(staged);
      if (!stats) throw new Error("Could not measure the trimmed audio");
      const loudness = Number(stats.input_i);
      const saved = await invoke<RecordingInsert>("commit_trim", {
        filePath: inputPath,
        token,
        version,
        startFrame: start,
        frames,
        originalsRoot,
      });
      return {
        ...saved,
        loudnessLufs: Number.isFinite(loudness) ? loudness : null,
      };
    },
    expectedFrames,
  );
}
