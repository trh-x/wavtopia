// Stand-ins for what AudioWorkletGlobalScope lacks in some browsers and the
// Emscripten runtime uses. Imported first by processor.ts.
const scope = globalThis as unknown as {
  performance?: { now(): number };
  crypto?: { getRandomValues<T extends ArrayBufferView>(array: T): T };
};

if (typeof scope.performance === "undefined") {
  scope.performance = { now: () => Date.now() };
}

if (typeof scope.crypto === "undefined") {
  // libopenmpt seeds a random source with this when it starts. The engine
  // replaces that seed before loading a module (see native/internals.cpp), so
  // rendering doesn't depend on it, and Math.random is good enough.
  scope.crypto = {
    getRandomValues<T extends ArrayBufferView>(array: T): T {
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (Math.random() * 256) | 0;
      return array;
    },
  };
}

export {};
