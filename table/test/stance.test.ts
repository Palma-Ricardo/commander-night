// A card in space: where its corners are, and whether a ray meets it.

import { describe, expect, it } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { focalOf, poseOf, project, seatPose, type CameraPose, type Vec3 } from '../src/camera/pose';
import {
  corners, HELD_CLEAR, HELD_DEPTH, hitCard, LYING, matchedPose, spriteOf, type Placed,
} from '../src/camera/stance';
import type { Transform } from '../src/layout/types';
import { TAP_ANGLE } from '../src/layout/world';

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
  it('says where, from the middle of the card as it is read', () => {
    const lying: Placed = { ...LYING, x: 1000, y: 800, rotation: Math.PI / 2, w: 100, h: 140 };
    const eye = { x: 1000, y: 500, z: 800 };
    // Turned right, its right border is on the near side of the table.
    const { at, front } = hitCard(lying, eye, { x: 20 / 500, y: -1, z: 40 / 500 })!;
    expect(front).toBe(true);
    expect([at.x, at.y]).toEqual([expect.closeTo(40, 9), expect.closeTo(-20, 9)]);
  });

  const EYE: Vec3 = { x: 1300, y: 900, z: 2000 };
  const standing = card({ height: 300, yaw: 0.3, pitch: -0.4, rotation: 0.2 });
  const toward = (p: Vec3, eye = EYE): Vec3 => ({ x: (p.x - eye.x) / 500, y: (p.y - eye.y) / 500, z: (p.z - eye.z) / 500 });
  const center: Vec3 = { x: 1258, y: 300, z: 818 };
  /** `part` of the way from the center to a corner. */
  const along = (c: Vec3, part: number): Vec3 =>
    ({ x: center.x + (c.x - center.x) * part, y: center.y + (c.y - center.y) * part, z: center.z + (c.z - center.z) * part });

  it('is at the center and just inside each corner, and not just outside', () => {
    expect(hitCard(standing, EYE, toward(center))).toMatchObject({ front: true });
    for (const c of corners(standing)) {
      expect(hitCard(standing, EYE, toward(along(c, 0.999)))).toMatchObject({ front: true });
      expect(hitCard(standing, EYE, toward(along(c, 1.001)))).toBeUndefined();
    }
  });

  it('tells the back from the front', () => {
    const eye = { x: 1200, y: 400, z: -500 };
    expect(hitCard(standing, eye, toward(center, eye))).toMatchObject({ front: false });
  });

  it('is nothing for a card behind the eye, or edge on', () => {
    const { x, y, z } = toward(center);
    expect(hitCard(standing, EYE, { x: -x, y: -y, z: -z })).toBeUndefined();
    expect(hitCard(card(), { x: 1258, y: 50, z: 2000 }, { x: 0, y: 0, z: -1 })).toBeUndefined();
  });
});

describe('a held card', () => {
  const VP = { w: 1600, h: 900 };
  const FACE = { w: 200, h: 280 };
  const SCALE = 198 * 0.9 / 280;                 // the hand row's at 900 px
  const TABLE = poseOf(camera(TABLE_VIEW, VP), VP);
  const SEAT = poseOf(camera(seatView(0), VP), VP);
  const FAR = seatPose(camera(seatView(0), VP), VP, Math.PI);
  const FREE: CameraPose = {
    eye: { x: 1258, y: 500, z: 2000 }, yaw: 0.6, pitch: -0.5, fovY: 1, viewOffset: { x: 0, y: 0 },
  };
  const LOW: CameraPose = { ...FREE, eye: { x: 658, y: 100, z: 1900 }, yaw: 0, pitch: -0.2 };
  const at = (x: number, y: number, rotation = 0): Transform => ({ x, y, rotation, scale: SCALE });
  const placedAs = ({ stance, scale, ...spot }: ReturnType<typeof matchedPose>): Placed =>
    ({ ...spot, ...stance, w: FACE.w * scale, h: FACE.h * scale });

  it.each([
    ['the whole table', TABLE, [1258, 999.87, 1336.49], 0.4070],
    ['my seat', SEAT, [1207.34, 1070.42, 1157.13], 0.2477],
    ['a far seat', FAR, [1308.66, 1070.42, 478.87], 0.2477],
  ] as const)('is where it was computed to be at %s', (_, pose, want, scale) => {
    const card = matchedPose(pose, VP, at(800, 690), FACE);
    near({ x: card.x, y: card.stance.height, z: card.y }, want, 0.01);
    expect(Math.abs(card.scale - scale)).toBeLessThan(1e-4);
    expect(card.stance).toMatchObject({ yaw: pose.yaw, pitch: pose.pitch });
  });

  describe.each([['the whole table', TABLE], ['my seat', SEAT], ['a far seat', FAR], ['a free pose', FREE]])('at %s', (_, pose) => {
    it.each([at(800, 690), at(640, 500, 0.08)])('has its corners on the sprite’s, and turns back into it (%o)', sprite => {
      const card = matchedPose(pose, VP, sprite, FACE);
      const cos = Math.cos(sprite.rotation), sin = Math.sin(sprite.rotation);
      const w = FACE.w * SCALE / 2, h = FACE.h * SCALE / 2;
      const want = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([a, b]) =>
        ({ x: sprite.x + a! * cos - b! * sin, y: sprite.y + a! * sin + b! * cos }));
      corners(placedAs(card)).forEach((corner, i) => {
        const seen = project(pose, VP, corner)!;
        expect(Math.hypot(seen.x - want[i]!.x, seen.y - want[i]!.y)).toBeLessThan(1e-6);
      });
      const back = spriteOf(pose, VP, card)!;
      for (const k of ['x', 'y', 'rotation', 'scale'] as const) expect(Math.abs(back[k] - sprite[k])).toBeLessThan(1e-9);
    });
  });

  it('comes nearer to a low eye, rather than into the table', () => {
    const card = matchedPose(LOW, VP, at(800, 690), FACE);
    expect(card.scale * focalOf(LOW, VP) / SCALE).toBeCloseTo(135.54, 2);
    expect(Math.min(...corners(placedAs(card)).map(c => c.y))).toBeCloseTo(HELD_CLEAR, 9);
    expect(matchedPose({ ...LOW, pitch: 0.7 }, VP, at(800, 100), FACE).scale * focalOf(LOW, VP) / SCALE).toBeCloseTo(HELD_DEPTH, 9);
  });

  it('is a sprite turned as the lying card is seen', () => {
    const lying = { x: 1258, y: 1100, scale: 0.62, stance: LYING };
    expect(spriteOf(TABLE, VP, { ...lying, rotation: TAP_ANGLE })!.rotation).toBeCloseTo(TAP_ANGLE, 12);
    const far = spriteOf(FAR, VP, { ...lying, rotation: Math.PI })!.rotation;   // facing its far seat
    expect(Math.cos(far)).toBeCloseTo(1, 12);
  });

  it('is no sprite behind the eye', () => {
    expect(spriteOf(FREE, VP, { x: 1258, y: 3000, rotation: 0, scale: 1, stance: LYING })).toBeUndefined();
  });
});
