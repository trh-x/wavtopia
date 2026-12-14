/**
 * The Node entry point. Browsers load the engine differently (phase 3 of
 * docs/plans/browser-module-playback.md adds that entry point).
 */
import type { EngineFactory } from "./emscripten";
import type { FlacFactory, FlacModule } from "./flac";
import { ModuleEngine } from "./engine";

export { ModuleEngine, Song, isMonoBlock } from "./engine";
export type { Checkpoint } from "./engine";
export type { EngineModule } from "./emscripten";
export * from "./settings";
export * from "./version";
export * from "./wav";
export { FlacEncoder, FLAC_COMPRESSION_LEVEL } from "./flac";
export type { FlacModule } from "./flac";

// wasm/load.cjs imports the engine's ES module with Node's own import(),
// which TypeScript would otherwise compile to require().
// eslint-disable-next-line @typescript-eslint/no-var-requires
const importEngine = require("../wasm/load.cjs") as () => Promise<{
  default: EngineFactory;
}>;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const importFlac = require("../wasm/load-flac.cjs") as () => Promise<{
  default: FlacFactory;
}>;

let enginePromise: Promise<ModuleEngine> | null = null;
let flacPromise: Promise<FlacModule> | null = null;

/** Loads the FLAC encoder, once per process. */
export function loadFlac(): Promise<FlacModule> {
  flacPromise ??= importFlac().then(({ default: createFlac }) => createFlac());
  return flacPromise;
}

/**
 * Loads the engine, once per process. Each call returns the same engine; it
 * can load any number of songs.
 */
export function loadEngine(): Promise<ModuleEngine> {
  enginePromise ??= importEngine().then(
    async ({ default: createEngine }) => new ModuleEngine(await createEngine())
  );
  return enginePromise;
}
