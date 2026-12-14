import { SAMPLE_RATE } from "@wavtopia/module-engine/shared";

/** A position report from the player (see PlayerEvent in module-engine). */
export interface PositionReport {
  frame: number;
  contextTime: number;
  playing: boolean;
  seeking: boolean;
}

/**
 * The playback position between the player's reports. The processor reports
 * where it is every 50 ms or so; in between, the position advances with the
 * audio context's clock while playing. The frame being heard is behind the
 * frame being rendered by the output latency.
 */
export class PlayerClock {
  private report: PositionReport = {
    frame: 0,
    contextTime: 0,
    playing: false,
    seeking: false,
  };

  constructor(private readonly endFrame: number) {}

  update(report: PositionReport): void {
    this.report = report;
  }

  get playing(): boolean {
    return this.report.playing;
  }

  get seeking(): boolean {
    return this.report.seeking;
  }

  /** The frame being heard at `contextTime`. */
  frameAt(contextTime: number, outputLatency = 0): number {
    const { frame, contextTime: reportedAt, playing, seeking } = this.report;
    let at = frame;
    if (playing && !seeking) {
      // If reports stop arriving, don't run on for more than a moment
      const elapsed = Math.min(Math.max(0, contextTime - reportedAt), 0.25);
      at = frame + (elapsed - outputLatency) * SAMPLE_RATE;
    }
    return Math.min(Math.max(0, at), this.endFrame);
  }

  secondsAt(contextTime: number, outputLatency = 0): number {
    return this.frameAt(contextTime, outputLatency) / SAMPLE_RATE;
  }
}
