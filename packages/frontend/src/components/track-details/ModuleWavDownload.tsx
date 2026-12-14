import { useEffect, useRef, useState } from "react";
import RenderWorker from "@wavtopia/module-engine/render-worker?worker";
import type {
  RenderRequest,
  RenderResponse,
} from "@wavtopia/module-engine/shared";
import { api } from "@/api/client";
import { useAuthToken } from "@/hooks/useAuthToken";
import type { Stem, Track } from "@/types";

type DownloadState =
  | { status: "idle" }
  | { status: "rendering"; fraction: number }
  | { status: "error"; message: string };

/** A file name for the download, from the track's title and the stem's name. */
function wavFileName(track: Pick<Track, "title">, stem?: Pick<Stem, "name">) {
  const name = stem ? `${track.title} - ${stem.name}` : track.title;
  return `${name.replace(/[\\/:*?"<>|\n\r\t]/g, "_").trim() || "track"}.wav`;
}

function saveFile(bytes: ArrayBuffer, fileName: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before freeing the file
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/**
 * Renders a WAV of a module track, or of one stem's channel, in a Web Worker
 * with the same engine as playback, then saves it and records the download.
 */
function useModuleWavDownload(track: Track, stem?: Stem) {
  const { token } = useAuthToken();
  const [state, setState] = useState<DownloadState>({ status: "idle" });
  const workerRef = useRef<Worker | null>(null);

  // Stop rendering if the page goes away
  useEffect(() => () => workerRef.current?.terminate(), []);

  const start = async () => {
    if (state.status === "rendering") return;
    setState({ status: "rendering", fraction: 0 });
    try {
      const bytes = await api.track.getModule(track.id, token);
      const wav = await new Promise<ArrayBuffer>((resolve, reject) => {
        const worker = new RenderWorker();
        workerRef.current = worker;
        worker.onmessage = (event: MessageEvent<RenderResponse>) => {
          const message = event.data;
          if (message.type === "progress") {
            setState({ status: "rendering", fraction: message.fraction });
          } else if (message.type === "done") {
            resolve(message.wav);
          } else {
            reject(new Error(message.message));
          }
        };
        worker.onerror = (event) => reject(new Error(event.message));
        const request: RenderRequest = {
          bytes,
          channel: stem?.channel ?? null,
        };
        worker.postMessage(request, [bytes]);
      }).finally(() => {
        workerRef.current?.terminate();
        workerRef.current = null;
      });

      saveFile(wav, wavFileName(track, stem));
      setState({ status: "idle" });
      api.track
        .recordUsage(track.id, { eventType: "DOWNLOAD", format: "WAV" }, token, stem?.id)
        .catch((error) => console.error("Failed to record the download:", error));
    } catch (error) {
      console.error("Failed to render the WAV:", error);
      setState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return { state, start };
}

/**
 * A WAV download button for a module track or one of its stems, rendered in
 * the browser rather than converted by the media service.
 */
export function ModuleWavDownload({
  track,
  stem,
  small,
}: {
  track: Track;
  stem?: Stem;
  small?: boolean;
}) {
  const { state, start } = useModuleWavDownload(track, stem);
  const rendering = state.status === "rendering";

  return (
    <button
      type="button"
      onClick={start}
      disabled={rendering}
      className={`inline-flex items-center space-x-1 ${
        small ? "text-sm" : ""
      } text-primary-600 hover:text-primary-700 font-medium ${
        rendering ? "opacity-70 cursor-wait" : ""
      } ${state.status === "error" ? "opacity-50" : ""}`}
      title={
        state.status === "error"
          ? `The WAV couldn't be made: ${state.message}`
          : "Render a WAV in your browser"
      }
    >
      {rendering && (
        <svg
          className="animate-spin h-4 w-4"
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <circle
            className="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="4"
          />
          <path
            className="opacity-75"
            fill="currentColor"
            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
          />
        </svg>
      )}
      <span>
        WAV
        {rendering && ` ${Math.round(state.fraction * 100)}%`}
      </span>
    </button>
  );
}
