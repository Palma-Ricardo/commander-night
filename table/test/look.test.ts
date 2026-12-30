// The look gesture (scene/look.ts): what the held right button, W A S D and the wheel do
// to a camera pose, with no scene and an explicit clock.

import { describe, expect, it } from 'vitest';
import { basis, type CameraPose, type Vec3 } from '../src/camera/pose';
import { clampEye, EYE_BOUNDS, ROOM } from '../src/render/world3d/room-bounds';
import {
  LOOK_PAN_PER_S, LOOK_PITCH_MAX, LOOK_PITCH_MIN, LOOK_RAD_PER_PX, LOOK_SLOP_PX, LOOK_WHEEL_STEP, LookGesture,
} from '../src/scene/look';

const RIGHT = 2;
const POSE: CameraPose = {
  eye: { x: 1258, y: 900, z: 1500 }, yaw: 0.4, pitch: -0.6, fovY: 0.8, viewOffset: { x: 0.05, y: -0.1 },
};
const AT = { x: 500, y: 400 };

function held(): LookGesture {
  const look = new LookGesture();
  look.press(AT);
  return look;
}
const step = (look: LookGesture, pose = POSE, dt = 16) => look.step(dt, pose, EYE_BOUNDS);
const near = (a: Vec3, b: Vec3): void => {
  for (const k of ['x', 'y', 'z'] as const) expect(a[k], k).toBeCloseTo(b[k], 9);
};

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
    expect(step(look)).toEqual({ ...POSE, yaw: POSE.yaw - px * LOOK_RAD_PER_PX });
    expect(step(look)).toBeUndefined();   // once, not on every frame after
  });

  it('looks down when the pointer goes down, as far as either end', () => {
    const look = held();
    look.move({ x: AT.x, y: AT.y + 50 }, RIGHT);
    expect(step(look)!.pitch).toBeCloseTo(POSE.pitch - 0.2, 12);
    look.move({ x: AT.x, y: AT.y + 5000 }, RIGHT);
    expect(step(look)!.pitch).toBe(LOOK_PITCH_MIN);
    look.move({ x: AT.x, y: AT.y - 5000 }, RIGHT);
    expect(step(look)!.pitch).toBe(LOOK_PITCH_MAX);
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
    look.move({ x: AT.x + 7, y: AT.y }, RIGHT);
    expect(step(look)!.eye).toEqual(POSE.eye);   // W is not still down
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
    look.move({ x: AT.x + 50, y: AT.y }, RIGHT);
    expect([look.held, look.active]).toEqual([true, true]);
    expect(step(look)!.eye).toEqual(POSE.eye);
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

describe('its numbers', () => {
  it('are 1200 units a second, 120 a notch and 45 degrees up', () => {
    const look = held();
    look.key('KeyD', true);
    expect(step(look, { ...POSE, yaw: 0 }, 1000)!.eye.x).toBeCloseTo(POSE.eye.x + 1200, 9);
    look.key('KeyD', false);
    look.wheel(-100);
    expect(step(look, { ...POSE, yaw: 0, pitch: 0 })!.eye.z).toBeCloseTo(POSE.eye.z - 120, 9);
    look.move({ x: AT.x, y: AT.y - 5000 }, RIGHT);
    expect(step(look)!.pitch).toBeCloseTo(Math.PI / 4, 12);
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
    const { forward } = basis(POSE);
    const along = (by: number): Vec3 =>
      ({ x: POSE.eye.x + by * forward.x, y: POSE.eye.y + by * forward.y, z: POSE.eye.z + by * forward.z });
    expect(look.wheel(-100)).toBe(true);
    expect(look.moved).toBe(true);
    const there = step(look)!;
    near(there.eye, along(LOOK_WHEEL_STEP));
    expect(there.fovY).toBe(POSE.fovY);
    look.wheel(100);
    look.wheel(100);
    near(step(look)!.eye, along(-2 * LOOK_WHEEL_STEP));
  });

  it.each([[100, 0, -120], [10, 0, -12], [-250, 0, 300], [-3, 1, 118.8], [1, 2, -360]])(
    'goes as far as the wheel did: %i in mode %i', (delta, mode, want) => {
      const look = held();
      look.wheel(delta, mode);
      expect(step(look, { ...POSE, yaw: 0, pitch: 0 })!.eye.z).toBeCloseTo(POSE.eye.z - want, 9);
    });

  it('keeps a key that is still down when the button comes up, until it is pressed anew', () => {
    const look = held();
    look.key('KeyA', true);
    look.end();
    expect([look.key('KeyA', true, true), look.key('KeyD', true, true)]).toEqual([true, false]);
    expect(look.key('KeyA', true)).toBe(false);
    look.key('KeyA', false);
    expect(look.key('KeyA', true, true)).toBe(false);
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
