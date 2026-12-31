// When the 3D table draws its text again for the size it has on the screen: within a budget,
// frame by frame, from the first frame the camera stands still at a preset, or once it has
// settled at a pose. The clock is the test's: each image made moves it on, by 2 ms unless
// the test says otherwise, and nothing else does.

import { View3D, type FlatMaterial, type Mesh3D } from '@pixi/3d';
import { Container, Text, Texture, TextureSource } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import { camera, TABLE_VIEW } from '../src/camera/camera';
import { poseOf, type CameraPose } from '../src/camera/pose';
import { LYING } from '../src/camera/stance';
import type { Point, Size } from '../src/layout/types';
import { MIDDLE } from '../src/layout/world';
import type { CardChrome, CardPose } from '../src/render/card-pose';
import { rasterStep } from '../src/render/world3d/cards';
import { RASTER_MAX_RATIO } from '../src/render/world3d/surfaces';
import { RASTER_BUDGET_MS, SETTLE_MS, World3D } from '../src/render/world3d/World3D';
import { standInCanvas } from './scene-harness';

standInCanvas();

const VP: Size = { w: 1600, h: 900 };
const FACE: Size = { w: 200, h: 184 };
const PRESET = camera(TABLE_VIEW, VP);
const HOME = poseOf(PRESET, VP);
/** The row the cards lie in. */
const CARDS_Y = MIDDLE.y - 118;
const FRAME = 20;                       // ms, so 6 of them settle the camera
const image = (w = 8, h = 8): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });
const face = image(FACE.w, FACE.h);

/** The whole-table view as a pose, `by` as far from the table's middle: all of it is
 *  drawn 1/`by` as large. */
const back = (by: number, slide = 0): CameraPose => {
  const middle = { x: MIDDLE.x, y: 0, z: MIDDLE.y };
  const { eye } = HOME;
  return { ...HOME, eye: {
    x: middle.x + (eye.x - middle.x) * by + slide, y: eye.y * by, z: middle.z + (eye.z - middle.z) * by,
  } };
};

/** What a badge says. */
const wordsOf = (node: Container): string =>
  (node instanceof Text ? node.text : node.children.map(c => wordsOf(c as Container)).join(''));

function mount(rasterMs = 2) {
  const clock = { now: 0 };
  const look = { held: false }, ratio = { now: 1 };
  /** What was made since it was last asked, in order: labels by their text, badges by theirs. */
  let made: { what: string; resolution: number }[] = [];
  /** Every image of a text ever made, and how often it was freed. */
  const images = new Map<Texture, { says: string; freed: number }>();
  const make = (what: string, says: string, resolution: number, texture: Texture): Texture => {
    clock.now += rasterMs;
    made.push({ what, resolution });
    const entry = { says, freed: 0 };
    images.set(texture, entry);
    const destroy = texture.destroy.bind(texture);
    vi.spyOn(texture, 'destroy').mockImplementation(all => { entry.freed += 1; destroy(all); });
    return texture;
  };
  const view3d = new View3D({ width: VP.w, height: VP.h });
  const world = new World3D({
    bakeFelt: () => image(),
    roomImages: () => ({ floor: image(), wall: image() }),
    labelTexture: (text: Text, resolution) => make(text.text, text.text, resolution,
      image(Math.ceil(text.text.length * 8 * resolution), Math.ceil(20 * resolution))),
    bake: (target, resolution) => ({
      texture: make('badge', wordsOf(target), resolution, image()),
      rect: { x: FACE.w / 2 - 40, y: FACE.h / 2 - 20, w: 40, h: 20 },
    }),
    resolution: () => ratio.now,
    now: () => clock.now,
    lookHeld: () => look.held,
  }, () => view3d);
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
    const chrome: CardChrome = { counters: false, tapped: false, faceDown: false, pt };
    world.putCard(key, {
      x, y: CARDS_Y, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 }, ...LYING, layer: 0,
      texture: face, tint: 0xffffff, alpha: 1, fade: 1, flash: 0, chrome, ...over,
    });
  };
  /** The texts on the table now. An image on it must be alive, and none is freed twice. */
  const says = (): string[] => {
    const shown = (view3d.root.children as unknown as Mesh3D[]).filter(c => 'renderOrder' in c && c.visible)
      .flatMap(m => images.get((m.material as FlatMaterial).textures.baseColor as Texture) ?? []);
    for (const { freed } of shown) expect(freed).toBe(0);
    for (const { freed } of images.values()) expect(freed).toBeLessThanOrEqual(1);
    return shown.map(i => i.says).sort();
  };
  return { world, look, ratio, aim, frame, settle, put, card, taken, says };
}

