// The look gesture (scene/look.ts): what the held right button, W A S D and the wheel do
// to a camera pose, with no scene and an explicit clock.

import { describe, expect, it } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import {
  basis, orbitPivot, poseOf, project, seatPose, unproject, type CameraPose, type Vec3,
} from '../src/camera/pose';
import { TABLE_GROWTH, WORLD } from '../src/layout/world';
import { clampEye, EYE_BOUNDS, ROOM } from '../src/render/world3d/room-bounds';
import {
  LOOK_PAN_PER_S, LOOK_PITCH_MAX, LOOK_PITCH_MIN, LOOK_RAD_PER_PX, LOOK_SLOP_PX, LOOK_WHEEL_STEP, LookGesture,
} from '../src/scene/look';
import { ORBIT_REACH, PAN_OVERSHOOT, PAN_RISE_MS, PAN_SETTLE_MS } from '../src/tuning';

const RIGHT = 2;
const POSE: CameraPose = {
  eye: { x: 1258, y: 900, z: 1500 }, yaw: 0.4, pitch: -0.6, fovY: 0.8, viewOffset: { x: 0.05, y: -0.1 },
};
/** Straight at the far wall, the picture not slid. */
const LEVEL: CameraPose = { ...POSE, yaw: 0, pitch: 0, viewOffset: { x: 0, y: 0 } };
const AT = { x: 500, y: 400 };
const VP = { w: 1600, h: 900 };
const CENTER = { x: VP.w / 2, y: VP.h / 2 };

function held(): LookGesture {
  const look = new LookGesture();
  look.press(AT);
  return look;
}
const step = (look: LookGesture, pose = POSE, dt = 16, reducedMotion = false) =>
  look.step(dt, pose, { bounds: EYE_BOUNDS, viewport: VP, reducedMotion });
/** How far the keys take the eye in this long from a standstill (table units). */
const panned = (ms: number): number => LOOK_PAN_PER_S * (ms - PAN_RISE_MS / 2) / 1000;
const near = (a: Vec3, b: Vec3): void => {
  for (const k of ['x', 'y', 'z'] as const) expect(a[k], k).toBeCloseTo(b[k], 9);
};
/** The felt's plane at the middle of the window. */
const feltAt = (pose: CameraPose): Vec3 => {
  const at = unproject(pose, VP, CENTER)!;
  return { x: at.x, y: 0, z: at.y };
};
const distance = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
/** `by` units from the eye toward what the middle of the window shows of the felt's plane. */
const along = (pose: CameraPose, by: number): Vec3 => {
  const { eye } = pose, to = feltAt(pose), part = by / distance(eye, to);
  return { x: eye.x + part * (to.x - eye.x), y: eye.y + part * (to.y - eye.y), z: eye.z + part * (to.z - eye.z) };
};
/** The middle of the window shows `p`. */
const inTheMiddle = (pose: CameraPose, p: Vec3): void => {
  const { x, y } = project(pose, VP, p)!;
  expect(Math.hypot(x - CENTER.x, y - CENTER.y)).toBeLessThan(1e-6);
};
const inBounds = (pose: CameraPose): void => { expect(clampEye(pose.eye, EYE_BOUNDS)).toEqual(pose.eye); };

