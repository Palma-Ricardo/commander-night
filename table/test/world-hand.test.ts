// Where my hand floats on the 3D table: the row at the bottom of the screen, laid out again
// at my edge of the table and tilted to the camera.

import { describe, expect, it } from 'vitest';
import { camera, seatView, TABLE_VIEW, type CameraView } from '../src/camera/camera';
import { basis, poseOf, project, seatPose, type CameraPose, type Vec3 } from '../src/camera/pose';
import { corners, hitCard, type Placed } from '../src/camera/stance';
import { layoutHandFan, layoutScreen } from '../src/layout/screen';
import { HAND_TILT, handTilt, rowXOf, worldHandPlace, WORLD_HAND } from '../src/layout/world-hand';
import { seatLayouts, WORLD } from '../src/layout/world';
import { fourSeats, mkCard, MY_MAT_X } from './helpers';

const VP = { w: 1600, h: 900 };
const BAND_TOP = 702;
const RAD = Math.PI / 180;
const poseFor = (view: CameraView): CameraPose => poseOf(camera(view, VP), VP);

function hand(n: number, tilt: number, offset = 0) {
  const state = fourSeats();
  state.stack = [];
  state.me.hand = Array.from({ length: n }, (_, i) => mkCard(`h${i}`, ['LAND'], { id: `h${i}` }));
  const fan = layoutHandFan(n, offset, VP);
  const seat = seatLayouts(state)[0]!;
  const row = layoutScreen(state, VP, 0, false, offset).filter(p => p.placement.zone === 'hand').map(p => p.placement);
  return { fan, seat, row, cards: row.map(p => worldHandPlace(p, fan, VP, seat, tilt)) };
}
type Place = ReturnType<typeof worldHandPlace>;
const placed = ({ x, y, rotation, scale, stance }: Place): Placed =>
  ({ ...stance, x, y, rotation, w: 200 * scale, h: 280 * scale });
const all = (cards: Place[]): Vec3[] => cards.flatMap(c => corners(placed(c)));

describe('the fan’s place', () => {
  it.each([[3, 55.8], [7, 167.4], [12, 306.9]])('%i cards are spread about the mat’s middle', (n, reach) => {
    const { cards, seat } = hand(n, 15 * RAD);
    const first = seat.mat.x + seat.mat.w / 2 - reach;
    cards.forEach((c, i) => {
      expect(Math.abs(c.x - (first + i * 2 * reach / (n - 1)))).toBeLessThan(0.1);
      expect(c.scale).toBe(0.45);
      expect(c.stance.yaw).toBe(0);
    });
    expect(Math.abs(cards[1]!.x - cards[0]!.x - 55.8)).toBeLessThan(0.1);
  });

  it('bows and turns in the fan’s own plane, as the row does', () => {
    const { cards, row, seat } = hand(3, 15 * RAD);
    expect(cards[0]!.stance.height).toBeCloseTo(73, 1);
    expect(cards[0]!.y).toBeCloseTo(WORLD_HAND.z + 7.5, 1);
    expect(cards[1]).toMatchObject({ x: seat.mat.x + seat.mat.w / 2, y: WORLD_HAND.z, rotation: 0, stance: { height: 75, yaw: 0, pitch: -75 * RAD } });
    expect(cards.map(c => c.rotation)).toEqual(row.map(r => r.rotation));
  });

  it('gives back the row’s x', () => {
    const { cards, row, fan, seat } = hand(15, 0.3, 100);
    cards.forEach((c, i) => expect(rowXOf(c.x, row[i]!.scale, fan, seat)).toBeCloseTo(row[i]!.x, 9));
  });

  it('is clear of the table however it is tilted', () => {
    for (let deg = HAND_TILT.min; deg <= HAND_TILT.max; deg += 1) {
      for (const n of [1, 3, 7, 12, 15]) {
        for (const p of all(hand(n, deg * RAD).cards)) {
          expect(p.y > 10 || p.z > WORLD.h + 40, `${n} at ${deg}°: ${JSON.stringify(p)}`).toBe(true);
        }
      }
    }
  });
});

describe('the fan’s tilt', () => {
  it('follows the camera’s pitch within limits', () => {
    const tilt = (yaw: number, pitch: number): number => handTilt({ yaw, pitch }) / RAD;
    expect(handTilt(poseFor(TABLE_VIEW)) / RAD).toBeCloseTo(15, 9);
    expect(handTilt(poseFor(seatView(0))) / RAD).toBeCloseTo(6, 9);
    expect(tilt(0, -35 * RAD)).toBeCloseTo(55, 9);
    expect(tilt(0, 0)).toBeCloseTo(75, 9);
    expect(tilt(0, 45 * RAD)).toBeCloseTo(75, 9);
    for (const deg of [-89, -60, -20, 0, 45]) expect(tilt(Math.PI, deg * RAD)).toBeCloseTo(75, 9);
  });

  it('stands up smoothly as the camera comes round', () => {
    let last = 0;
    for (let yaw = 0; yaw <= Math.PI; yaw += 0.02) {
      const now = handTilt({ yaw, pitch: -80 * RAD }) / RAD;
      expect(now - last).toBeGreaterThanOrEqual(last === 0 ? 0 : -1e-9);
      if (last !== 0) expect(now - last).toBeLessThan(1.4);
      last = now;
    }
  });
});

describe('what a camera sees of it', () => {
  it.each<[string, CameraView, number]>([
    ['the whole table', TABLE_VIEW, 713.9], ['my seat', seatView(0), 733.8], ['my neighbor’s', seatView(3), 733.8],
  ])('is inside the hand band from %s', (_, view, top) => {
    const pose = poseFor(view);
    const topOf = (n: number): number =>
      Math.min(...all(hand(n, handTilt(pose)).cards).map(p => project(pose, VP, p)!.y));
    expect(Math.abs(topOf(7) - top)).toBeLessThan(0.1);
    for (const n of [1, 3, 12, 15]) expect(topOf(n)).toBeGreaterThan(BAND_TOP + 10);
  });

  it.each<[string, CameraPose]>([
    ...[1, 2].map((seat): [string, CameraPose] =>
      [`far seat ${seat}`, seatPose(camera(seatView(seat === 1 ? 3 : 0), VP), VP, Math.PI)]),
    ['low across the table', { eye: { x: MY_MAT_X, y: 500, z: -300 }, yaw: Math.PI, pitch: -0.3, fovY: 0.87, viewOffset: { x: 0, y: 0 } }],
  ])('is the backs from %s', (_, pose) => {
    for (const c of hand(12, handTilt(pose)).cards) {
      const { eye } = pose;
      const { height } = c.stance;
      const ray = { x: c.x - eye.x, y: height - eye.y, z: c.y - eye.z };
      const { forward } = basis(pose);
      const depth = ray.x * forward.x + ray.y * forward.y + ray.z * forward.z;
      expect(hitCard(placed(c), eye, { x: ray.x / depth, y: ray.y / depth, z: ray.z / depth })).toMatchObject({ front: false });
    }
  });
});