/** Ten labels in a row, the first in the middle of the table and each farther from it. */
const TEN = Array.from({ length: 10 }, (_, i) => `L${i}`);
const row = Object.fromEntries(TEN.map((key, i) =>
  [key, { x: MIDDLE.x + (i % 2 === 0 ? 1 : -1) * (Math.ceil(i / 2) * 100 - (i % 2 === 0 ? 0 : 10)), y: MIDDLE.y }]));

/** Ten labels sharp at `from`, and the camera just moved to where they no longer are. */
function moved({ from, to }: { from: CameraPose; to?: CameraPose } = { from: back(2), to: back(1) }, rasterMs?: number) {
  const t = mount(rasterMs);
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

  it('is made sharp one image a frame when each takes longer than the budget', () => {
    const t = moved(undefined, 5);
    expect(t.settle()).toEqual([]);
    expect(Array.from({ length: 11 }, () => t.frame())).toEqual([...TEN.map(key => [key]), []]);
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
    t.put({ here: MIDDLE, there: { x: 60, y: MIDDLE.y } });
    t.card('there', 60, '1/1');
    t.frame();
    t.aim(back(0.3));
    t.card('there', 60, '1/1');
    expect(t.world.toScreen({ x: 160, y: MIDDLE.y }).x).toBeLessThan(0);
    t.taken();
    expect(t.settle()).toEqual([]);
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
    const at = { x: MIDDLE.x, y: CARDS_Y }, badge = { x: at.x + 50, y: at.y + 46 };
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
    expect(finest('badge')).toBe(rasterStep(2 * 0.5 * RASTER_MAX_RATIO * t.world.presetScaleAt(at)));   // so is a badge, in steps
  });

  it('on cards takes turns with the labels', () => {
    const t = mount();
    const put = (): void => { t.card('near', MIDDLE.x, '1/1'); t.card('far', MIDDLE.x + 542, '2/2'); };
    t.aim(back(2));
    t.put({ near: { x: MIDDLE.x + 42, y: MIDDLE.y - 58 }, far: { x: MIDDLE.x + 742, y: MIDDLE.y - 58 } });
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
    t.card('a', MIDDLE.x, '1/1');
    t.settle();
    for (let i = 0; i < 5; i++) t.frame();
    for (let i = 1; i <= 4; i++) {
      t.card('a', MIDDLE.x, '1/1', { scale: 0.5 + i / 10 });
      expect(t.frame()).toEqual([]);
    }
    expect([t.frame(), t.frame()]).toEqual([['badge'], []]);
  });

  it('forgets what has gone from the table', () => {
    const t = moved();
    t.card('a', MIDDLE.x, '1/1');
    t.settle();
    t.frame();
    t.world.removeCard('a');
    t.put({ L9: row['L9']! });
    expect([t.frame(), t.frame()]).toEqual([['L9'], []]);
  });
});

describe('a value that changes at a pose', () => {
  const at = MIDDLE;
  /** A label and a card's P/T among the ten, all made for another size. */
  const start = () => {
    const t = mount();
    const put = (life: string, pt: string): void => {
      t.put({ ...row, [life]: at });
      t.card('a', MIDDLE.x, pt);
    };
    t.aim(back(2));
    put('40', '1/1');
    for (let i = 0; i < 20; i++) t.frame();
    t.aim(back(1));
    put('40', '1/1');
    return { ...t, put };
  };
  type Started = ReturnType<typeof start>;
  const states: [string, (t: Started) => void][] = [
    ['before the camera has settled', t => { t.frame(); t.frame(); }],
    ['while the look is held', t => { t.look.held = true; for (let i = 0; i < 10; i++) t.frame(); }],
    ['while others wait for their turn', t => { t.settle(); expect(t.frame()).toHaveLength(2); }],
  ];

  it.each(states)('is shown at once: %s', (_, reach) => {
    const t = start();
    reach(t);
    expect(t.says()).toEqual(['1/1', '40', ...TEN]);
    t.put('39', '2/2');
    t.world.frame(0);
    expect(t.says()).toEqual(['2/2', '39', ...TEN]);
    t.frame();
    expect(t.says()).toEqual(['2/2', '39', ...TEN]);
    t.look.held = false;
    for (let i = 0; i < 20; i++) t.frame();
    expect(t.says()).toEqual(['2/2', '39', ...TEN]);
    expect(t.world.sharpening).toBe(false);
  });
});

