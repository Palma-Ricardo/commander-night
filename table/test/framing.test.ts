// Where each view of the camera puts the felt, as numbers: nothing computes them here, so
// whatever projects the table has to land on them. regen-frozen.ts wrote them from this same
// camera at the size the table has now (see frozen-numbers.ts), so they catch a change that was
// not meant, and do not show that the framing is right. That is for the tests of what each view
// has to show (camera.test.ts, table-geometry.test.ts).

import { describe, expect, it } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { poseOf, project } from '../src/camera/pose';
import type { Point } from '../src/layout/types';
import { MIDDLE, WORLD } from '../src/layout/world';
import { FRAMING } from './frozen-numbers';

const VIEWS = [TABLE_VIEW, seatView(0), seatView(1), seatView(2), seatView(3)];

const FELT: readonly Point[] = [
  { x: 0, y: 0 }, { x: WORLD.w, y: 0 }, { x: WORLD.w, y: WORLD.h }, { x: 0, y: WORLD.h }, MIDDLE,
];

describe.each(Object.entries(FRAMING))('the framing at %s', (size, views) => {
  const [w, h] = size.split('x').map(Number) as [number, number];
  it.each(VIEWS.map((view, i) => [view, views[i]!] as const))('of %o', (view, want) => {
    const vp = { w, h }, pose = poseOf(camera(view, vp), vp);
    expect(want).toHaveLength(FELT.length);
    FELT.forEach((p, i) => {
      const [x, y] = want[i]!;
      const got = project(pose, vp, { x: p.x, y: 0, z: p.y })!;
      expect(got.x).toBeCloseTo(x, 6);
      expect(got.y).toBeCloseTo(y, 6);
    });
  });
});
