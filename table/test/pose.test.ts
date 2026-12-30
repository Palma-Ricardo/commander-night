// The camera pose (camera/pose.ts): a preset seen through it must land on the 2D
// projection's pixels, and at any other yaw and pitch it must stay a real camera —
// invertible, with a horizon, and agreeing with @pixi/3d's own.

import { View3D } from '@pixi/3d';
import { describe, expect, it } from 'vitest';
import { acrossSeat, camera, depthScaleAt, seatView, TABLE_VIEW, worldToScreen } from '../src/camera/camera';
import {
  basis, blendPose, FAR, NEAR, poseOf, project, projectFace, sameCamera, seatPose, unproject, type CameraPose, type Vec3,
} from '../src/camera/pose';
import type { Point, Size } from '../src/layout/types';
import { seatLayouts, WORLD } from '../src/layout/world';
import { mkPlayer, mkState } from './helpers';

const VIEWPORTS: readonly Size[] = [{ w: 1600, h: 900 }, { w: 1280, h: 720 }];
const VIEWS = [TABLE_VIEW, seatView(0), seatView(1), seatView(2), seatView(3)];
const STEPS = [0, 0.25, 0.5, 0.75, 1];
const POINTS: readonly Point[] = STEPS.flatMap(u => STEPS.map(v => ({ x: u * WORLD.w, y: v * WORLD.h })));
const VP = VIEWPORTS[0]!;

const onFelt = (p: Point, height = 0): Vec3 => ({ x: p.x, y: height, z: p.y });
const gap = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** A pose no preset can reach: turned, looking down less steeply, the picture slid. */
const TURNED: CameraPose = {
  eye: { x: 1900, y: 1400, z: 2600 }, yaw: 0.6, pitch: -0.5, fovY: 0.8, viewOffset: { x: 0.07, y: -0.11 },
};
/** Straight ahead and level, so the horizon is the screen's middle row. */
const LEVEL: CameraPose = { ...TURNED, yaw: 0, pitch: 0, viewOffset: { x: 0, y: 0 } };

describe('poseOf', () => {
  it('projects every preset onto the 2D pixels, at the 2D sizes', () => {
    for (const vp of VIEWPORTS) {
      for (const view of VIEWS) {
        const preset = camera(view, vp);
        const pose = poseOf(preset, vp);
        for (const p of POINTS) {
          const where = `${JSON.stringify(view)} @ ${vp.w}x${vp.h}, (${p.x}, ${p.y})`;
          const got = project(pose, vp, onFelt(p))!;
          expect(gap(got, worldToScreen(preset, p)), where).toBeLessThan(1e-9);
          expect(Math.abs(got.scale - preset.scale * depthScaleAt(preset, p)), where).toBeLessThan(1e-12);
        }
      }
    }
  });
});

describe('seatPose', () => {
  const state = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, id, { human: id === 'p1' })), 'p1');
  const seats = seatLayouts(state);

  it('is the preset’s own pose for a seat that faces me', () => {
    const preset = camera(seatView(0), VP);
    expect(seatPose(preset, VP, 0)).toEqual(poseOf(preset, VP));
  });

  it.each([1, 2])('shows far seat %i from its side as the near seat across the table is from mine', far => {
    const twin = acrossSeat(far);
    for (const vp of VIEWPORTS) {
      const preset = camera(seatView(twin), vp, 200);
      const pose = seatPose(preset, vp, Math.PI);
      expect(pose).toMatchObject({ yaw: Math.PI, pitch: preset.tilt - Math.PI / 2, viewOffset: poseOf(preset, vp).viewOffset });
      for (const [u, v] of [[0.5, 0.5], [0, 0], [1, 0.3]] as const) {
        const { x, y, w, h } = seats[far]!.mat, near = seats[twin]!.mat;
        const seen = project(pose, vp, onFelt({ x: x + w * (1 - u), y: y + h * (1 - v) }))!;
        const want = project(poseOf(preset, vp), vp, onFelt({ x: near.x + near.w * u, y: near.y + near.h * v }))!;
        expect(gap(seen, want)).toBeLessThan(0.5);
      }
    }
  });
});

