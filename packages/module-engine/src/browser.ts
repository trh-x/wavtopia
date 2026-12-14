/**
 * The browser entry point (`@wavtopia/module-engine/browser`). It imports the
 * engine's ES module directly, which bundlers handle; the wasm is inlined, so
 * nothing else is fetched. Node code uses the package's main entry point.
 */
import createEngine from "../wasm/engine.mjs";
import { ModuleEngine } from "./engine";

export { ModuleEngine, Song, isMonoBlock } from "./engine";
export type { Checkpoint } from "./engine";
export * from "./settings";
export * from "./version";
export * from "./wav";
export * from "./worklet/protocol";

let enginePromise: Promise<ModuleEngine> | null = null;

/** Loads the engine, once per page or worker. */
export function loadEngine(): Promise<ModuleEngine> {
  enginePromise ??= createEngine().then((wasm) => new ModuleEngine(wasm));
  return enginePromise;
}
