/**
 * The AudioWorkletProcessor that plays modules
 * (`@wavtopia/module-engine/worklet`). Load it with
 * `audioContext.audioWorklet.addModule(url)`, then create an
 * `AudioWorkletNode` named MODULE_PROCESSOR_NAME with two output channels,
 * and talk to it with the messages in ./protocol.
 *
 * The context must run at SAMPLE_RATE, since seek checkpoints are in frames
 * at that rate.
 */

// AudioWorkletGlobalScope has no performance or crypto object in every
// browser, and the Emscripten runtime uses both. These stand-ins must exist
// before the engine is created, so they're set up before anything else runs.
// Rendering doesn't depend on the random numbers: renders are deterministic.
import "./polyfills";
import { loadEngine } from "../browser";
import { PlayerCore } from "./player-core";
import {
  MODULE_PROCESSOR_NAME,
  type PlayerCommand,
  type PlayerEvent,
} from "./protocol";

// The AudioWorkletGlobalScope API, which TypeScript's DOM types don't cover
declare const currentTime: number;
declare function registerProcessor(
  name: string,
  processor: new (options?: unknown) => object
): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const now: () => number =
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? () => performance.now()
    : () => Date.now();

class ModulePlayerProcessor extends AudioWorkletProcessor {
  private core: PlayerCore | null = null;
  // Commands that arrive before the engine has loaded
  private queued: PlayerCommand[] = [];

  constructor() {
    super();
    const send = (event: PlayerEvent) => this.port.postMessage(event);
    this.port.onmessage = (message: MessageEvent<PlayerCommand>) => {
      if (this.core) this.core.command(message.data, currentTime);
      else this.queued.push(message.data);
    };
    loadEngine().then(
      (engine) => {
        this.core = new PlayerCore(engine, send, now);
        for (const command of this.queued) this.core.command(command, currentTime);
        this.queued = [];
      },
      (error) => send({ type: "error", message: String(error) })
    );
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0];
    if (this.core && left && right) {
      this.core.process(left, right, currentTime);
    }
    return true;
  }
}

registerProcessor(MODULE_PROCESSOR_NAME, ModulePlayerProcessor);
