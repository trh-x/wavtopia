import processorUrl from "@wavtopia/module-engine/worklet?worker&url";
import {
  MODULE_PROCESSOR_NAME,
  SAMPLE_RATE,
  type Checkpoint,
  type PlayerCommand,
  type PlayerEvent,
} from "@wavtopia/module-engine/shared";
import { PlayerClock } from "./clock";

/** How long to wait for the engine to load the module before giving up. */
const LOAD_TIMEOUT_MS = 20000;

/**
 * Why this browser can't run the module player, or null if it can. Browsers
 * only offer AudioWorklet in a secure context: HTTPS, or localhost.
 */
export function modulePlayerUnavailableReason(): string | null {
  if (typeof window === "undefined") return "not in a browser";
  if (!window.isSecureContext) {
    return "the page isn't in a secure context (HTTPS or localhost), so the browser doesn't offer AudioWorklet";
  }
  if (typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined") {
    return "the browser doesn't support AudioWorklet";
  }
  return null;
}

/** Whether this browser can run the module player. */
export function canUseModulePlayer(): boolean {
  return modulePlayerUnavailableReason() === null;
}

/**
 * Plays a module with libopenmpt in an AudioWorklet (see
 * @wavtopia/module-engine's worklet). The page sends it commands; the
 * processor renders the audio and reports its position.
 */
export class ModulePlayer {
  readonly clock: PlayerClock;
  private readonly listeners = new Set<() => void>();
  private ended = false;

  private constructor(
    private readonly context: AudioContext,
    private readonly node: AudioWorkletNode,
    readonly channels: number,
    private readonly endSeconds: number
  ) {
    this.clock = new PlayerClock(Math.round(endSeconds * SAMPLE_RATE));
    node.port.onmessage = (message: MessageEvent<PlayerEvent>) =>
      this.handle(message.data);
  }

  /**
   * Loads the engine and the module. `endSeconds` is the length of the stored
   * render, which the waveforms show.
   */
  static async create(
    moduleBytes: ArrayBuffer,
    checkpoints: Checkpoint[],
    endSeconds: number
  ): Promise<ModulePlayer> {
    // Checkpoints are in frames at SAMPLE_RATE, so render at that rate; the
    // browser resamples to the device if it needs to
    const context = new AudioContext({
      sampleRate: SAMPLE_RATE,
      latencyHint: "playback",
    });
    try {
      await context.audioWorklet.addModule(processorUrl);
      const node = new AudioWorkletNode(context, MODULE_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.connect(context.destination);

      const loaded = await new Promise<PlayerEvent>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("The module player took too long to load")),
          LOAD_TIMEOUT_MS
        );
        node.port.onmessage = (message: MessageEvent<PlayerEvent>) => {
          if (message.data.type === "loaded" || message.data.type === "error") {
            clearTimeout(timeout);
            resolve(message.data);
          }
        };
        const load: PlayerCommand = {
          type: "load",
          bytes: moduleBytes,
          checkpoints,
        };
        node.port.postMessage(load, [moduleBytes]);
      });
      if (loaded.type === "error") throw new Error(loaded.message);
      if (loaded.type !== "loaded") throw new Error("Unexpected player event");

      return new ModulePlayer(context, node, loaded.channels, endSeconds);
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
  }

  get playing(): boolean {
    return this.clock.playing;
  }

  get seeking(): boolean {
    return this.clock.seeking;
  }

  /** The position being heard, in seconds. */
  get seconds(): number {
    return this.clock.secondsAt(
      this.context.currentTime,
      this.context.outputLatency || 0
    );
  }

  /** Calls `listener` when playing, seeking or the position jumps. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async play(): Promise<void> {
    // Browsers start audio contexts suspended until the user does something
    if (this.context.state !== "running") await this.context.resume();
    // Playing again after the end starts from the beginning
    if (this.ended || this.seconds >= this.endSeconds - 0.01) this.seek(0);
    this.ended = false;
    this.send({ type: "play" });
    this.expect({ playing: true });
  }

  pause(): void {
    this.send({ type: "pause" });
    this.expect({ playing: false, frame: Math.round(this.seconds * SAMPLE_RATE) });
  }

  seek(seconds: number): void {
    const target = Math.max(0, Math.min(seconds, this.endSeconds));
    const frame = Math.round(target * SAMPLE_RATE);
    this.ended = false;
    this.send({ type: "seek", frame });
    this.expect({ frame, seeking: true });
  }

  /** Silences these channels (numbered from 0), and plays the rest. */
  setMuted(channels: number[]): void {
    this.send({ type: "mute", channels });
  }

  async close(): Promise<void> {
    this.listeners.clear();
    this.node.port.onmessage = null;
    this.node.disconnect();
    await this.context.close().catch(() => {});
  }

  private send(command: PlayerCommand): void {
    this.node.port.postMessage(command);
  }

  /**
   * Updates the clock straight away with what a command will do, so the page
   * responds at once; the processor's next report confirms it.
   */
  private expect(change: { playing?: boolean; seeking?: boolean; frame?: number }) {
    this.clock.update({
      frame: change.frame ?? Math.round(this.seconds * SAMPLE_RATE),
      contextTime: this.context.currentTime,
      playing: change.playing ?? this.clock.playing,
      seeking: change.seeking ?? this.clock.seeking,
    });
    this.notify();
  }

  private handle(event: PlayerEvent): void {
    if (event.type === "position") {
      this.clock.update(event);
      this.notify();
    } else if (event.type === "ended") {
      this.ended = true;
    } else if (event.type === "error") {
      console.error("Module player error:", event.message);
    }
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