describe('looking around', () => {
  it('starts past the slop, not before', () => {
    const look = held();
    look.move({ x: AT.x + 6, y: AT.y }, RIGHT);   // the slop itself is still a click
    expect([look.held, look.moved, step(look)]).toEqual([true, false, undefined]);
    look.move({ x: AT.x + 7, y: AT.y }, RIGHT);
    expect(look.moved).toBe(true);
    expect(step(look)).toBeDefined();
    look.move(AT, RIGHT);
    expect(look.moved).toBe(true);   // back where it began is still a look
  });

  it.each([LOOK_SLOP_PX + 1, 40, -250])('turns by the pointer’s travel: %i px', px => {
    const look = held();
    look.move({ x: AT.x + px, y: AT.y }, RIGHT);
    expect(step(look)).toEqual({ ...POSE, yaw: POSE.yaw - px * LOOK_RAD_PER_PX, eye: expect.anything() });
    expect(step(look)).toBeUndefined();   // once, not on every frame after
  });

  it('looks down when the pointer goes down, as far as either end', () => {
    const look = held();
    look.move({ x: AT.x, y: AT.y + 50 }, RIGHT);
    expect(step(look)!.pitch).toBeCloseTo(POSE.pitch - 0.2, 12);
    look.move({ x: AT.x, y: AT.y + 5000 }, RIGHT);
    expect(step(look)!.pitch).toBe(LOOK_PITCH_MIN);
  });

  it('looks up no further than its limit, where the felt is not in the way', () => {
    const look = held();
    look.move({ x: AT.x, y: AT.y - 5000 }, RIGHT);
    // Under the ceiling and looking up already, so there is room to go down around that point.
    const high = { ...POSE, eye: { ...POSE.eye, y: EYE_BOUNDS.maxY }, yaw: 0, pitch: 0.35, viewOffset: { x: 0, y: 0 } };
    expect(step(look, high)!.pitch).toBe(LOOK_PITCH_MAX);
  });

  it('ends when the right button is found up, and forgets the travel', () => {
    const look = held();
    look.move({ x: AT.x + 50, y: AT.y }, RIGHT | 1);
    look.move({ x: AT.x + 60, y: AT.y }, 1);
    expect([look.held, look.active, step(look)]).toEqual([false, false, undefined]);
    look.press(AT);
    expect([look.moved, step(look)]).toEqual([false, undefined]);
  });

  it('is remembered as a look after it ends, until the next press', () => {
    const look = held();
    look.move({ x: AT.x + 50, y: AT.y }, RIGHT);
    look.end();
    look.end();
    expect([look.moved, look.active]).toEqual([true, false]);
    look.clear();
    expect(look.moved).toBe(false);
  });

  it('does nothing more once spent, until the next press', () => {
    const look = held();
    look.move({ x: AT.x + 20, y: AT.y }, RIGHT);
    look.spend();
    look.move({ x: AT.x + 50, y: AT.y }, RIGHT);
    expect([look.held, look.active, look.moved, step(look)]).toEqual([false, false, true, undefined]);
    look.end();
    look.press(AT);
    look.wheel(-100);
    expect([look.held, look.active]).toEqual([true, true]);
    near(step(look)!.eye, along(POSE, LOOK_WHEEL_STEP));
  });

  it('is spent only if it is held', () => {
    const look = new LookGesture();
    look.spend();
    expect(look.moved).toBe(false);
    look.press(AT);
    look.move({ x: AT.x + 50, y: AT.y }, RIGHT);
    expect(step(look)).toBeDefined();
  });
});

