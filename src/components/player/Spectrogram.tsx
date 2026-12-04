import { useEffect, useRef } from "react";
import type { Recording } from "@types";
import type { TrimAudition } from "@hooks/useTrimAudition";
import { useSpectrogram } from "@hooks/useSpectrogram";
import { createPlaybackClock } from "@lib/playbackClock";
import { ROSEUS } from "@lib/roseus";
import { SPECTROGRAM_BANDS, SPECTROGRAM_COLUMNS } from "@lib/spectrogram";

interface Props {
  recording: Recording;
  height: number;
  audioEl: HTMLAudioElement;
  audition: TrimAudition | null;
}

export function Spectrogram({ recording, height, audioEl, audition }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const audioElRef = useRef(audioEl);
  const { status, data, retry } = useSpectrogram(recording, true);

  useEffect(() => {
    audioElRef.current = audioEl;
  }, [audioEl]);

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

  // Moved per frame outside React, and through the same smoothed clock as the
  // waveform playhead so both views move alike.
  useEffect(() => {
    const player = audioEl;
    const clock = createPlaybackClock(player);
    let frame = 0;
    function draw() {
      const cursor = cursorRef.current;
      if (!cursor || !Number.isFinite(audioEl.duration) || !audioEl.duration)
        return;
      const time = audition?.currentTime() ?? clock.currentTime();
      cursor.style.left = `${(time / audioEl.duration) * 100}%`;
    }
    function tick() {
      draw();
      frame = requestAnimationFrame(tick);
    }
    function start() {
      cancelAnimationFrame(frame);
      tick();
    }
    function stop() {
      cancelAnimationFrame(frame);
      draw();
    }
    if (audition) {
      start();
      return () => {
        cancelAnimationFrame(frame);
        clock.dispose();
      };
    }
    const stillEvents = ["seeked", "timeupdate", "durationchange"];
    player.addEventListener("play", start);
    for (const event of stillEvents) player.addEventListener(event, draw);
    player.addEventListener("pause", stop);
    if (player.paused) draw();
    else start();
    return () => {
      cancelAnimationFrame(frame);
      player.removeEventListener("play", start);
      for (const event of stillEvents) player.removeEventListener(event, draw);
      player.removeEventListener("pause", stop);
      clock.dispose();
    };
  }, [audioEl, audition]);

  function handleClick(e: React.MouseEvent) {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const el = audioElRef.current;
    if (el.duration) el.currentTime = ratio * el.duration;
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
        className="block h-full w-full cursor-pointer"
        // Inherit once ready: an explicit "visible" would override the
        // Playbar hiding this view.
        style={{ visibility: status === "ready" ? undefined : "hidden" }}
        onClick={handleClick}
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