describe('text at a preset', () => {
  it('is made sharp a few images a frame from the first still one, whether or not the look is held', () => {
    const t = moved({ from: back(2) });
    t.look.held = true;
    expect(t.frame()).toEqual([]);        // the frame that shows the move
    const frames = Array.from({ length: 6 }, () => t.frame());
    expect(frames.map(f => f.length)).toEqual([2, 2, 2, 2, 2, 0]);
    expect(frames.flat()).toEqual(TEN);
  });

  it('is made again a few images a frame for a new pixel ratio, on cards too', () => {
    const t = mount();
    t.aim();
    for (let i = 0; i < 6; i++) t.card(`c${i}`, 800 + 150 * i, `${i}/9`);
    for (let i = 0; i < 6; i++) t.frame();
    t.ratio.now = 2;
    expect(Array.from({ length: 4 }, () => t.frame().length)).toEqual([2, 2, 2, 0]);
  });

  it('is made for exactly its size, however near the one it has, and off the screen too', () => {
    const t = mount();
    const near = { ...PRESET, scale: PRESET.scale * 1.01 };
    t.aim();
    t.put({ here: MIDDLE, there: { x: 60, y: MIDDLE.y } });
    t.card('there', 60, '1/1');
    for (let i = 0; i < 5; i++) t.world.frame(FRAME);
    const badgeOf = (made: { what: string; resolution: number }[]) => made.find(m => m.what === 'badge')?.resolution;
    let badge = badgeOf(t.taken());
    for (const preset of [near, { ...near, x: near.x - 1500 }, { ...PRESET, x: PRESET.x - 1500 }]) {
      t.world.setCamera({ preset }, VP);
      t.card('there', 60, '1/1');
      for (let i = 0; i < 5; i++) t.world.frame(FRAME);
      const made = t.taken();
      if (preset.scale === near.scale && preset.x !== near.x) { expect(made).toEqual([]); continue; }
      const finest = (what: string): number | undefined => made.find(m => m.what === what)?.resolution;
      expect(finest('here')).toBe(2 * t.world.scaleAt(MIDDLE));
      expect(finest('there')).toBe(2 * t.world.scaleAt({ x: 60, y: MIDDLE.y }));
      badge = badgeOf(made) ?? badge;   // its sizes come in steps
      expect(badge).toBe(rasterStep(2 * 0.5 * t.world.scaleAt({ x: 60, y: CARDS_Y })));
    }
  });
});

describe('the world says it is making text sharp', () => {
  it('until the last image is made', () => {
    const t = moved();
    for (let ms = 0; ms < SETTLE_MS; ms += FRAME) { t.frame(); expect(t.world.sharpening).toBe(true); }
    const left = Array.from({ length: 5 }, () => { t.frame(); return t.world.sharpening; });
    expect(left).toEqual([true, true, true, true, false]);
    t.aim(back(1.5));
    expect(t.world.sharpening).toBe(true);
  });

  it('at a preset, and for a card that is still moving', () => {
    const t = moved({ from: back(2) });
    expect(t.world.sharpening).toBe(true);
    for (let i = 0; i < 6; i++) t.frame();
    expect(t.world.sharpening).toBe(false);
    t.card('a', MIDDLE.x, '1/1');
    t.frame();
    expect(t.world.sharpening).toBe(true);
    t.frame();
    expect(t.world.sharpening).toBe(false);
  });
});
