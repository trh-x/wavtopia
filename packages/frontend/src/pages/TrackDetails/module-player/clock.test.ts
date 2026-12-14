import { describe, expect, it } from "vitest";
import { PlayerClock } from "./clock";

const SR = 44100;

describe("PlayerClock", () => {
  it("starts at the beginning, stopped", () => {
    const clock = new PlayerClock(100 * SR);
    expect(clock.frameAt(5)).toBe(0);
    expect(clock.playing).toBe(false);
  });

  it("advances with the context's clock between reports while playing", () => {
    const clock = new PlayerClock(100 * SR);
    clock.update({ frame: 10 * SR, contextTime: 2, playing: true, seeking: false });
    expect(clock.frameAt(2)).toBe(10 * SR);
    expect(clock.frameAt(2.1)).toBeCloseTo(10.1 * SR);
  });

  it("allows for the output latency: what's heard is behind what's rendered", () => {
    const clock = new PlayerClock(100 * SR);
    clock.update({ frame: 10 * SR, contextTime: 2, playing: true, seeking: false });
    expect(clock.secondsAt(2.1, 0.04)).toBeCloseTo(10.06);
  });

  it("stays put while paused or seeking", () => {
    const clock = new PlayerClock(100 * SR);
    clock.update({ frame: 10 * SR, contextTime: 2, playing: false, seeking: false });
    expect(clock.frameAt(3)).toBe(10 * SR);
    clock.update({ frame: 50 * SR, contextTime: 3, playing: true, seeking: true });
    expect(clock.frameAt(4)).toBe(50 * SR);
    expect(clock.seeking).toBe(true);
  });

  it("doesn't run on far if reports stop arriving, or past the end", () => {
    const clock = new PlayerClock(100 * SR);
    clock.update({ frame: 10 * SR, contextTime: 2, playing: true, seeking: false });
    expect(clock.secondsAt(12)).toBeCloseTo(10.25);
    clock.update({ frame: 99.9 * SR, contextTime: 2, playing: true, seeking: false });
    expect(clock.frameAt(2.2)).toBe(100 * SR);
  });
});
