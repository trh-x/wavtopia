// The same thin wrapper as test/lib.mjs, for browsers (main thread, Worker
// and AudioWorklet).
export class Song {
  constructor(M, bytes) {
    this.M = M;
    const ptr = M._malloc(bytes.length);
    M.HEAPU8.set(bytes, ptr);
    this.h = M._wt_create(ptr, bytes.length);
    M._free(ptr);
    if (!this.h) throw new Error("libopenmpt could not load the module");
    this.mod = M._wt_module(this.h);
    this.bufFrames = 4096;
    this.buf = M._malloc(this.bufFrames * 2 * 4);
  }
  get channels() { return this.M._openmpt_module_get_num_channels(this.mod); }
  get duration() { return this.M._openmpt_module_get_duration_seconds(this.mod); }
  solo(ch) { this.M._wt_solo(this.h, ch); }
  // Renders interleaved stereo; calls onChunk(view, framesSoFar) or returns a copy.
  render(frames, sampleRate, onChunk) {
    const out = onChunk ? null : new Float32Array(frames * 2);
    let done = 0;
    while (done < frames) {
      const want = Math.min(this.bufFrames, frames - done);
      const got = this.M._openmpt_module_read_interleaved_float_stereo(this.mod, sampleRate, want, this.buf);
      if (got === 0) break;
      const chunk = this.M.HEAPF32.subarray(this.buf >> 2, (this.buf >> 2) + got * 2);
      if (onChunk) onChunk(chunk, done); else out.set(chunk, done * 2);
      done += got;
    }
    return out ? out.subarray(0, done * 2) : done;
  }
  // Renders planar stereo straight into two channel arrays (AudioWorklet).
  renderPlanar(left, right, sampleRate) {
    const n = left.length;
    const got = this.M._openmpt_module_read_interleaved_float_stereo(this.mod, sampleRate, n, this.buf);
    const h = this.M.HEAPF32, b = this.buf >> 2;
    for (let i = 0; i < got; i++) { left[i] = h[b + i * 2]; right[i] = h[b + i * 2 + 1]; }
    for (let i = got; i < n; i++) { left[i] = 0; right[i] = 0; }
    return got;
  }
  destroy() { this.M._free(this.buf); this.M._wt_destroy(this.h); }
}

export function speedTest(M, bytes, sampleRate) {
  const t0 = performance.now();
  const s = new Song(M, bytes);
  const loadMs = performance.now() - t0;
  const t1 = performance.now();
  let peak = 0;
  const frames = s.render(Infinity, sampleRate, (c) => { for (let i = 0; i < c.length; i += 64) { const a = Math.abs(c[i]); if (a > peak) peak = a; } });
  const renderMs = performance.now() - t1;
  const channels = s.channels;
  // One stem alone, as for a stem download.
  const st = new Song(M, bytes);
  st.solo(0);
  const t2 = performance.now();
  st.render(Infinity, sampleRate, () => {});
  const stemMs = performance.now() - t2;
  s.destroy(); st.destroy();
  const seconds = frames / sampleRate;
  return { channels, seconds: +seconds.toFixed(1), loadMs: +loadMs.toFixed(1), renderMs: +renderMs.toFixed(0), speed: +(seconds * 1000 / renderMs).toFixed(0), stemMs: +stemMs.toFixed(0), peak: +peak.toFixed(3) };
}