describe('the point it turns about', () => {
  /** Move the mouse by each of these, a step for each. */
  const drag = (start: CameraPose, ...by: [number, number][]): CameraPose[] => {
    const look = held();
    let at = AT, pose = start;
    return by.map(([dx, dy]) => {
      at = { x: at.x + dx, y: at.y + dy };
      look.move(at, RIGHT);
      return pose = step(look, pose) ?? pose;
    });
  };
  /** Both cameras have `p` at one distance and in one direction of their own. */
  const keeps = (from: CameraPose, to: CameraPose, p: Vec3): void => {
    const seen = (pose: CameraPose): Vec3 => {
      const { right, up, forward } = basis(pose);
      const [x, y, z] = [right, up, forward].map(a =>
        a.x * (p.x - pose.eye.x) + a.y * (p.y - pose.eye.y) + a.z * (p.z - pose.eye.z));
      return { x: x!, y: y!, z: z! };
    };
    expect(distance(seen(from), seen(to))).toBeLessThan(1e-6);
  };

  it.each([
    ['the whole table', poseOf(camera(TABLE_VIEW, VP), VP)],
    ['a seat', poseOf(camera(seatView(0), VP), VP)],
    ['a seat beside the open log', poseOf(camera(seatView(3), VP, 400), VP)],
    ['a slid picture', POSE],
  ])('is on the felt at the middle of the window, and stays there: %s', (_, from) => {
    const middle = feltAt(from);
    for (const to of drag(from, [40, 0], [-90, 30], [25, -40])) {
      inTheMiddle(to, middle);
      keeps(from, to, middle);
    }
  });

  it.each([
    ['near', { ...POSE, viewOffset: { x: 0, y: 0 } }, true],
    ['near, in a slid picture', POSE, true],
    ['beyond the table, but in reach', { ...POSE, pitch: -0.28 }, true],
    ['too far', { ...POSE, pitch: -0.1, viewOffset: { x: 0, y: 0 } }, false],
    ['too far, in a slid picture', { ...POSE, pitch: -0.02 }, false],
    ['level', { ...POSE, pitch: 0, viewOffset: { x: 0, y: 0 } }, false],
    ['above the horizon', { ...POSE, pitch: 0.3 }, false],
  ] as const)('is on the line through the middle of the window, on the felt’s plane or in reach of it: %s', (_, pose, onPlane) => {
    const pivot = orbitPivot(pose, VP);
    inTheMiddle(pose, pivot);
    if (onPlane) near(pivot, feltAt(pose));
    else expect(distance(pose.eye, pivot)).toBeCloseTo(ORBIT_REACH, 6);
    for (const to of drag(pose, [20, 0], [-50, 6])) keeps(pose, to, pivot);
  });

  it.each([
    ['the wheel', (look: LookGesture, pose: CameraPose) => { look.wheel(-300); return step(look, pose)!; }],
    ['a key', (look: LookGesture, pose: CameraPose) => {
      look.key('KeyD', true);
      const going = step(look, pose, 200)!;
      look.key('KeyD', false);
      return step(look, going, PAN_SETTLE_MS)!;
    }],
  ])('is what the middle of the window shows after %s moved the eye', (_, act) => {
    const look = held();
    look.move({ x: AT.x + 40, y: AT.y }, RIGHT);
    const moved = act(look, step(look)!);
    const shown = feltAt(moved);
    let pose = moved;
    for (const [x, y] of [[90, 0], [140, 20], [60, -10]] as const) {
      look.move({ x: AT.x + x, y: AT.y + y }, RIGHT);
      pose = step(look, pose)!;
      inTheMiddle(pose, shown);
      keeps(moved, pose, shown);
    }
  });

  it.each([
    ['the wheel', (look: LookGesture) => { look.wheel(-200); }],
    ['a key', (look: LookGesture) => { look.key('KeyA', true); }],
  ])('is that of the eye as moved when %s and the mouse come in one step', (_, act) => {
    const [both, alone] = [held(), held()];
    for (const look of [both, alone]) {
      look.move({ x: AT.x + 40, y: AT.y }, RIGHT);
      step(look);
      act(look);
    }
    const moved = step(alone)!;
    both.move({ x: AT.x + 100, y: AT.y + 20 }, RIGHT);
    const to = step(both)!;
    expect(to.yaw).toBeCloseTo(POSE.yaw - 60 * LOOK_RAD_PER_PX, 12);
    keeps(moved, to, feltAt(moved));
    inTheMiddle(to, feltAt(moved));
  });

  it('is a new one for a camera that was put elsewhere meanwhile', () => {
    const look = held();
    look.move({ x: AT.x + 40, y: AT.y }, RIGHT);
    step(look);
    const other = { ...POSE, eye: { x: 600, y: 1200, z: 1900 }, yaw: 0 };
    look.move({ x: AT.x + 80, y: AT.y }, RIGHT);
    keeps(other, step(look, other)!, feltAt(other));
  });

  it('has the eye go right around it as the view turns left, and up as it looks down', () => {
    const from = { ...POSE, yaw: 0 };
    const [left] = drag(from, [-50, 0]);
    expect(left!.yaw).toBeGreaterThan(from.yaw);
    expect(left!.eye.x).toBeGreaterThan(from.eye.x);
    const [down] = drag(from, [0, 50]);
    expect(down!.pitch).toBeLessThan(from.pitch);
    expect(down!.eye.y).toBeGreaterThan(from.eye.y);
  });

  it('has the eye stop at the end of the pitch, and still go around', () => {
    const [end, more, on] = drag(POSE, [0, 5000], [0, 50], [40, 0]);
    expect(end!.pitch).toBe(LOOK_PITCH_MIN);
    expect(more).toBe(end);
    keeps(end!, on!, feltAt(POSE));
  });

  it('keeps the eye above the felt, still looking at it', () => {
    const [low, more, on, back] = drag(POSE, [0, -5000], [0, -50], [40, 0], [0, 50]);
    for (const pose of [low!, more!, on!]) {
      expect(pose.eye.y).toBeCloseTo(EYE_BOUNDS.minY, 5);
      inTheMiddle(pose, feltAt(POSE));
    }
    expect(more!.yaw).toBe(low!.yaw);   // pushing at the felt turns nothing
    expect(on!.yaw).toBeCloseTo(low!.yaw - 40 * LOOK_RAD_PER_PX, 12);
    expect(back!.eye.y).toBeGreaterThan(EYE_BOUNDS.minY + 50);
  });

  it('has a tilt from a seat’s view end under the ceiling, as far from the point as ever', () => {
    const from = poseOf(camera(seatView(0), VP), VP);
    const pivot = feltAt(from);
    // Seen from lower and from farther off, or it would pass under the ceiling all the way.
    const [low] = drag(from, [0, -200]);
    const look = held();
    look.wheel(500);
    const far = step(look, low)!;
    const tilted = drag(far, ...Array.from({ length: 60 }, (): [number, number] => [0, 5]));
    for (const pose of tilted) {
      inBounds(pose);
      inTheMiddle(pose, pivot);
      expect(distance(pose.eye, pivot)).toBeCloseTo(distance(far.eye, pivot), 6);
    }
    const end = tilted.at(-1)!;
    expect(end.eye.y).toBeCloseTo(EYE_BOUNDS.maxY, 6);
    expect(end.pitch).toBeGreaterThan(LOOK_PITCH_MIN + 0.1);
    expect(tilted.at(-2)!.pitch).toBeCloseTo(end.pitch, 9);
  });

  it('has the turn end at a wall, and go back from it', () => {
    const from = { ...POSE, eye: { x: EYE_BOUNDS.maxX - 158, y: 1500, z: 1000 }, yaw: Math.PI / 2 - 0.5, pitch: -0.4 };
    const pivot = feltAt(from);
    // The big one would come back inside further around.
    const [some, end, more, back] = drag(from, [-20, 0], [-250, 0], [-50, 0], [60, 0]);
    expect(some!.yaw).toBeCloseTo(from.yaw + 20 * LOOK_RAD_PER_PX, 12);
    for (const pose of [some!, end!, more!, back!]) {
      inBounds(pose);
      keeps(from, pose, pivot);
    }
    expect(end!.eye.x).toBeCloseTo(EYE_BOUNDS.maxX, 6);
    expect(end!.yaw).toBeLessThan(from.yaw + 270 * LOOK_RAD_PER_PX);
    expect(more!.yaw).toBeCloseTo(end!.yaw, 9);
    expect(back!.yaw).toBeCloseTo(end!.yaw - 60 * LOOK_RAD_PER_PX, 9);
  });

  it('still tilts the view where a wall ends its turn', () => {
    const from = { ...POSE, eye: { x: EYE_BOUNDS.maxX, y: 1200, z: 1000 }, yaw: 1.2, pitch: -0.4 };
    const [to] = drag(from, [-30, 20]);
    expect(to!.pitch).toBeCloseTo(from.pitch - 20 * LOOK_RAD_PER_PX, 12);
    inBounds(to!);
    keeps(from, to!, feltAt(from));
  });

  it('turns freely along the floor of its room', () => {
    const low = { ...POSE, eye: { ...POSE.eye, y: EYE_BOUNDS.minY }, pitch: -0.1 };
    const [left, right] = drag(low, [-37, 0], [91, 0]);
    expect(left!.yaw).toBeCloseTo(low.yaw + 37 * LOOK_RAD_PER_PX, 12);
    expect(right!.yaw).toBeCloseTo(left!.yaw - 91 * LOOK_RAD_PER_PX, 12);
  });
});

