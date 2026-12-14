// AudioWorkletProcessor that plays a module with the engine.
import createEngine from "./engine.mjs";
import { Song } from "./song.mjs";

let M = null, initError = null;
// A real clock for timing blocks: performance.now() where the scope has it,
// otherwise Date.now(), whose 1 ms steps average out over many blocks.
const clock = typeof globalThis.performance !== "undefined" ? () => globalThis.performance.now() : () => Date.now();
// AudioWorkletGlobalScope has no performance object in Chrome, and the
// Emscripten runtime reads its clock from it.
if (typeof globalThis.performance === "undefined") {
  const start = currentTime;
  globalThis.performance = { now: () => (currentTime - start) * 1000 };
}
// Nor crypto: libopenmpt seeds a random source through getRandomValues.
// Rendering doesn't depend on it (renders are deterministic).
if (typeof globalThis.crypto === "undefined") {
  globalThis.crypto = { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (Math.random() * 256) | 0; return a; } };
}
try {
  // createEngine resolves synchronously in practice (WASM_ASYNC_COMPILATION=0),
  // but it still returns a promise.
  createEngine().then((m) => { M = m; }, (e) => { initError = String(e); });
} catch (e) {
  initError = String(e && e.stack || e);
}

class ModuleProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.bytes = new Uint8Array(options.processorOptions.bytes);
    this.song = null;
    this.blocks = 0;
    this.renderTime = 0;
    this.port.onmessage = (e) => {
      if (e.data === "stats") this.port.postMessage({ blocks: this.blocks, renderMs: this.renderTime, avgBlockUs: this.blocks ? (this.renderTime * 1000) / this.blocks : 0 });
      if (e.data && e.data.mute !== undefined) this.M._wt_set_channel_mute(this.song.h, e.data.mute, e.data.muted ? 1 : 0);
    };
  }
  process(inputs, outputs) {
    if (initError) { this.port.postMessage({ error: initError }); initError = null; return false; }
    if (!M) return true;
    if (!this.song) {
      try { this.song = new Song(M, this.bytes); this.M = M; this.port.postMessage({ ready: true, channels: this.song.channels }); }
      catch (e) { this.port.postMessage({ error: String(e) }); return false; }
    }
    const out = outputs[0];
    const t0 = clock();
    this.song.renderPlanar(out[0], out[1], sampleRate);
    this.renderTime += clock() - t0;
    this.blocks++;
    return true;
  }
}
registerProcessor("module-processor", ModuleProcessor);
