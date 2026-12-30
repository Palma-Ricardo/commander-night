// A preset's pose as @pixi/3d's camera takes it. What the pose itself is, and where it puts
// the table, is in pose.test.ts.

import { expect, it } from 'vitest';
import { camera, seatView } from '../src/camera/camera';
import { poseOf } from '../src/camera/pose';
import { WORLD } from '../src/layout/world';
import { camera3d, tableToWorld3d } from '../src/render/world3d/camera3d';

it('table x is x, table y is z and height is y', () => {
  expect(tableToWorld3d({ x: 10, y: 20 })).toEqual({ x: 10, y: 0, z: 20 });
  expect(tableToWorld3d({ x: 10, y: 20 }, 5)).toEqual({ x: 10, y: 5, z: 20 });
});

it('the camera is the preset’s pose, aimed at the table center', () => {
  const vp = { w: 1280, h: 720 };
  const preset = camera(seatView(1), vp);
  const { eye, fovY, viewOffset } = poseOf(preset, vp);
  expect(camera3d(preset, vp))
    .toEqual({ position: eye, target: { x: WORLD.w / 2, y: 0, z: WORLD.h / 2 }, fovY, viewOffset });
});