describe('unproject', () => {
  it.each([['a preset', poseOf(camera(seatView(2), VP), VP)], ['a turned pose', TURNED]])(
    'is the inverse of project on the felt, from %s', (_, pose) => {
      for (const p of POINTS) {
        const back = unproject(pose, VP, project(pose, VP, onFelt(p))!)!;
        expect(gap(back, p)).toBeLessThan(1e-9);
      }
    });

  it('returns the point on the plane at the given height', () => {
    const p = { x: 700, y: 900 };
    const screen = project(TURNED, VP, onFelt(p, 120))!;
    expect(gap(unproject(TURNED, VP, screen, 120)!, p)).toBeLessThan(1e-9);
    expect(gap(unproject(TURNED, VP, screen)!, p)).toBeGreaterThan(20);
  });

  it('finds nothing at or above the horizon', () => {
    expect(unproject(LEVEL, VP, { x: 800, y: 100 })).toBeUndefined();
    expect(unproject(LEVEL, VP, { x: 800, y: VP.h / 2 })).toBeUndefined();
    expect(unproject(LEVEL, VP, { x: 800, y: VP.h / 2 + 1 })).toBeDefined();
  });

  it('finds nothing on a plane that is only behind the eye', () => {
    // Below the horizon, so the ray falls, and this plane is above the eye.
    expect(unproject(LEVEL, VP, { x: 800, y: 800 }, LEVEL.eye.y + 100)).toBeUndefined();
  });
});

describe('unproject, close to the eye', () => {
  it('finds nothing nearer than NEAR, which project does not show either', () => {
    // Straight down on the plane `depth` under the eye.
    const down: CameraPose = { ...LEVEL, pitch: -Math.PI / 2 };
    const at = (depth: number) => unproject(down, VP, { x: VP.w / 2, y: VP.h / 2 }, down.eye.y - depth);
    expect(at(NEAR - 1)).toBeUndefined();
    expect(at(NEAR + 1)).toBeDefined();
  });
});

describe('projectFace', () => {
  const { eye } = LEVEL;   // it looks toward -z
  const face = (z0: number, z1: number): Vec3[] =>
    [[-10, z0], [10, z0], [10, z1], [-10, z1]].map(([x, z]) => ({ x: eye.x + x!, y: eye.y - 50, z: eye.z + z! }));

  it('is every corner projected when all are in front', () => {
    expect(projectFace(LEVEL, VP, face(-200, -100))).toEqual(face(-200, -100).map(p => {
      const { x, y } = project(LEVEL, VP, p)!;
      return { x, y };
    }));
  });

  it('is cut off at NEAR', () => {
    const cut = projectFace(LEVEL, VP, face(-200, 100));
    const want = projectFace(LEVEL, VP, face(-200, -NEAR));
    expect(cut).toHaveLength(4);
    cut.forEach((p, i) => expect(gap(p, want[i]!)).toBeLessThan(1e-6));
  });

  it('is nothing behind the eye', () => {
    expect(projectFace(LEVEL, VP, face(50, 100))).toEqual([]);
  });
});

