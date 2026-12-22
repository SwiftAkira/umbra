import { describe, expect, it } from "vitest";
import { DIR, OFFSET, POSITION, RADIUS, SIZE, commitsDrag, eclipseLight, targetPosition, travel } from "./eclipse";

describe("eclipse gesture", () => {
  it("projects a full slide onto the moon's path and ignores perpendicular movement", () => {
    expect(travel(-DIR.x * OFFSET, -DIR.y * OFFSET)).toBeCloseTo(1);
    expect(travel(DIR.x * OFFSET, DIR.y * OFFSET)).toBeCloseTo(-1);
    expect(travel(DIR.y * OFFSET, -DIR.x * OFFSET)).toBeCloseTo(0);
  });

  it("keeps a completed swipe in place while the engine catches up", () => {
    expect(targetPosition("disconnecting", "connected", 0.02)).toBe(0.02);
    expect(targetPosition("disconnecting", "connecting", 0.1)).toBe(0.1);
    expect(targetPosition("connecting", "disconnected", 0.97)).toBe(0.97);
    expect(targetPosition("connecting", "connected", 1)).toBe(POSITION.connecting);
  });

  it("commits in the direction of the requested action only", () => {
    expect(commitsDrag(-62, 45, 0.75, false)).toBe(true);
    expect(commitsDrag(62, -45, 0.25, true)).toBe(true);
    expect(commitsDrag(-62, 45, 0.25, true)).toBe(false);
    expect(commitsDrag(62, -45, 0.75, false)).toBe(false);
  });

  it("ignores scrolling, small shifts and incomplete slides", () => {
    expect(commitsDrag(0, 180, 1, false)).toBe(false);
    expect(commitsDrag(0, -180, 0, true)).toBe(false);
    expect(commitsDrag(10, -5, 0.4, true)).toBe(false);
    expect(commitsDrag(-28, 16, 0.32, false)).toBe(false);
    expect(commitsDrag(28, -16, 0.68, true)).toBe(false);
  });

  it("holds the click through small jitters and releases it on a deliberate reversal", () => {
    for (const closing of [false, true]) {
      let armed = false;
      const direction = closing ? 1 : -1;
      const edge = closing ? 0.4 : 0.55;
      const changes: boolean[] = [];
      for (const offset of [-0.03, 0.02, -0.02, 0.01, -0.01, -0.09, -0.03, 0.09]) {
        const progress = edge + offset;
        const d = direction * progress * OFFSET;
        const next = commitsDrag(DIR.x * d, DIR.y * d, closing ? 1 - progress : progress, closing, armed);
        if (next !== armed) changes.push(next);
        armed = next;
      }
      expect(changes).toEqual([true, false, true]);
      expect(commitsDrag(0, -direction * 110, closing ? 0 : 1, closing, true)).toBe(false);
    }
  });
});

describe("eclipse light", () => {
  const idle = { down: 0, up: 0 };
  const busy = { down: 2_500_000, up: 200_000 };
  const rad = RADIUS / SIZE;

  it("keeps the sun lit until totality and lights up the rim", () => {
    const light = eclipseLight();
    const sun = light(1, 0, "disconnected", Infinity, idle);
    const corona = light(2, 1, "connected", Infinity, idle);
    expect(sun(0.5, 0.5)).toBeGreaterThan(0.7);
    expect(corona(0.5, 0.5)).toBe(0);
    expect(corona(0.5 + 1.01 * rad, 0.5)).toBeGreaterThan(0.9);
    expect(corona(0, 0)).toBe(0);
  });

  it("pulses once on connection, with no pulse on return or with reduced motion", () => {
    const light = eclipseLight();
    const point = 0.5 + 1.55 * rad;
    const at = (elapsed: number) => light(1, 1, "connected", elapsed, idle)(point, 0.5);
    expect(at(0.46)).toBeGreaterThan(at(2) + 0.15);
    expect(at(1)).toBe(at(Infinity));
  });

  it("smooths traffic by elapsed time, independent of frame rate", () => {
    const at = (fps: number) => {
      const light = eclipseLight();
      light(1, 1, "connected", Infinity, idle);
      for (let frame = 1; frame < fps; frame++) light(1 + frame / fps, 1, "connected", Infinity, busy);
      return light(2, 1, "connected", Infinity, busy)(0.5 + 1.48 * rad, 0.5);
    };
    expect(at(15)).toBeCloseTo(at(60), 10);
  });

  it("has a bounded signal for every view, including static and interrupted frames", () => {
    const light = eclipseLight();
    for (const [view, p] of Object.entries(POSITION)) {
      for (const elapsed of [0, 0.3, Infinity]) {
        const sample = light(2, p, view as keyof typeof POSITION, elapsed, busy);
        for (let i = 0; i <= 25; i++) {
          const value = sample(0.5 + i / 50, 0.5);
          expect(value).toBeGreaterThanOrEqual(0);
          expect(value).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});
