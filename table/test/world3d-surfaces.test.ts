// The 3D world renderer without a GPU: where its flat pieces lie, that its camera puts
// them where each view shows them, its card bookkeeping, and what it answers when it
// cannot start. What it looks like is checked in a browser (scripts/shoot.mjs).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { View3D, type FlatMaterial, type Mesh3D } from '@pixi/3d';
import { RendererType, Text, Texture, TextureSource, type Renderer } from 'pixi.js';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { LYING } from '../src/camera/stance';
import type { Point, Size } from '../src/layout/types';
import { WORLD } from '../src/layout/world';
import type { CardPose } from '../src/render/card-pose';
import { SHAKE_MAX } from '../src/render/ScreenEffects';
import { startWorld3D } from '../src/render/world3d/load';
import { labelRect, ORDER, shapeTransform, strokeStrips } from '../src/render/world3d/surfaces';
import { World3D } from '../src/render/world3d/World3D';
import type { FurnitureModel } from '../src/scene/furniture';
import { FROZEN, lyingCorners, seenFrom } from './frozen-view';
import { standInCanvas } from './scene-harness';

// `startWorld3D` paints both itself, which needs a canvas, and fetches the furniture.
vi.mock('../src/render/world/felt', () => ({ bakeFelt: () => image() }));
vi.mock('../src/render/world3d/room', async original => ({
  ...await original<typeof import('../src/render/world3d/room')>(),
  bakeRoomImages: () => ({ floor: image(), wall: image() }),
}));
vi.mock('../src/render/world3d/room-models', async original => ({
  ...await original<typeof import('../src/render/world3d/room-models')>(), modelFiles: undefined,
}));

standInCanvas();
afterEach(() => { vi.restoreAllMocks(); });

const VP: Size = { w: 1600, h: 900 };
const image = (w = 200, h = 280): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });

const pose = (over: Partial<CardPose> = {}): CardPose => ({
  x: 600, y: 700, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 }, ...LYING, layer: 0,
  texture: image(), tint: 0xffffff, alpha: 1, fade: 1, flash: 0,
  chrome: { counters: false, tapped: false, faceDown: false }, ...over,
});

function mount() {
  const view3d = new View3D({ width: VP.w, height: VP.h });
  const felt = image(WORLD.w, WORLD.h);
  const bakeFelt = vi.fn(() => felt);
  const labels: { text: string; texture: Texture }[] = [];
  const world = new World3D({
    bakeFelt,
    roomImages: () => ({ floor: image(), wall: image() }),
    labelTexture: (text: Text) => {
      const texture = image(text.text.length * 8, 10);
      labels.push({ text: text.text, texture });
      return texture;
    },
    bake: () => ({ texture: image(8, 8), rect: { x: -4, y: -4, w: 8, h: 8 } }),
    resolution: () => 1, now: () => 0, lookHeld: () => false,
  }, () => view3d);
  world.setCamera({ preset: camera(TABLE_VIEW, VP) }, VP);
  /** What is drawn, bottom to top. */
  const drawn = (): Mesh3D[] => (view3d.root.children as unknown as Mesh3D[])
    .filter(c => 'renderOrder' in c && c.visible)
    .sort((a, b) => a.renderOrder - b.renderOrder);
  return { world, view3d, felt, bakeFelt, labels, drawn };
}

const plate = { x: 100, y: 200, w: 300, h: 50 };
const label = (key: string, text: string, over = {}) => ({
  key, text, style: { fontFamily: 'serif', fontSize: 20 }, ax: 0, ay: 0.5, anchor: { x: 120, y: 225 }, ...over,
});
const model = (over: Partial<FurnitureModel> = {}): FurnitureModel =>
  ({ shapes: [], labels: [], placardShapes: [], placardLabels: [], ...over });

describe('shapeTransform', () => {
  it('centers a shape on its rect, table y running toward the viewer', () => {
    expect(shapeTransform({ rect: plate })).toEqual({ x: 250, z: 225, w: 300, d: 50, renderOrder: ORDER.furniture });
  });
});

describe('ORDER', () => {
  it('has the felt under the furniture, the cards over it and the placards over 500 cards', () => {
    expect(ORDER.felt).toBeLessThan(ORDER.furniture);
    expect(ORDER.furniture).toBeLessThan(ORDER.cards);
    expect(ORDER.placards).toBeGreaterThan(ORDER.cards + 500);
  });
});

