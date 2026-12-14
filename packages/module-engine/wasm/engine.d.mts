import type { EngineModule } from "../src/emscripten";

/** Instantiates the engine. The wasm is inlined, so this needs no fetch. */
export default function createEngine(): Promise<EngineModule>;
