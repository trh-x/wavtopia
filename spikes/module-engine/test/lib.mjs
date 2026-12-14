// Small JS wrapper over dist/engine.mjs for the spike's Node scripts.
import createEngine from "../dist/engine.mjs";

export const SAMPLE_RATE = 44100;

export async function loadEngine() {
  const M = await createEngine();
  const version = () => {
    const p = M._openmpt_get_library_version();
    return `${(p >>> 24) & 0xff}.${(p >>> 16) & 0xff}.${p & 0xffff}`;
  };
  return { M, version: version() };
}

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
  get position() { return this.M._openmpt_module_get_position_seconds(this.mod); }
  get order() { return this.M._openmpt_module_get_current_order(this.mod); }
  get row() { return this.M._openmpt_module_get_current_row(this.mod); }
  metadata(key) {
    const k = this.M.stringToNewUTF8(key);
    const p = this.M._openmpt_module_get_metadata(this.mod, k);
    this.M._free(k);
    const s = this.M.UTF8ToString(p);
    this.M._openmpt_free_string(p);
    return s;
  }
  ctl(key, value) {
    const k = this.M.stringToNewUTF8(key), v = this.M.stringToNewUTF8(value);
    const ok = this.M._openmpt_module_ctl_set_text(this.mod, k, v);
    this.M._free(k); this.M._free(v);
    return ok;
  }
  solo(channel) { this.M._wt_solo(this.h, channel); }
  mute(channel, muted) { this.M._wt_set_channel_mute(this.h, channel, muted ? 1 : 0); }
  seekSeconds(s) { return this.M._openmpt_module_set_position_seconds(this.mod, s); }
  seekOrderRow(o, r) { return this.M._openmpt_module_set_position_order_row(this.mod, o, r); }
  // Renders up to `frames` interleaved stereo frames into a new Float32Array.
  // Stops early at the end of the song.
  render(frames, onChunk) {
    const out = onChunk ? null : new Float32Array(frames * 2);
    let done = 0;
    while (done < frames) {
      const want = Math.min(this.bufFrames, frames - done);
      const got = this.M._openmpt_module_read_interleaved_float_stereo(this.mod, SAMPLE_RATE, want, this.buf);
      if (got === 0) break;
      const chunk = this.M.HEAPF32.subarray(this.buf >> 2, (this.buf >> 2) + got * 2);
      if (onChunk) onChunk(chunk, done); else out.set(chunk, done * 2);
      done += got;
    }
    return out ? out.subarray(0, done * 2) : done;
  }
  destroy() { this.M._free(this.buf); this.M._wt_destroy(this.h); }
}
