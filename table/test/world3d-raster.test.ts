// When the 3D table draws its text again for the size it has on the screen. At a preset
// that is all at once, in the first frame the camera stands still; at a pose it waits for
// the camera to settle and then goes on within a budget, frame by frame. The clock is the
// test's: each image made moves it on by 2 ms, sending a label's to the GPU by half of one,
// and nothing else does.

import { View3D } from '@pixi/3d';
import { Texture, TextureSource, type Text } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { camera, TABLE_VIEW } from '../src/camera/camera';
import { poseOf, type CameraPose } from '../src/camera/pose';
import type { Point, Size } from '../src/layout/types';
import type { CardChrome, CardPose } from '../src/render/card-pose';
import { RASTER_MAX_RATIO } from '../src/render/world3d/surfaces';
import { RASTER_BUDGET_MS, SETTLE_MS, World3D } from '../src/render/world3d/World3D';
import { standInCanvas } from './scene-harness';

standInCanvas();

const VP: Size = { w: 1600, h: 900 };
const FACE: Size = { w: 200, h: 184 };
const PRESET = camera(TABLE_VIEW, VP);
const HOME = poseOf(PRESET, VP);
const FRAME = 20;                       // ms, so 6 of them settle the camera
const RASTER_MS = 2, UPLOAD_MS = 0.5;
const image = (w = 8, h = 8): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });
const face = image(FACE.w, FACE.h);

/** The whole-table view as a pose, `by` as far from the table's middle: all of it is
 *  drawn 1/`by` as large. */
const back = (by: number, slide = 0): CameraPose => {
  const middle = { x: 1258, y: 0, z: 818 };
  const { eye } = HOME;
  return { ...HOME, eye: {
    x: middle.x + (eye.x - middle.x) * by + slide, y: eye.y * by, z: middle.z + (eye.z - middle.z) * by,
  } };
};

function mount() {
  const clock = { now: 0 };
  const look = { held: false };
  /** What was made since it was last asked, in order: labels by their text, badges by theirs. */
  let made: { what: string; resolution: number }[] = [];
  const make = (what: string, resolution: number): void => {
    clock.now += RASTER_MS;
    made.push({ what, resolution });
  };
  const world = new World3D({
    bakeFelt: () => image(),
    labelTexture: (text: Text, resolution) => {
      make(text.text, resolution);
      return image(Math.ceil(text.text.length * 8 * resolution), Math.ceil(20 * resolution));
    },
    bake: (_, resolution) => {
      make('badge', resolution);
      return { texture: image(), rect: { x: FACE.w / 2 - 40, y: FACE.h / 2 - 20, w: 40, h: 20 } };
    },
    resolution: () => 1,
    upload: () => { clock.now += UPLOAD_MS; },
    now: () => clock.now,
    lookHeld: () => look.held,
  }, () => new View3D({ width: VP.w, height: VP.h }));
  const aim = (pose?: CameraPose): void => world.setCamera({ preset: PRESET, ...(pose && { pose }) }, VP);
  const taken = () => { const all = made; made = []; return all; };
  /** One frame; what it made. */
  const frame = (): string[] => { world.frame(FRAME); return taken().map(m => m.what); };
  /** The camera has just been moved: the frame that shows it, and those until it settles. */
  const settle = (): string[] => {
    const all: string[] = [];
    for (let ms = 0; ms < SETTLE_MS; ms += FRAME) all.push(...frame());
    return all;
  };
  const put = (labels: Record<string, Point>): void => world.setFurniture({
    shapes: [], placardShapes: [], placardLabels: [],
    labels: Object.entries(labels).map(([key, anchor]) => ({ key, text: key, style: { fontSize: 20 }, ax: 0.5, ay: 0.5, anchor })),
  });
  const card = (key: string, x: number, pt: string, over: Partial<CardPose> = {}): void => {
    const chrome: CardChrome = { counters: [], tapped: false, faceDown: false, pt };
    world.putCard(key, {
      x, y: 700, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 },
      texture: face, tint: 0xffffff, alpha: 1, fade: 1, flash: 0, chrome, ...over,
    });
  };
  return { world, look, aim, frame, settle, put, card, taken };
}

/** Ten labels in a row, the first in the middle of the table and each farther from it. */
const TEN = Array.from({ length: 10 }, (_, i) => `L${i}`);
const row = Object.fromEntries(TEN.map((key, i) =>
  [key, { x: 1258 + (i % 2 === 0 ? 1 : -1) * (Math.ceil(i / 2) * 100 - (i % 2 === 0 ? 0 : 10)), y: 818 }]));

/** Ten labels sharp at `from`, and the camera just moved to where they no longer are. */
function moved({ from, to }: { from: CameraPose; to?: CameraPose } = { from: back(2), to: back(1) }) {
  const t = mount();
  t.aim(from);
  t.put(row);
  for (let i = 0; i < 20; i++) t.frame();
  t.aim(to);
  return t;
}

