/**
 * The browser entry point (`@wavtopia/module-engine/browser`). It imports the
 * engine's ES module directly, which bundlers handle; the wasm is inlined, so
 * nothing else is fetched. Node code uses the package's main entry point.
 */
import createEngine from "../wasm/engine.mjs";
import { ModuleEngine } from "./engine";
import type { FlacModule } from "./flac";

export { ModuleEngine, Song, isMonoBlock } from "./engine";
export type { Checkpoint } from "./engine";
export * from "./settings";
export * from "./version";
export * from "./wav";
export { FlacEncoder, FLAC_COMPRESSION_LEVEL } from "./flac";
export type { FlacModule } from "./flac";
export * from "./worklet/protocol";

let enginePromise: Promise<ModuleEngine> | null = null;

/** Loads the engine, once per page or worker. */
export function loadEngine(): Promise<ModuleEngine> {
  enginePromise ??= createEngine().then((wasm) => new ModuleEngine(wasm));
  return enginePromise;
}

let flacPromise: Promise<FlacModule> | null = null;

/**
 * Loads the FLAC encoder, once per page or worker. It's a separate file,
 * fetched only when it's first needed.
 */
export function loadFlac(): Promise<FlacModule> {
  flacPromise ??= import("../wasm/flac.mjs").then(({ default: createFlac }) =>
    createFlac()
  );
  return flacPromise;
}
