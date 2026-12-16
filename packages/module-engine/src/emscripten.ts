/**
 * The functions wasm/engine.mjs exports. Names starting with `_wt_` come from
 * native/engine.c; the `_openmpt_` ones are libopenmpt's C API, which is
 * documented at https://lib.openmpt.org/doc/. Pointers are numbers.
 */
export interface EngineModule {
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  UTF8ToString(ptr: number): string;
  stringToNewUTF8(text: string): number;
  _malloc(size: number): number;
  _free(ptr: number): void;

  _wt_create(data: number, size: number): number;
  _wt_destroy(engine: number): void;
  _wt_module(engine: number): number;
  _wt_seed_random(engine: number, key: number): void;
  _wt_set_channel_mute(engine: number, channel: number, mute: number): void;
  _wt_get_channel_mute(engine: number, channel: number): number;

  _openmpt_get_string(key: number): number;
  _openmpt_free_string(str: number): void;
  _openmpt_module_get_num_channels(mod: number): number;
  _openmpt_module_get_duration_seconds(mod: number): number;
  _openmpt_module_read_interleaved_float_stereo(
    mod: number,
    sampleRate: number,
    count: number,
    buffer: number
  ): number;
  _openmpt_module_set_position_order_row(
    mod: number,
    order: number,
    row: number
  ): number;
  _openmpt_module_get_current_order(mod: number): number;
  _openmpt_module_get_current_row(mod: number): number;
  _openmpt_module_get_metadata(mod: number, key: number): number;
  _openmpt_module_set_repeat_count(mod: number, count: number): number;
  _openmpt_module_ctl_set_text(mod: number, ctl: number, value: number): number;
  _openmpt_module_set_render_param(mod: number, param: number, value: number): number;
  _openmpt_module_get_render_param(mod: number, param: number, value: number): number;
}

export type EngineFactory = () => Promise<EngineModule>;