describe('text at a pose', () => {
  it('is made sharp a few images a frame once the camera has settled, from the middle of the screen out', () => {
    expect([SETTLE_MS, RASTER_BUDGET_MS]).toEqual([120, 3]);
    const t = moved();
    expect(t.settle()).toEqual([]);
    const frames = Array.from({ length: 6 }, () => t.frame());
    expect(frames.map(f => f.length)).toEqual([2, 2, 2, 2, 2, 0]);
    expect(frames.flat()).toEqual(TEN);
  });

  it('starts over when the camera moves', () => {
    const t = moved();
    t.settle();
    expect(t.frame()).toHaveLength(2);
    t.aim(back(1, 5));
    expect(t.settle()).toEqual([]);
    // The first two are still sharp enough: the move was a small one.
    expect([t.frame(), t.frame(), t.frame(), t.frame(), t.frame()].map(f => f.length)).toEqual([2, 2, 2, 2, 0]);
  });

  it('waits while the look is held, and no longer than that', () => {
    const t = moved();
    t.look.held = true;
    for (let i = 0; i < 20; i++) expect(t.frame()).toEqual([]);
    t.look.held = false;
    expect(t.frame()).toEqual(['L0', 'L1']);
    t.look.held = true;
    expect(t.frame()).toEqual([]);
    t.look.held = false;
    expect(t.frame()).toEqual(['L2', 'L3']);
  });

  it('is left alone where the window does not show it', () => {
    const t = mount();
    t.aim(back(2));
    t.put({ here: { x: 1258, y: 818 }, there: { x: 60, y: 818 } });
    t.card('there', 60, '1/1');
    t.frame();
    t.aim(back(0.3));
    t.card('there', 60, '1/1');
    expect(t.world.toScreen({ x: 160, y: 818 }).x).toBeLessThan(0);
    t.settle();
    t.taken();
    expect(Array.from({ length: 5 }, () => t.frame()).flat()).toEqual(['here']);
  });

  it('is left alone while its size is nearly the same', () => {
    const t = moved({ from: back(1), to: back(1.03) });
    for (let i = 0; i < 20; i++) expect(t.frame()).toEqual([]);
    t.aim(back(1.08));
    t.settle();
    expect(t.frame()).toHaveLength(2);
  });

  it('is never made finer than the cap, on a card neither', () => {
    const t = mount();
    const at = { x: 1258, y: 700 }, badge = { x: at.x + 50, y: at.y + 46 };
    t.aim(back(1));
    t.put({ label: badge });
    t.card('a', at.x, '1/1');
    t.frame();
    t.taken();
    t.aim({ ...HOME, eye: { x: badge.x, y: 30, z: badge.y + 60 }, pitch: -0.5, yaw: 0 });
    t.card('a', at.x, '1/1');
    expect(t.world.scaleAt(at)).toBeGreaterThan(3 * RASTER_MAX_RATIO * t.world.presetScaleAt(at));
    t.settle();
    for (let i = 0; i < 5; i++) t.world.frame(FRAME);
    const made = t.taken();
    const finest = (what: string): number => Math.max(...made.filter(m => m.what === what).map(m => m.resolution));
    expect(finest('label')).toBeCloseTo(2 * RASTER_MAX_RATIO * t.world.presetScaleAt(badge), 9);   // drawn twice as fine as shown
    expect(finest('badge')).toBeCloseTo(0.5 * RASTER_MAX_RATIO * t.world.presetScaleAt(at), 3);
  });

  it('on cards takes turns with the labels', () => {
    const t = mount();
    const put = (): void => { t.card('near', 1258, '1/1'); t.card('far', 1800, '2/2'); };
    t.aim(back(2));
    t.put({ near: { x: 1300, y: 760 }, far: { x: 2000, y: 760 } });
    put();
    t.frame();
    t.aim(back(1));
    put();
    t.settle();
    t.taken();
    expect([t.frame(), t.frame(), t.frame()]).toEqual([['near', 'badge'], ['badge', 'far'], []]);
  });

  it('on a card that comes to rest after the camera is made sharp then, on a moving one not', () => {
    const t = mount();
    t.aim(back(1));
    t.card('a', 1258, '1/1');
    t.settle();
    for (let i = 0; i < 5; i++) t.frame();
    for (let i = 1; i <= 4; i++) {
      t.card('a', 1258, '1/1', { scale: 0.5 + i / 10 });
      expect(t.frame()).toEqual([]);
    }
    expect([t.frame(), t.frame()]).toEqual([['badge'], []]);
  });

  it('forgets what has gone from the table', () => {
    const t = moved();
    t.card('a', 1258, '1/1');
    t.settle();
    t.frame();
    t.world.removeCard('a');
    t.put({ L9: row['L9']! });
    expect([t.frame(), t.frame()]).toEqual([['L9'], []]);
  });
});

it('text at a preset is all made sharp in the first still frame, whatever the time', () => {
  const t = moved({ from: back(2) });
  t.look.held = true;
  expect(t.frame()).toEqual([]);        // the frame that shows the move
  expect(t.frame()).toEqual(TEN);
  expect(t.frame()).toEqual([]);
});
