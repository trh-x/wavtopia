import type { FlacModule } from "../src/flac";

/** Instantiates the FLAC encoder. The wasm is inlined, so this needs no fetch. */
export default function createFlac(): Promise<FlacModule>;