describe('project', () => {
  it('gives nothing for a point behind the eye or nearer than NEAR', () => {
    const { eye } = LEVEL;   // it looks toward -z
    expect(project(LEVEL, VP, { ...eye, z: eye.z + 500 })).toBeUndefined();
    expect(project(LEVEL, VP, { ...eye, z: eye.z - NEAR + 1 })).toBeUndefined();
    expect(project(LEVEL, VP, { ...eye, z: eye.z - NEAR })?.depth).toBe(NEAR);
  });

  // The library's camera is the one that draws; this pins the yaw and pitch signs to it.
  it('agrees with a @pixi/3d camera turned the same way', () => {
    const view3d = new View3D({ width: VP.w, height: VP.h });
    const { camera: lens } = view3d;
    const { eye, yaw, pitch, fovY, viewOffset } = TURNED;
    lens.near = NEAR;
    lens.far = FAR;
    lens.fov = fovY * 180 / Math.PI;
    lens.position.set(eye.x, eye.y, eye.z);
    // qY(yaw) · qX(pitch)
    const [sy, cy, sx, cx] = [Math.sin(yaw / 2), Math.cos(yaw / 2), Math.sin(pitch / 2), Math.cos(pitch / 2)];
    lens.quaternion.set(cy * sx, sy * cx, -sy * sx, cy * cx);
    lens.viewOffset.set(viewOffset.x, viewOffset.y);
    for (const p of POINTS) {
      const at = onFelt(p, 60);
      expect(gap(view3d.worldToScreen(at)!, project(TURNED, VP, at)!)).toBeLessThan(0.01);
    }
    view3d.destroy();
  });
});

describe('basis', () => {
  it.each([
    ['a preset', poseOf(camera(TABLE_VIEW, VP), VP)],
    ['a turned pose', TURNED],
    ['straight down, turned', { ...TURNED, yaw: -2.4, pitch: -Math.PI / 2 }],
  ])('is orthonormal for %s', (_, pose) => {
    const { right, up, forward } = basis(pose);
    for (const axis of [right, up, forward]) expect(dot(axis, axis)).toBeCloseTo(1, 12);
    expect(dot(right, up)).toBeCloseTo(0, 12);
    expect(dot(right, forward)).toBeCloseTo(0, 12);
    expect(dot(up, forward)).toBeCloseTo(0, 12);
  });
});

describe('blendPose', () => {
  const a: CameraPose = { eye: { x: 0, y: 100, z: 0 }, yaw: 3.0, pitch: -1, fovY: 0.5, viewOffset: { x: 0, y: 0 } };
  const b: CameraPose = { eye: { x: 10, y: 300, z: 40 }, yaw: -3.0, pitch: 0, fovY: 0.9, viewOffset: { x: 0.2, y: -0.4 } };

  it('returns its ends', () => {
    expect(blendPose(a, b, 0)).toEqual(a);
    expect(blendPose(a, b, 1)).toEqual(b);
  });

  it('turns the short way round, and blends the rest evenly', () => {
    const mid = blendPose(a, b, 0.5);
    expect(Math.abs(mid.yaw)).toBeCloseTo(Math.PI, 12);
    expect(mid.eye).toEqual({ x: 5, y: 200, z: 20 });
    expect(mid.pitch).toBe(-0.5);
    expect(mid.fovY).toBeCloseTo(0.7, 12);
    expect(mid.viewOffset).toEqual({ x: 0.1, y: -0.2 });
    expect(Math.abs(blendPose(b, a, 0.5).yaw)).toBeCloseTo(Math.PI, 12);
  });

  it('goes half around and back by the same side', () => {
    const here = { ...a, yaw: 0 }, there = { ...a, yaw: Math.PI };
    expect(blendPose(here, there, 0.25).yaw).toBeCloseTo(Math.PI / 4, 12);
    expect(blendPose(there, here, 0.75).yaw).toBeCloseTo(Math.PI / 4, 12);
  });
});

describe('sameCamera', () => {
  it('tells apart poses that differ in any one number', () => {
    const same = (): CameraPose => ({ ...TURNED, eye: { ...TURNED.eye }, viewOffset: { ...TURNED.viewOffset } });
    expect(sameCamera(TURNED, same())).toBe(true);
    for (const other of [
      { eye: { ...TURNED.eye, x: 0 } }, { eye: { ...TURNED.eye, y: 0 } }, { eye: { ...TURNED.eye, z: 0 } },
      { yaw: 0 }, { pitch: 0 }, { fovY: 1 },
      { viewOffset: { ...TURNED.viewOffset, x: 0 } }, { viewOffset: { ...TURNED.viewOffset, y: 0 } },
    ]) expect(sameCamera(TURNED, { ...same(), ...other }), JSON.stringify(other)).toBe(false);
  });
});
