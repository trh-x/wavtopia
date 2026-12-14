/**
 * A Web Worker that renders a module as a WAV file, for downloads
 * (`@wavtopia/module-engine/render-worker`). Send it a RenderRequest; it
 * replies with progress, then the file or an error.
 */
import { loadEngine } from "../browser";
import { renderWav } from "../wav";
import type { RenderRequest, RenderResponse } from "./protocol";

const reply = (message: RenderResponse, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(message, transfer);

self.onmessage = async (event: MessageEvent<RenderRequest>) => {
  const { bytes, channel } = event.data;
  try {
    const engine = await loadEngine();
    const song = engine.load(new Uint8Array(bytes));
    try {
      const wav = renderWav(song, {
        channel: channel ?? undefined,
        onProgress: (fraction) => reply({ type: "progress", fraction }),
      });
      reply({ type: "done", wav: wav.buffer as ArrayBuffer }, [wav.buffer as ArrayBuffer]);
    } finally {
      song.dispose();
    }
  } catch (error) {
    reply({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
