import { useEffect, useRef } from "react";
import type { Recording } from "@types";
import type { TrimAudition } from "@hooks/useTrimAudition";
import { useSpectrogram } from "@hooks/useSpectrogram";
import { playbackPosition, player, useTimelineDuration } from "@lib/playback";
import { ROSEUS } from "@lib/roseus";
import { SPECTROGRAM_BANDS, SPECTROGRAM_COLUMNS } from "@lib/spectrogram";

interface Props {
  recording: Recording;
  height: number;
  canSeek: boolean;
  audition: TrimAudition | null;
}

export function Spectrogram({ recording, height, canSeek, audition }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const { status, data, retry } = useSpectrogram(recording, true);
  const duration = useTimelineDuration(recording);

  useEffect(() => {
    const context = canvasRef.current?.getContext("2d");
    if (!context || !data) return;
    const image = context.createImageData(
      SPECTROGRAM_COLUMNS,
      SPECTROGRAM_BANDS,
    );
    for (let column = 0; column < SPECTROGRAM_COLUMNS; column++) {
      for (let band = 0; band < SPECTROGRAM_BANDS; band++) {
        const color = data[column * SPECTROGRAM_BANDS + band] * 3;
        // Low frequencies at the bottom.
        const pixel =
          ((SPECTROGRAM_BANDS - 1 - band) * SPECTROGRAM_COLUMNS + column) * 4;
        image.data[pixel] = ROSEUS[color];
        image.data[pixel + 1] = ROSEUS[color + 1];
        image.data[pixel + 2] = ROSEUS[color + 2];
        image.data[pixel + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  }, [data]);

  // Moved per frame outside React, from the same position as the waveform
  // playhead so both views move alike.
  useEffect(() => {
    const cursor = cursorRef.current;
    if (!cursor || duration <= 0) return;
    let frame = 0;
    let previous = NaN;
    const draw = () => {
      const time = audition?.currentTime() ?? playbackPosition.currentTime();
      if (time !== previous) {
        previous = time;
        cursor.style.left = `${(time / duration) * 100}%`;
      }
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [audition, duration]);

  function handleClick(e: React.MouseEvent) {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    if (duration > 0)
      void player.seek(recording, ratio * duration).catch(() => undefined);
  }

  if (recording.presence !== "present") {
    return (
      <p
        role="status"
        className="grid place-items-center text-xs text-zinc-400"
        style={{ height }}
      >
        {recording.presence === "offline"
          ? "Library folder offline"
          : "File missing"}
      </p>
    );
  }

  return (
    <div className="relative w-full" style={{ height }}>
      {status === "loading" && (
        <div className="absolute inset-0 animate-pulse rounded bg-zinc-800" />
      )}
      {status === "error" && (
        <div className="absolute inset-0 grid place-items-center">
          <button
            type="button"
            onClick={retry}
            className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-700"
          >
            Retry spectrogram
          </button>
        </div>
      )}
      <canvas
        ref={canvasRef}
        width={SPECTROGRAM_COLUMNS}
        height={SPECTROGRAM_BANDS}
        className={`block h-full w-full${canSeek ? " cursor-pointer" : ""}`}
        // Inherit once ready: an explicit "visible" would override the
        // Playbar hiding this view.
        style={{ visibility: status === "ready" ? undefined : "hidden" }}
        onClick={canSeek ? handleClick : undefined}
      />
      <div
        ref={cursorRef}
        className="pointer-events-none absolute top-0 bottom-0"
        style={{
          left: 0,
          width: 1,
          background: "rgba(228,228,231,0.5)",
          zIndex: 10,
        }}
      />
    </div>
  );
}
