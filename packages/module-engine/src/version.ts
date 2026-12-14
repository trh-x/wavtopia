/** The libopenmpt release that wasm/engine.mjs is built from. */
export const LIBOPENMPT_VERSION = "0.8.10";

/**
 * Identifies the engine build, settings included. It's stored with each track
 * rendered by it. Change it whenever a change to the build or to settings.ts
 * could change the output, so that stored audio and waveforms can be
 * re-rendered.
 */
export const ENGINE_VERSION = `libopenmpt-${LIBOPENMPT_VERSION}+1`;
