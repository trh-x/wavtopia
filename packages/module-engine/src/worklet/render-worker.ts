/**
 * A Web Worker that renders a module as a WAV or FLAC file, for downloads
 * (`@wavtopia/module-engine/render-worker`). Send it a RenderRequest; it
 * replies with progress, then the file or an error.
 */
import { loadEngine, loadFlac } from "../browser";
import { renderFlac, renderWav } from "../wav";
import type { RenderRequest, RenderResponse } from "./protocol";

const reply = (message: RenderResponse, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(message, transfer);

self.onmessage = async (event: MessageEvent<RenderRequest>) => {
  const { bytes, channel, format } = event.data;
  try {
    const [engine, flac] = await Promise.all([
      loadEngine(),
      format === "flac" ? loadFlac() : null,
    ]);
    const song = engine.load(new Uint8Array(bytes));
    try {
      const options = {
        channel: channel ?? undefined,
        onProgress: (fraction: number) => reply({ type: "progress", fraction }),
      };
      const file = flac ? renderFlac(song, flac, options) : renderWav(song, options);
      const buffer = file.buffer as ArrayBuffer;
      reply({ type: "done", file: buffer }, [buffer]);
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
