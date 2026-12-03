import { useCallback, useEffect, useState } from "react";
import type { Recording } from "@types";
import { loadSpectrogram } from "@lib/spectrogram";

type Source = Pick<Recording, "filePath" | "fileVersion" | "presence">;

type SpectrogramState =
  | { status: "loading"; data?: undefined }
  | { status: "ready"; data: Uint8Array }
  | { status: "error"; data?: undefined };

export function useSpectrogram(
  recording: Source | undefined,
  enabled: boolean,
) {
  const filePath =
    enabled && recording?.presence === "present"
      ? recording.filePath
      : undefined;
  const fileVersion = recording?.fileVersion ?? null;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<SpectrogramState>({ status: "loading" });

  useEffect(() => {
    if (!filePath) return;
    let current = true;
    setState({ status: "loading" });
    loadSpectrogram(filePath, fileVersion).then(
      (data) => {
        if (current) setState({ status: "ready", data });
      },
      (err: unknown) => {
        console.warn(`Could not prepare spectrogram for ${filePath}:`, err);
        if (current) setState({ status: "error" });
      },
    );
    return () => {
      current = false;
    };
  }, [filePath, fileVersion, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}
