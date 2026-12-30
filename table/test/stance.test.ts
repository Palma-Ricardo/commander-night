// A card in space: where its corners are, and whether a ray meets it.

import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/camera/pose';
import { corners, hitCard, LYING, type Placed } from '../src/camera/stance';

const card = (over: Partial<Placed> = {}): Placed =>
  ({ x: 1258, y: 818, w: 124, h: 173.6, rotation: 0, ...LYING, ...over });

function near(a: Vec3, [x, y, z]: readonly [number, number, number], within = 1e-9): void {
  expect(Math.hypot(a.x - x, a.y - y, a.z - z), `${JSON.stringify(a)} is at ${x}, ${y}, ${z}`).toBeLessThan(within);
}

describe('corners', () => {
  it('of a lying card are its footprint, from the top left clockwise', () => {
    const want = [[1196, 0, 731.2], [1320, 0, 731.2], [1320, 0, 904.8], [1196, 0, 904.8]] as const;
    corners(card()).forEach((c, i) => near(c, want[i]!));
  });

  it('go around with the yaw', () => {
    near(corners(card({ yaw: Math.PI }))[0], [1320, 0, 904.8]);
  });

  it('turn clockwise with the rotation, seen from above', () => {
    near(corners(card({ rotation: Math.PI / 2 }))[0], [1258 + 86.8, 0, 818 - 62]);
  });

  it('of a leaning card have the top edge up in the air', () => {
    const [tl, tr, br, bl] = corners(card({ height: 75, pitch: -Math.PI / 12 }));
    const rise = 86.8 * Math.cos(Math.PI / 12);
    expect(rise + 75).toBeCloseTo(158.84, 2);
    for (const c of [tl, tr]) expect(c.y).toBeCloseTo(75 + rise, 9);
    for (const c of [br, bl]) expect(c.y).toBeCloseTo(75 - rise, 9);
    expect(tl.z).toBeLessThan(bl.z);   // it leans back, away from me
  });
});

describe('hitCard', () => {
  const EYE: Vec3 = { x: 1300, y: 900, z: 2000 };
  const standing = card({ height: 300, yaw: 0.3, pitch: -0.4, rotation: 0.2 });
  const toward = (p: Vec3, eye = EYE): Vec3 => ({ x: (p.x - eye.x) / 500, y: (p.y - eye.y) / 500, z: (p.z - eye.z) / 500 });
  const center: Vec3 = { x: 1258, y: 300, z: 818 };
  /** `part` of the way from the center to a corner. */
  const along = (c: Vec3, part: number): Vec3 =>
    ({ x: center.x + (c.x - center.x) * part, y: center.y + (c.y - center.y) * part, z: center.z + (c.z - center.z) * part });

  it('is at the center and just inside each corner, and not just outside', () => {
    expect(hitCard(standing, EYE, toward(center))).toEqual({ front: true });
    for (const c of corners(standing)) {
      expect(hitCard(standing, EYE, toward(along(c, 0.999)))).toEqual({ front: true });
      expect(hitCard(standing, EYE, toward(along(c, 1.001)))).toBeUndefined();
    }
  });

  it('tells the back from the front', () => {
    const eye = { x: 1200, y: 400, z: -500 };
    expect(hitCard(standing, eye, toward(center, eye))).toEqual({ front: false });
  });

  it('is nothing for a card behind the eye, or edge on', () => {
    const { x, y, z } = toward(center);
    expect(hitCard(standing, EYE, { x: -x, y: -y, z: -z })).toBeUndefined();
    expect(hitCard(card(), { x: 1258, y: 50, z: 2000 }, { x: 0, y: 0, z: -1 })).toBeUndefined();
  });
});
