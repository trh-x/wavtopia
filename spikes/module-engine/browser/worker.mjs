import createEngine from "./engine.mjs";
import { speedTest } from "./song.mjs";
self.onmessage = async (e) => {
  try {
    const t0 = performance.now();
    const M = await createEngine();
    const initMs = performance.now() - t0;
    self.postMessage({ ok: true, initMs: +initMs.toFixed(0), ...speedTest(M, new Uint8Array(e.data.bytes), e.data.sampleRate) });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err && err.stack || err) });
  }
};