describe('strokeStrips', () => {
  it('runs along the edge, half in and half out, and never covers a point twice', () => {
    const strips = strokeStrips(plate, 4);
    const inside = (p: Point): number =>
      strips.filter(r => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h).length;
    for (const p of [{ x: 99, y: 199 }, { x: 401, y: 251 }, { x: 250, y: 199 }, { x: 250, y: 201 }, { x: 101, y: 225 }, { x: 399, y: 225 }]) {
      expect(inside(p), JSON.stringify(p)).toBe(1);
    }
    for (const p of [{ x: 97, y: 225 }, { x: 103, y: 225 }, { x: 250, y: 225 }]) expect(inside(p)).toBe(0);
  });
});

describe('labelRect', () => {
  it('puts the text\'s own origin on its anchor, the image\'s padding outside it', () => {
    const size = { w: 86, h: 26 };   // 80×20 of text with 3 of padding all round
    const at = { x: 500, y: 300 };
    expect(labelRect(at, { x: 0, y: 0 }, size, 3)).toEqual({ x: 497, y: 297, ...size });
    expect(labelRect(at, { x: 0.5, y: 0.5 }, size, 3)).toEqual({ x: 457, y: 287, ...size });
    expect(labelRect(at, { x: 1, y: 1 }, size, 3)).toEqual({ x: 417, y: 277, ...size });
  });
});

