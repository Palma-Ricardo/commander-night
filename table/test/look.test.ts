// The look gesture (scene/look.ts): what the held right button, W A S D and the wheel do
// to a camera pose, with no scene and an explicit clock.

import { describe, expect, it } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { basis, poseOf, project, unproject, type CameraPose, type Vec3 } from '../src/camera/pose';
import { WORLD } from '../src/layout/world';
import { clampEye, EYE_BOUNDS, ROOM } from '../src/render/world3d/room-bounds';
import {
  LOOK_PAN_PER_S, LOOK_PITCH_MAX, LOOK_PITCH_MIN, LOOK_RAD_PER_PX, LOOK_SLOP_PX, LOOK_WHEEL_STEP, LookGesture,
} from '../src/scene/look';
import { ORBIT_FALLBACK, ORBIT_MARGIN } from '../src/tuning';

const RIGHT = 2;
const POSE: CameraPose = {
  eye: { x: 1258, y: 900, z: 1500 }, yaw: 0.4, pitch: -0.6, fovY: 0.8, viewOffset: { x: 0.05, y: -0.1 },
};
const AT = { x: 500, y: 400 };
const VP = { w: 1600, h: 900 };
const CENTER = { x: VP.w / 2, y: VP.h / 2 };

function held(): LookGesture {
  const look = new LookGesture();
  look.press(AT);
  return look;
}
const step = (look: LookGesture, pose = POSE, dt = 16) => look.step(dt, pose, { bounds: EYE_BOUNDS, viewport: VP });
const near = (a: Vec3, b: Vec3): void => {
  for (const k of ['x', 'y', 'z'] as const) expect(a[k], k).toBeCloseTo(b[k], 9);
};
/** `by` units ahead of the eye. */
const along = ({ eye, ...pose }: CameraPose, by: number): Vec3 => {
  const { forward } = basis(pose);
  return { x: eye.x + by * forward.x, y: eye.y + by * forward.y, z: eye.z + by * forward.z };
};
/** The felt's plane at the middle of the window. */
const feltAt = (pose: CameraPose): Vec3 => {
  const at = unproject(pose, VP, CENTER)!;
  return { x: at.x, y: 0, z: at.y };
};
const distance = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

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
    // The table is behind this eye, so looking up lifts it.
    const out = { ...POSE, eye: { x: 1258, y: 900, z: -2000 }, yaw: 0, pitch: 0 };
    expect(step(look, out)!.pitch).toBe(LOOK_PITCH_MAX);
  });

  it('ends when the right button is found up, and forgets what was held', () => {
    const look = held();
    look.move({ x: AT.x + 50, y: AT.y }, RIGHT | 1);
    look.key('KeyW', true);
    look.move({ x: AT.x + 60, y: AT.y }, 1);
    expect([look.held, look.active, step(look), look.key('KeyD', true), look.wheel(-100)])
      .toEqual([false, false, undefined, false, false]);
    look.press(AT);
    expect([look.moved, step(look)]).toEqual([false, undefined]);
    look.wheel(-100);
    near(step(look)!.eye, along(POSE, LOOK_WHEEL_STEP));   // W is not still down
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

  it('does nothing more once spent, but keeps its keys and wheel until the button is up', () => {
    const look = held();
    look.key('KeyW', true);
    look.spend();
    look.move({ x: AT.x + 50, y: AT.y }, RIGHT);
    expect([look.key('KeyW', true), look.key('KeyA', true), look.wheel(-100)]).toEqual([true, true, true]);
    expect([look.held, look.active, look.moved, step(look)]).toEqual([false, false, true, undefined]);
    look.end();
    expect([look.key('KeyA', true), look.wheel(-100)]).toEqual([false, false]);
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
  const inTheMiddle = (pose: CameraPose, p: Vec3): void => {
    const { x, y } = project(pose, VP, p)!;
    expect(x).toBeCloseTo(CENTER.x, 5);
    expect(y).toBeCloseTo(CENTER.y, 5);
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

  it('is what was there when the mouse first turned the view, until the button is up', () => {
    const look = held();
    look.move({ x: AT.x + 40, y: AT.y }, RIGHT);
    const turned = step(look)!;
    look.wheel(-100);
    const moved = step(look, turned)!;
    look.move({ x: AT.x + 90, y: AT.y }, RIGHT);
    const again = step(look, moved)!;
    keeps(moved, again, feltAt(POSE));
    look.wheel(-100);
    look.key('KeyD', true);
    const aside = step(look, again)!;
    look.key('KeyD', false);
    look.end();
    look.press(AT);
    look.move({ x: AT.x + 40, y: AT.y }, RIGHT);
    keeps(aside, step(look, aside)!, feltAt(aside));
  });

  it.each([
    ['past the far edge', { x: 1258, y: 300, z: 200 }, 0, -0.1, { x: 1258, y: 0, z: -ORBIT_MARGIN }],
    ['past the right edge', { x: 2300, y: 300, z: 700 }, -Math.PI / 2, -0.1, { x: WORLD.w + ORBIT_MARGIN, y: 0, z: 700 }],
    ['to the horizon', { x: 1258, y: 300, z: 1600 }, 0, 0, { x: 1258, y: 0, z: 1600 - ORBIT_FALLBACK }],
    ['above it', { x: 1258, y: 300, z: 1600 }, 0, 0.3, { x: 1258, y: 0, z: 1600 - ORBIT_FALLBACK }],
    ['above it with the table behind', { x: 1258, y: 300, z: -500 }, 0, 0.3, { x: 1258, y: 0, z: -ORBIT_MARGIN }],
  ])('is by the table when the view goes %s, and the view does not jump', (_, eye, yaw, pitch, pivot) => {
    const from = { ...POSE, eye, yaw, pitch, viewOffset: { x: 0, y: 0 } };
    const [first, then] = drag(from, [10, 0], [-60, 0]);
    keeps(from, first!, pivot);
    keeps(from, then!, pivot);
    expect([first!.yaw, first!.pitch]).toEqual([yaw - 10 * LOOK_RAD_PER_PX, pitch]);
    expect(distance(first!.eye, eye)).toBeLessThan(10 * LOOK_RAD_PER_PX * distance(eye, pivot));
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

  /** In a corner of the room, further from the table than the walls between the corners. */
  const CORNER: CameraPose = { ...POSE, eye: { x: 4800, y: 1500, z: 4300 }, yaw: 0.78, pitch: -0.22 };

  it('slides the eye along the walls and the ceiling, never stuck, still looking at it', () => {
    const middle = feltAt(CORNER);
    const around = Array.from({ length: 160 }, (): [number, number] => [10, 0]);
    const down = Array.from({ length: 60 }, (): [number, number] => [0, 5]);
    const met = new Set<string>();
    drag(CORNER, ...around, ...down).forEach((pose, i) => {
      near(clampEye(pose.eye, EYE_BOUNDS), pose.eye);
      inTheMiddle(pose, middle);
      expect(pose.yaw).toBeCloseTo(CORNER.yaw - Math.min(i + 1, 160) * 10 * LOOK_RAD_PER_PX, 9);
      const { x, y, z } = pose.eye;
      for (const [wall, by] of Object.entries({
        left: x - EYE_BOUNDS.minX, right: x - EYE_BOUNDS.maxX, far: z - EYE_BOUNDS.minZ, near: z - EYE_BOUNDS.maxZ,
        ceiling: y - EYE_BOUNDS.maxY,
      })) if (Math.abs(by) < 1e-6) met.add(wall);
    });
    expect([...met].sort()).toEqual(['ceiling', 'far', 'left', 'near', 'right']);
  });

  it('gives the eye its distance back where the room does', () => {
    const middle = feltAt(CORNER);
    const [aside, back] = drag(CORNER, [196, 0], [-196, 0]);
    expect(distance(aside!.eye, middle)).toBeLessThan(distance(CORNER.eye, middle) - 100);
    near(back!.eye, CORNER.eye);
  });
});

describe('its numbers', () => {
  it('are 1200 units a second, 120 a notch and 45 degrees up', () => {
    const look = held();
    look.key('KeyD', true);
    expect(step(look, { ...POSE, yaw: 0 }, 1000)!.eye.x).toBeCloseTo(POSE.eye.x + 1200, 9);
    look.key('KeyD', false);
    look.wheel(-100);
    expect(step(look, { ...POSE, yaw: 0, pitch: 0 })!.eye.z).toBeCloseTo(POSE.eye.z - 120, 9);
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
    const far = LOOK_PAN_PER_S * k * 0.016, { x, z } = way(POSE.yaw);
    near(pose.eye, { x: POSE.eye.x + far * x, y: POSE.eye.y, z: POSE.eye.z + far * z });
    expect(look.key(code, false)).toBe(true);
    expect(step(look, pose)).toBeUndefined();
  });

  it('is no faster along a diagonal, and stands still between opposite keys', () => {
    const look = held();
    look.key('KeyW', true);
    look.key('KeyD', true);
    const { x, z } = step(look)!.eye;
    expect(Math.hypot(x - POSE.eye.x, z - POSE.eye.z)).toBeCloseTo(LOOK_PAN_PER_S * 0.016, 9);
    look.key('KeyS', true);
    look.key('KeyA', true);
    expect(step(look)).toBeUndefined();
  });

  it('goes one step along the view for each notch of the wheel', () => {
    const look = held();
    expect(look.wheel(-100)).toBe(true);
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
      expect(step(look, { ...POSE, yaw: 0, pitch: 0 })!.eye.z).toBeCloseTo(POSE.eye.z - want, 9);
    });

  it('takes only its own keys, and nothing while the button is up', () => {
    const look = new LookGesture();
    expect([look.key('KeyA', true), look.wheel(-100), look.moved]).toEqual([false, false, false]);
    look.press(AT);
    expect(['KeyQ', 'KeyE', 'Space', 'Escape'].map(c => look.key(c, true))).toEqual([false, false, false, false]);
    expect(look.moved).toBe(false);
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
    expect(clampEye({ x: far, y: far, z: far }, EYE_BOUNDS)).toEqual({ x: 5258, y: 1850, z: 4818 });
    expect(clampEye(POSE.eye, EYE_BOUNDS)).toEqual(POSE.eye);
    expect(EYE_BOUNDS.minX).toBeGreaterThan(ROOM.minX);
    expect(EYE_BOUNDS.maxY).toBeLessThan(ROOM.ceilingY);
  });
});