describe('any mix of them', () => {
  /** A generator with a fixed seed (mulberry32): the same numbers on every run. */
  const seeded = (seed: number) => (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('keeps the eye in the room, and a turn alone its distance and what the middle shows', () => {
    const next = seeded(20261230);
    const between = (a: number, b: number): number => a + (b - a) * next();
    const { minX, maxX, minY, maxY, minZ, maxZ } = EYE_BOUNDS;
    const CODES = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
    let turnsAlone = 0, stopped = 0;
    for (let run = 0; run < 200; run++) {
      let pose: CameraPose = {
        eye: { x: between(minX, maxX), y: between(minY, maxY), z: between(minZ, maxZ) },
        yaw: between(-Math.PI, Math.PI), pitch: between(LOOK_PITCH_MIN, LOOK_PITCH_MAX), fovY: between(0.4, 1.1),
        viewOffset: run % 3 === 0 ? { x: 0, y: 0 } : { x: between(-0.3, 0.3), y: between(-0.3, 0.3) },
      };
      const look = held();
      const keys = new Set<string>();
      let at = AT;
      for (let i = 0; i < 25; i++) {
        const turns = next() < 0.7, wheels = next() < 0.3;
        if (turns) look.move(at = { x: at.x + between(-120, 120), y: at.y + between(-80, 80) }, RIGHT);
        if (wheels) look.wheel(between(-400, 400));
        if (next() < 0.3) {
          const code = CODES[Math.floor(next() * 4)]!, down = next() < 0.4;
          look.key(code, down);
          if (down) keys.add(code); else keys.delete(code);
        }
        const moves = wheels || look.settling || keys.size > 0;
        const to = step(look, pose, between(1, 60)) ?? pose;
        const { eye, yaw, pitch } = to;
        expect([eye.x, eye.y, eye.z, yaw, pitch].every(Number.isFinite)).toBe(true);
        inBounds(to);
        if (turns && !moves) {
          turnsAlone++;
          const pivot = orbitPivot(pose, VP);
          expect(Math.abs(distance(eye, pivot) - distance(pose.eye, pivot))).toBeLessThan(1e-6);
          inTheMiddle(to, pivot);
          if (Math.abs(yaw - pose.yaw) < 1e-9 && Math.abs(pitch - pose.pitch) < 1e-9) stopped++;
        }
        pose = to;
      }
    }
    expect(turnsAlone).toBeGreaterThan(500);
    expect(stopped).toBeGreaterThan(0);
    expect(stopped).toBeLessThan(turnsAlone / 2);   // it is not stuck
  });
});

describe('its numbers', () => {
  it('are 2000 units a second and 120 a notch for a table of the first size, and 45 degrees up', () => {
    const look = held();
    look.key('KeyD', true);
    step(look, { ...POSE, yaw: 0 }, PAN_RISE_MS);
    expect(step(look, { ...POSE, yaw: 0 }, 1000)!.eye.x).toBeCloseTo(POSE.eye.x + 2000 * TABLE_GROWTH, 9);
    look.key('KeyD', false);
    step(look, POSE, PAN_SETTLE_MS);
    look.wheel(-100);
    expect(step(look, LEVEL)!.eye.z).toBeCloseTo(POSE.eye.z - 120 * TABLE_GROWTH, 9);
    expect(LOOK_PITCH_MAX).toBeCloseTo(Math.PI / 4, 12);
  });
});

describe('moving', () => {
  it.each([
    ['KeyD', (yaw: number) => ({ x: Math.cos(yaw), z: -Math.sin(yaw) })],
    ['KeyA', (yaw: number) => ({ x: -Math.cos(yaw), z: Math.sin(yaw) })],
    ['KeyW', (yaw: number) => ({ x: -Math.sin(yaw), z: -Math.cos(yaw) })],
    ['KeyS', (yaw: number) => ({ x: Math.sin(yaw), z: Math.cos(yaw) })],
  ])('%s slides along the ground for as long as it is down', (code, way) => {
    const look = held();
    expect(look.key(code, true)).toBe(true);
    expect(look.moved).toBe(true);
    let pose = POSE;
    const k = 10;
    for (let i = 0; i < k; i++) pose = step(look, pose)!;
    const far = panned(k * 16), { x, z } = way(POSE.yaw);
    near(pose.eye, { x: POSE.eye.x + far * x, y: POSE.eye.y, z: POSE.eye.z + far * z });
    expect(look.key(code, false)).toBe(true);
    const rest = step(look, pose, PAN_SETTLE_MS)!;
    expect((rest.eye.x - pose.eye.x) * x + (rest.eye.z - pose.eye.z) * z).toBeGreaterThan(0);   // on the same way
    expect(step(look, rest)).toBeUndefined();
  });

  it('is no faster along a diagonal, and stands still between opposite keys', () => {
    const look = held();
    look.key('KeyW', true);
    look.key('KeyD', true);
    const { x, z } = step(look, POSE, 160)!.eye;
    expect(Math.hypot(x - POSE.eye.x, z - POSE.eye.z)).toBeCloseTo(panned(160), 9);
    look.key('KeyS', true);
    look.key('KeyA', true);
    step(look, POSE, PAN_SETTLE_MS);
    expect(step(look)).toBeUndefined();
  });

  it.each([
    ['', POSE], ['of a seat', poseOf(camera(seatView(0), VP), VP)],
    ['of a far seat', seatPose(camera(seatView(1), VP, 300), VP, Math.PI)],
  ])('goes with the wheel toward what the middle of the window shows, and back from it, in a slid picture %s', (_, from) => {
    const look = held(), shown = feltAt(from);
    let pose = from;
    for (const [delta, by] of [[-100, 1], [-250, 3.5], [300, 0.5]] as const) {
      look.wheel(delta);
      pose = step(look, pose)!;
      inTheMiddle(pose, shown);
      expect(distance(pose.eye, shown)).toBeCloseTo(distance(from.eye, shown) - by * LOOK_WHEEL_STEP, 6);
    }
  });

  it('has the wheel stop above the felt and under the ceiling, not slide along them', () => {
    const look = held(), shown = feltAt(POSE);
    let pose = POSE;
    for (const [delta, y] of [[-100, EYE_BOUNDS.minY], [100, EYE_BOUNDS.maxY]] as const) {
      for (let i = 0; i < 60; i++) { look.wheel(delta); pose = step(look, pose) ?? pose; }
      expect(pose.eye.y).toBeCloseTo(y, 6);
      inTheMiddle(pose, shown);
    }
  });

  it('goes one step along that line for each notch of the wheel', () => {
    const look = held();
    look.wheel(-100);
    expect(look.moved).toBe(true);
    const there = step(look)!;
    near(there.eye, along(POSE, LOOK_WHEEL_STEP));
    expect(there.fovY).toBe(POSE.fovY);
    look.wheel(100);
    look.wheel(100);
    near(step(look)!.eye, along(POSE, -2 * LOOK_WHEEL_STEP));
  });

  it.each([[100, 0, -120], [10, 0, -12], [-250, 0, 300], [-3, 1, 118.8], [1, 2, -360]])(
    'goes as far as the wheel did: %i in mode %i', (delta, mode, want) => {
      const look = held();
      look.wheel(delta, mode);
      expect(step(look, LEVEL)!.eye.z).toBeCloseTo(POSE.eye.z - want * TABLE_GROWTH, 9);
    });

  it('takes no other keys', () => {
    const look = held();
    expect(['KeyQ', 'KeyE', 'Space', 'Escape'].map(c => look.key(c, true))).toEqual([false, false, false, false]);
    expect(look.moved).toBe(false);
  });
});

describe('getting going and coming to rest', () => {
  const START: CameraPose = { ...POSE, yaw: 0 };
  /** Where the eye is along D's way, after each step of `dt` until `ms` have passed. */
  const run = (look: LookGesture, ms: number, { from = 0, dt = 5, reduced = false } = {}): number[] => {
    const xs: number[] = [];
    let pose: CameraPose = { ...START, eye: { ...START.eye, x: START.eye.x + from } };
    for (let t = 0; t < ms; t += dt) {
      pose = step(look, pose, dt, reduced) ?? pose;
      xs.push(pose.eye.x - START.eye.x);
    }
    return xs;
  };
  const going = (ms = 200): LookGesture => {
    const look = held();
    look.key('KeyD', true);
    run(look, ms);
    return look;
  };

  it('gains speed evenly, and has all of it after the rise', () => {
    const look = held();
    look.key('KeyD', true);
    const xs = [0, ...run(look, PAN_RISE_MS + 30)];
    const speeds = xs.slice(1).map((x, i) => (x - xs[i]!) / 5 * 1000);
    const risen = PAN_RISE_MS / 5;
    for (let i = 1; i < risen; i++) expect(speeds[i]).toBeGreaterThan(speeds[i - 1]!);
    expect(speeds[risen - 1]).toBeLessThan(LOOK_PAN_PER_S);
    for (const speed of speeds.slice(risen)) expect(speed).toBeCloseTo(LOOK_PAN_PER_S, 6);
  });

  it.each([['full speed', 200], ['half of it', PAN_RISE_MS / 2]])('goes a little past its stop and back, once, from %s', (_, ms) => {
    const look = going(ms);
    look.key('KeyD', false);
    const xs = run(look, PAN_SETTLE_MS + 40);
    const stop = xs.at(-1)!;
    const settled = xs.slice(PAN_SETTLE_MS / 5 - 1);
    expect(settled.every(x => x === stop)).toBe(true);
    const past = Math.max(...xs) - stop;
    expect(past).toBeGreaterThan(0.5 * PAN_OVERSHOOT * stop);   // it can be seen
    expect(past).toBeLessThanOrEqual(PAN_OVERSHOOT * stop + 1e-9);
    const top = xs.indexOf(Math.max(...xs));
    xs.slice(1).forEach((x, i) => { if (i < top) expect(x).toBeGreaterThan(xs[i]!); else expect(x).toBeLessThanOrEqual(xs[i]!); });
    expect(look.settling).toBe(false);
  });

  it('leaves off at the speed it had', () => {
    const look = going();
    look.key('KeyD', false);
    expect(run(look, 1, { dt: 1 })[0]! * 1000 / LOOK_PAN_PER_S).toBeCloseTo(1, 1);
  });

  it('ends in one place whatever the frame rate', () => {
    const ends = [1, 5, 13, 65, 400].map(dt => {
      const look = held();
      look.key('KeyD', true);
      const from = run(look, 260, { dt: Math.min(dt, 65) }).at(-1)!;
      look.key('KeyD', false);
      return run(look, 400, { from, dt }).at(-1)!;
    });
    for (const end of ends) expect(end).toBeCloseTo(ends[0]!, 6);
  });

  it('goes on smoothly when a key comes down before it is at rest', () => {
    const look = going();
    look.key('KeyD', false);
    run(look, 30);
    look.key('KeyD', true);
    const [x] = run(look, 5);
    expect(x).toBeGreaterThan(0.2 * LOOK_PAN_PER_S * 0.005);
    expect(x).toBeLessThan(LOOK_PAN_PER_S * 0.005);
    run(look, PAN_RISE_MS);
    expect(run(look, 5)[0]).toBeCloseTo(LOOK_PAN_PER_S * 0.005, 6);
  });

  it('has neither under reduced motion', () => {
    const look = held();
    look.key('KeyD', true);
    expect(run(look, 5, { reduced: true })[0]).toBeCloseTo(LOOK_PAN_PER_S * 0.005, 9);
    look.key('KeyD', false);
    expect(look.settling).toBe(false);
    expect(step(look, START, 16, true)).toBeUndefined();
  });

  it('stops dead under reduced motion that was turned on while a key was down', () => {
    const look = held();
    look.key('KeyD', true);
    run(look, PAN_RISE_MS);
    run(look, 5, { reduced: true });
    look.key('KeyD', false);
    expect(look.settling).toBe(false);
    expect(step(look, START, 16, true)).toBeUndefined();
  });

  it('comes to rest though the button is let go of meanwhile', () => {
    const [kept, let_go] = [going(), going()];
    for (const look of [kept, let_go]) {
      look.key('KeyD', false);
      run(look, 50);
    }
    let_go.end();
    expect([let_go.active, let_go.settling]).toEqual([false, true]);
    const rest = run(let_go, PAN_SETTLE_MS);
    expect(rest.at(-1)).toBeGreaterThan(0);
    expect(rest).toEqual(run(kept, PAN_SETTLE_MS));
    expect(let_go.settling).toBe(false);
  });

  it.each([
    ['the camera is sent elsewhere', (look: LookGesture) => look.spend()],
    ['it is sent elsewhere after the button is up', (look: LookGesture) => {
      look.key('KeyD', false);
      run(look, 50);
      look.end();
      look.spend();
    }],
  ])('stops at once when %s', (_, stop) => {
    const look = going();
    stop(look);
    expect([look.settling, step(look)]).toEqual([false, undefined]);
  });
});

describe('the keys without the button', () => {
  const START: CameraPose = { ...POSE, yaw: 0 };
  const going = (look: LookGesture): LookGesture => {
    look.key('KeyD', true);
    step(look, START, PAN_RISE_MS);
    return look;
  };
  const speed = (look: LookGesture): number => ((step(look, START, 5)?.eye.x ?? START.eye.x) - START.eye.x) / 0.005;

  it('move the eye just as well', () => {
    const [bare, pressed] = [new LookGesture(), held()].map(going);
    expect(step(bare!, START)).toEqual(step(pressed!, START));
    expect([bare!.flying, bare!.active, bare!.held, bare!.moved]).toEqual([true, false, false, false]);
    bare!.key('KeyD', false);
    expect([bare!.flying, bare!.settling]).toEqual([false, true]);
  });

  it('go on when the button is let go of, or pressed, with one down', () => {
    const look = going(held());
    look.end();
    expect(speed(look)).toBeCloseTo(LOOK_PAN_PER_S, 6);
    look.press(AT);
    expect(speed(look)).toBeCloseTo(LOOK_PAN_PER_S, 6);
    look.clear();
    expect(speed(look)).toBeCloseTo(LOOK_PAN_PER_S, 6);
  });

  it('make a press while one is down no right-click', () => {
    const look = going(new LookGesture());
    look.press(AT);
    expect(look.moved).toBe(true);
  });

  it('have to be pressed again once the camera was sent elsewhere, held button or not', () => {
    for (const look of [going(held()), going(new LookGesture())]) {
      look.spend();
      expect(look.key('KeyD', true)).toBe(true);   // it repeats
      expect([look.flying, look.settling, step(look, START)]).toEqual([false, false, undefined]);
      look.key('KeyA', true);                      // another one is a new wish
      expect(step(look, START)!.eye.x).toBeLessThan(START.eye.x);
      look.key('KeyA', false);
      look.key('KeyD', false);
      step(look, START, PAN_SETTLE_MS);
      look.key('KeyD', true);
      expect(step(look, START)!.eye.x).toBeGreaterThan(START.eye.x);
    }
  });

  it('come to rest when their releases will not be heard, and can be pressed again', () => {
    const look = going(new LookGesture());
    look.releaseKeys();
    expect([look.flying, look.settling]).toEqual([false, true]);
    look.key('KeyD', true);
    expect(look.flying).toBe(true);
    look.spend();
    look.releaseKeys();
    look.key('KeyD', true);
    expect(look.flying).toBe(true);
  });
});

describe('the wheel without the button', () => {
  it('moves the eye just as well', () => {
    const [bare, pressed] = [new LookGesture(), held()];
    for (const look of [bare, pressed]) look.wheel(-100);
    expect([bare.flying, bare.active, bare.moved]).toEqual([true, false, false]);
    const to = step(bare)!;
    near(to.eye, along(POSE, LOOK_WHEEL_STEP));
    expect(step(pressed)).toEqual(to);
    expect([bare.flying, step(bare)]).toEqual([false, undefined]);
  });

  it('moves it no more once the camera was sent elsewhere, until it is turned again', () => {
    for (const look of [held(), new LookGesture()]) {
      look.wheel(-100);
      look.spend();
      expect([look.flying, step(look)]).toEqual([false, undefined]);
      look.wheel(-100);
      near(step(look)!.eye, along(POSE, LOOK_WHEEL_STEP));
    }
  });
});

describe('the room', () => {
  const facing = (yaw: number, pitch: number): CameraPose => ({ ...POSE, yaw, pitch });
  it.each([
    ['the far wall', facing(0, 0), 'KeyW', { z: EYE_BOUNDS.minZ }],
    ['the near wall', facing(0, 0), 'KeyS', { z: EYE_BOUNDS.maxZ }],
    ['the left wall', facing(0, 0), 'KeyA', { x: EYE_BOUNDS.minX }],
    ['the right wall', facing(0, 0), 'KeyD', { x: EYE_BOUNDS.maxX }],
    ['the floor', facing(0, LOOK_PITCH_MIN), 'wheel', { y: EYE_BOUNDS.minY }],
    ['the ceiling', facing(0, LOOK_PITCH_MAX), 'wheel', { y: EYE_BOUNDS.maxY }],
  ])('stops the eye at %s', (_, start, how, end) => {
    const look = held();
    if (how !== 'wheel') look.key(how, true);
    let pose = start;
    for (let i = 0; i < 1000; i++) {
      if (how === 'wheel') look.wheel(-100);
      pose = step(look, pose) ?? pose;
    }
    expect(pose.eye).toMatchObject(end);
  });

  it('keeps the eye inside its walls', () => {
    const far = 1e6;
    expect(clampEye({ x: -far, y: -far, z: -far }, EYE_BOUNDS)).toEqual({ x: -2742, y: 80, z: -3182 });
    expect(clampEye({ x: far, y: far, z: far }, EYE_BOUNDS)).toEqual({
      x: WORLD.w + 2742, y: Math.ceil(1500 * TABLE_GROWTH) + 350, z: WORLD.h + 3182,
    });
    expect(clampEye(POSE.eye, EYE_BOUNDS)).toEqual(POSE.eye);
    expect(EYE_BOUNDS.minX).toBeGreaterThan(ROOM.minX);
    expect(EYE_BOUNDS.maxY).toBeLessThan(ROOM.ceilingY);
  });
});