describe('World3D', () => {
  const views = [TABLE_VIEW, ...[0, 1, 2, 3].map(seatView)].map(v => camera(v, VP));

  it.each(views.map((p, i) => [i, p] as const))('draws the table where the view shows it at preset %i', (i, preset) => {
    const { world, view3d, felt, drawn } = mount();
    const seen = seenFrom(FROZEN['1600x900'][i]!);
    world.setFurniture(model());
    world.setCamera({ preset }, VP);
    world.frame(0);
    for (const p of [{ x: 0, y: 0 }, { x: WORLD.w, y: 0 }, { x: WORLD.w, y: WORLD.h }, { x: 0, y: WORLD.h }, { x: 700, y: 900 }]) {
      const want = seen.toScreen(p);
      const got = view3d.worldToScreen({ x: p.x, y: 0, z: p.y })!;
      expect(Math.hypot(got.x - want.x, got.y - want.y)).toBeLessThan(0.5);
      const said = world.toScreen(p);
      expect(said.x).toBeCloseTo(want.x, 6);
      expect(said.y).toBeCloseTo(want.y, 6);
      expect(world.scaleAt(p)).toBeCloseTo(seen.scaleAt(p), 9);
    }
    const [mesh] = drawn();
    expect((mesh!.material as FlatMaterial).textures.baseColor).toBe(felt);
    for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
      const want = seen.toScreen({ x: x * WORLD.w, y: y * WORLD.h });
      const got = view3d.worldToScreen(mesh!.toGlobal({ x: x - 0.5, y: 0.5 - y, z: 0 }))!;
      expect(Math.hypot(got.x - want.x, got.y - want.y)).toBeLessThan(0.5);
    }
  });

  it('draws past every edge of the screen as far as a shake can move it in', () => {
    const { world, view3d } = mount();
    for (const { w, h } of [VP, { w: 900, h: 700 }]) {
      world.setCamera({ preset: camera(TABLE_VIEW, { w, h }) }, { w, h });
      world.frame(0);
      const { x, y } = view3d.position;
      expect(Math.max(x, y)).toBeLessThanOrEqual(-SHAKE_MAX);
      expect(x + view3d.width).toBeGreaterThanOrEqual(w + SHAKE_MAX);
      expect(y + view3d.height).toBeGreaterThanOrEqual(h + SHAKE_MAX);
    }
  });

  it('lays the felt, then the furniture, then the placards', () => {
    const { world, drawn } = mount();
    const fill = (color: number) => ({ color, alpha: 1 });
    world.setFurniture(model({
      shapes: [{ rect: plate, fill: fill(1), stroke: { width: 2, color: 2, alpha: 1 } }, { rect: plate, fill: fill(3) }],
      labels: [label('name', 'Ann')],
      placardShapes: [{ rect: plate, fill: fill(4) }],
      placardLabels: [label('life', '40')],
    }));
    world.frame(0);
    const meshes = drawn();
    expect(meshes.map(m => m.material.baseColor)).toEqual(
      [0xffffff, 1, 2, 2, 2, 2, 3, 0xffffff, 4, 0xffffff]);
    expect(meshes[0]!.renderOrder).toBe(ORDER.felt);
    expect(meshes[7]!.renderOrder).toBeLessThan(ORDER.cards);
    expect(meshes.map(m => m.material.state.depthTest)).toEqual(Array(10).fill(true));
  });

  it('turns a leaning outline about its middle', () => {
    const { world, drawn } = mount();
    const outline = { rect: plate, stroke: { width: 2, color: 2, alpha: 1 } };
    const lean = 0.5;
    world.setFurniture(model({ shapes: [outline, { ...outline, lean }] }));
    world.frame(0);
    const strips = drawn().slice(1);
    expect(strips).toHaveLength(8);
    const about = { x: plate.x + plate.w / 2, y: plate.y + plate.h / 2 };
    for (let i = 0; i < 4; i++) {
      const flat = strips[i]!, leant = strips[i + 4]!;
      const dx = flat.position.x - about.x, dy = flat.position.z - about.y;
      expect(leant.position.x).toBeCloseTo(about.x + dx * Math.cos(lean) - dy * Math.sin(lean), 6);
      expect(leant.position.z).toBeCloseTo(about.y + dx * Math.sin(lean) + dy * Math.cos(lean), 6);
      // Its own axis goes the same way round: clockwise, as x goes toward y.
      const [from, to] = [-1, 1].map(end => leant.toGlobal({ x: end / 2, y: 0, z: 0 }));
      const along = { x: to!.x - from!.x, y: to!.z - from!.z }, length = Math.hypot(along.x, along.y);
      expect(along.x / length).toBeCloseTo(Math.cos(lean), 3);
      expect(along.y / length).toBeCloseTo(Math.sin(lean), 3);
    }
    world.setFurniture(model({ shapes: [outline] }));     // a tile used again lies straight
    world.frame(0);
    expect(drawn().slice(1).every(m => m.rotation.z === 0)).toBe(true);
  });

  it('bakes the felt once, whatever is drawn after', () => {
    const { world, bakeFelt, felt, drawn } = mount();
    for (const [i, preset] of views.entries()) {
      world.setFurniture(model({ shapes: [{ rect: plate, fill: { color: i, alpha: 1 } }] }));
      world.setCamera({ preset }, VP);
      world.frame(16);
    }
    expect(bakeFelt).toHaveBeenCalledTimes(1);
    expect(drawn().filter(m => (m.material as FlatMaterial).textures.baseColor === felt)).toHaveLength(1);
  });

  it('draws a still table once, and again for a new camera or furniture', () => {
    const { world, view3d, drawn } = mount();
    const furniture = model({ shapes: [{ rect: plate, fill: { color: 1, alpha: 1 } }] });
    world.setFurniture(furniture);
    world.frame(16);
    const aim = vi.spyOn(view3d, 'setSize');
    /** Whether the next frame puts a moved tile back, and aims the camera. */
    const redraws = (): [boolean, boolean] => {
      const tile = drawn()[1]!;
      tile.position.x = -1;
      aim.mockClear();
      world.frame(16);
      return [tile.position.x !== -1, aim.mock.calls.length > 0];
    };
    expect(redraws()).toEqual([false, false]);
    world.setCamera({ preset: camera(TABLE_VIEW, VP) }, { ...VP });   // the one it has
    expect(redraws()).toEqual([false, false]);
    world.setCamera({ preset: views[1]! }, VP);
    expect(redraws()).toEqual([true, true]);
    expect(redraws()).toEqual([false, false]);
    world.setFurniture(furniture);
    expect(redraws()).toEqual([true, true]);
  });

  it('draws only what the last furniture named', () => {
    const { world, drawn, labels } = mount();
    const shape = { rect: plate, fill: { color: 1, alpha: 1 } };
    world.setFurniture(model({ shapes: [shape, shape], labels: [label('a', 'Ann'), label('b', 'Bo')] }));
    world.frame(0);
    expect(drawn()).toHaveLength(5);   // the felt, two shapes, two labels
    world.setFurniture(model({ shapes: [shape], labels: [label('a', 'Ann')] }));
    world.frame(0);
    expect(drawn()).toHaveLength(3);
    expect(labels.map(l => l.text)).toEqual(['Ann', 'Bo']);   // Ann is not rastered again
    expect(labels.map(l => l.texture.destroyed)).toEqual([false, true]);
  });

  it('rasters a label again when its text changes, and frees the old image', () => {
    const { world, drawn, labels } = mount();
    const life = (text: string): void => {
      world.setFurniture(model({ placardLabels: [label('life', text)] }));
      world.frame(0);
    };
    life('40');
    life('39');
    expect(labels.map(l => l.text)).toEqual(['40', '39']);
    expect(labels.map(l => l.texture.destroyed)).toEqual([true, false]);
    const meshes = drawn();
    expect(meshes).toHaveLength(2);   // the felt and the one label
    expect((meshes[1]!.material as FlatMaterial).textures.baseColor).toBe(labels[1]!.texture);
  });

  it('rasters a label with a maxWidth shortened to fit', () => {
    const { world, labels } = mount();
    world.setFurniture(model({ labels: [label('who', 'Muldrotha, the Gravetide', { maxWidth: 80 })] }));
    world.frame(0);
    expect(labels.map(l => l.text)).toEqual(['Muldrotha']);
  });

  it('answers for the cards on it by where they lie and their order', () => {
    const { world } = mount();
    const table = seenFrom(FROZEN['1600x900'][0]);
    const cards = { under: pose(), top: pose({ x: 640 }), late: pose({ x: 620, rotation: 0.3, lift: 20 }) };
    world.setCardOrder(['under', 'late', 'top']);
    for (const [key, card] of Object.entries(cards)) world.putCard(key, card);
    for (const [key, card] of Object.entries(cards)) {
      const quad = world.cardQuad(key)!;
      expect(quad).toHaveLength(4);
      lyingCorners(card).map(table.toScreen).forEach((want, i) => {
        expect(quad[i]!.x).toBeCloseTo(want.x, 6);
        expect(quad[i]!.y).toBeCloseTo(want.y, 6);
      });
    }
    expect(world.cardQuad('none')).toBeUndefined();
    /** What is found along a line across all three, at no card's very edge. */
    const across = (): string[] => Array.from({ length: 13 }, (_, i) => 542 + 15 * i).map(x => {
      const hit = world.pick(table.toScreen({ x, y: 700 }));
      if (hit?.kind === 'card') return hit.key;
      expect(hit?.kind).toBe('felt');
      const { at } = hit as { at: Point };
      expect(at.x).toBeCloseTo(x, 6);
      expect(at.y).toBeCloseTo(700, 6);
      return '-';
    });
    const row = (...runs: [number, string][]): string[] => runs.flatMap(([n, key]) => Array<string>(n).fill(key));
    // `under` is at 550–650, `late` at 562–666 and `top` at 590–690.
    expect(across()).toEqual(row([1, '-'], [1, 'under'], [2, 'late'], [6, 'top'], [3, '-']));
    expect(world.pick({ x: -50, y: 0 })).toBeUndefined();
    world.setCardOrder(['top', 'under']);   // one it does not name goes under the rest
    expect(across()).toEqual(row([1, '-'], [7, 'under'], [2, 'top'], [3, '-']));
    world.removeCard('top');
    expect(across()).toEqual(row([1, '-'], [7, 'under'], [1, 'late'], [4, '-']));
    expect([...world.texturesInUse()]).toHaveLength(2);
  });

  it('frees everything it made', () => {
    const { world, view3d, felt, labels } = mount();
    world.setFurniture(model({ shapes: [{ rect: plate, fill: { color: 1, alpha: 1 } }], labels: [label('a', 'Ann')] }));
    world.frame(0);
    world.destroy();
    expect([view3d.destroyed, world.view.destroyed, felt.destroyed, labels[0]!.texture.destroyed]).toEqual([true, true, true, true]);
  });
});

describe('startWorld3D', () => {
  const renderer = (webGLVersion: number): Renderer => ({
    type: RendererType.WEBGL, context: { webGLVersion }, resolution: 1, screen: { width: VP.w, height: VP.h },
    render: () => {}, gl: { NO_ERROR: 0, getError: () => 0 },
  }) as unknown as Renderer;

  it('makes the 3D world', async () => {
    expect(await startWorld3D(renderer(2))).toBeInstanceOf(World3D);
  });

  it('says it could not start, and warns once, when the view cannot be made', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await startWorld3D(renderer(2), undefined, () => { throw new Error('no 3D today'); })).toEqual({ failed: 'start' });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('says it is unsupported, and warns once, without WebGL 2', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await startWorld3D(renderer(1))).toEqual({ failed: 'unsupported' });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
