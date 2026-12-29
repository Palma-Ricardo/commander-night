// The cards of the 3D world renderer without a GPU: where each piece lies, what it is
// painted with and in what order, and when its pictures are made and freed. What it looks
// like is checked in a browser (scripts/shoot.mjs).

import { View3D, type FlatMaterial, type Mesh3D } from '@pixi/3d';
import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import type { Point, Size } from '../src/layout/types';
import { TAP_ANGLE } from '../src/layout/world';
import type { CardChrome, CardPose } from '../src/render/card-pose';
import { World2D } from '../src/render/world/World2D';
import { cardTransform3d, chromeAnchor, rasterStep } from '../src/render/world3d/cards';
import { ORDER } from '../src/render/world3d/surfaces';
import { World3D } from '../src/render/world3d/World3D';
import { standInCanvas } from './scene-harness';

standInCanvas();

const VP: Size = { w: 1600, h: 900 };
const FACE: Size = { w: 200, h: 184 };
const image = (w = FACE.w, h = FACE.h): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });
const bare: CardChrome = { counters: [], tapped: false, faceDown: false };

const pose = (over: Partial<CardPose> = {}): CardPose => ({
  x: 600, y: 700, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 },
  texture: image(), tint: 0xffffff, alpha: 1, fade: 1, flash: 0, chrome: bare, ...over,
});

function mount() {
  const view3d = new View3D({ width: VP.w, height: VP.h });
  const baked: { texture: Texture; resolution: number }[] = [];
  const ratio = { now: 1 };
  const world = new World3D({
    bakeFelt: () => image(),
    labelTexture: () => image(8, 8),
    // A 40×20 plate in the card's bottom right corner.
    bake: (_, resolution) => {
      const texture = image(8, 8);
      baked.push({ texture, resolution });
      return { texture, rect: { x: FACE.w / 2 - 40, y: FACE.h / 2 - 20, w: 40, h: 20 } };
    },
    resolution: () => ratio.now,
  }, () => view3d);
  world.setCamera(camera(TABLE_VIEW, VP), VP);
  /** What is drawn, bottom to top. */
  const drawn = () => (view3d.root.children as unknown as Mesh3D[])
    .filter(c => 'renderOrder' in c && c.visible)
    .sort((a, b) => a.renderOrder - b.renderOrder)
    .map(mesh => ({ mesh, order: mesh.renderOrder, material: mesh.material as FlatMaterial }));
  /** Where the 3D camera puts a corner of a tile (−1 or 1 on each axis, y up). */
  const corner = (mesh: Mesh3D, sx: number, sy: number): Point => {
    const p = mesh.toGlobal({ x: sx / 2, y: sy / 2, z: 0 });
    return view3d.worldToScreen(p)!;
  };
  return { world, view3d, baked, ratio, drawn, corner };
}

const near = (a: Point, b: Point, within = 0.5): void => {
  expect(Math.hypot(a.x - b.x, a.y - b.y), `${JSON.stringify(a)} is at ${JSON.stringify(b)}`).toBeLessThan(within);
};

describe('cardTransform3d', () => {
  it('turns the card by its rotation and its facing', () => {
    expect(cardTransform3d(pose({ rotation: TAP_ANGLE, facing: Math.PI })).yaw).toBe(TAP_ANGLE + Math.PI);
    expect(cardTransform3d(pose({ rotation: TAP_ANGLE })).yaw).toBe(TAP_ANGLE);
  });

  it('keeps the card on the felt, a lift sliding it away from me, sized by its texture', () => {
    expect(cardTransform3d(pose({ lift: 90, stretch: { x: 1.1, y: 0.9 } })))
      .toEqual({ x: 600, y: 0, z: 610, yaw: 0, sx: 200 * 0.5 * 1.1, sz: 184 * 0.5 * 0.9 });
  });
});

describe('chromeAnchor', () => {
  it.each([0, TAP_ANGLE])('is the same corner on the screen whichever way the card faces (turned %s)', rotation => {
    const near = chromeAnchor(pose({ rotation }), FACE);
    expect(chromeAnchor(pose({ rotation, facing: Math.PI }), FACE)).toEqual(near);
    expect(near.y).toBeGreaterThan(700);
  });

  it('is the bottom right of an upright card', () => {
    expect(chromeAnchor(pose({ lift: 10 }), FACE)).toEqual({ x: 650, y: 736 });
  });
});

describe('a card', () => {
  const poses: [string, Partial<CardPose>][] = [
    ['upright', {}], ['tapped', { rotation: TAP_ANGLE }], ['lifted and squashed', { lift: 40, stretch: { x: 1.1, y: 0.8 } }],
  ];

  it.each(poses)('is drawn on the 2D pixels, and picked there: %s', (_, over) => {
    const { world, drawn, corner } = mount();
    const flat = new World2D(() => Texture.WHITE);
    flat.setCamera(camera(TABLE_VIEW, VP), VP);
    world.frame(0);
    for (const facing of [0, Math.PI]) {
      const p = pose({ ...over, facing });
      world.putCard('a', p);
      flat.putCard('a', p);
      const quad = flat.cardQuad('a')!;
      expect(world.cardQuad('a')).toEqual(quad);
      const { mesh } = drawn()[0]!;
      // Its own top left, top right, bottom right, bottom left; half a turn swaps them.
      const own = [corner(mesh, -1, 1), corner(mesh, 1, 1), corner(mesh, 1, -1), corner(mesh, -1, -1)];
      own.forEach((c, i) => near(c, quad[(i + (facing === 0 ? 0 : 2)) % 4]!));
      const inside = world.toScreen({ x: p.x, y: p.y - p.lift });
      expect(world.pick(inside)).toEqual({ kind: 'card', key: 'a' });
    }
  });

  it('is tinted, and dimmed with its fade', () => {
    const { world, drawn } = mount();
    const texture = image();
    world.putCard('a', pose({ texture, tint: 0x8b8b8b, alpha: 0.5, fade: 0.5 }));
    const { material } = drawn()[0]!;
    expect([material.baseColor, material.alpha, material.textures.baseColor]).toEqual([0x8b8b8b, 0.25, texture]);
    const other = image();
    world.putCard('a', pose({ texture: other }));
    expect(material.textures.baseColor).toBe(other);
    expect([...world.texturesInUse()]).toEqual([other.source]);
  });

  it('has its glow and halo under the face, the flash and the badges over it', () => {
    const { world, drawn } = mount();
    const full = pose({
      alpha: 0.5, fade: 0.5, flash: 1, glow: { color: 0x111111, amount: 0.5 },
      highlight: { color: 0x222222, width: 1, pulse: 1, fill: 0.2 },
      chrome: { ...bare, pt: '2/2', counters: ['+1/+1'], tapped: true },
    });
    world.putCard('a', full);
    expect(drawn().map(d => [d.material.baseColor, d.material.alpha])).toEqual([
      [0x111111, 0.25], [0x222222, 0.5],                       // the fade is the face's alone
      [0xffffff, 0.25], [0xffffff, 0.35],
      [0xffffff, 0.25], [0xffffff, 0.25], [0xffffff, 0.25],    // P/T, counters, tap
    ]);
    world.putCard('a', pose());
    expect(drawn()).toHaveLength(1);
  });

  it('keeps its badge upright in the corner I see as the bottom right', () => {
    const { world, drawn, corner } = mount();
    world.frame(0);
    const at = (facing: number) => {
      const p = pose({ facing, chrome: { ...bare, pt: '2/2' } });
      world.putCard('a', p);
      const { mesh } = drawn()[1]!;
      near(corner(mesh, 1, -1), world.toScreen(chromeAnchor(p, FACE)));
      return [corner(mesh, -1, 1), corner(mesh, 1, 1), corner(mesh, -1, -1)];
    };
    const [tl, tr, bl] = at(0) as [Point, Point, Point];
    expect(at(Math.PI)).toEqual([tl, tr, bl]);
    // Square to the screen, at the size the 2D badge has: 40×20 at the card's scale.
    const scale = 0.5 * world.scaleAt({ x: 600, y: 700 });
    near(tr, { x: tl.x + 40 * scale, y: tl.y }, 0.01);
    near(bl, { x: tl.x, y: tl.y + 20 * scale }, 0.01);
  });
});

describe('the painter’s order', () => {
  it('is the scene’s, with every piece of a card over all of the card below', () => {
    const { world, drawn } = mount();
    const colors = { a: 0x0000aa, b: 0x0000bb, c: 0x0000cc };
    const put = (k: keyof typeof colors): void =>
      world.putCard(k, pose({ tint: colors[k], chrome: { ...bare, pt: '1/1' } }));
    const faces = (): number[] => drawn().map(d => d.material.baseColor as number);
    world.setCardOrder(['a', 'b', 'c']);
    put('c'); put('a'); put('b');
    const W = 0xffffff;
    expect(faces()).toEqual([0xaa, W, 0xbb, W, 0xcc, W]);
    world.setCardOrder(['c', 'a', 'b']);
    expect(faces()).toEqual([0xcc, W, 0xaa, W, 0xbb, W]);
    world.removeCard('c');
    put('c');   // not in the order any more: on top
    expect(faces()).toEqual([0xaa, W, 0xbb, W, 0xcc, W]);
    expect(new Set(drawn().map(d => d.order)).size).toBe(6);
  });

  it('keeps 500 full cards between the furniture and the placards', () => {
    const { world, drawn } = mount();
    const keys = Array.from({ length: 500 }, (_, i) => `k${i}`);
    world.setCardOrder(keys);
    const chrome = { ...bare, pt: '1/1', counters: ['1'], tapped: true };
    for (const k of [keys[0]!, keys[499]!]) world.putCard(k, pose({ chrome }));
    const orders = drawn().map(d => d.order);
    expect(Math.min(...orders)).toBeGreaterThanOrEqual(ORDER.cards);
    expect(Math.max(...orders)).toBeLessThan(ORDER.placards);
  });
});

describe('a badge’s picture', () => {
  const chrome = { ...bare, pt: '1/1' };

  it('is shared by cards that show the same, and freed with the last of them', () => {
    const { world, baked } = mount();
    world.putCard('a', pose({ chrome }));
    world.putCard('b', pose({ chrome: { ...chrome } }));
    expect(baked).toHaveLength(1);
    world.removeCard('a');
    expect(baked[0]!.texture.destroyed).toBe(false);
    world.putCard('b', pose({ chrome: { ...chrome, pt: '2/2' } }));
    expect(baked.map(b => b.texture.destroyed)).toEqual([true, false]);
    world.destroy();
    expect(baked[1]!.texture.destroyed).toBe(true);
  });

  it('is made again once the camera rests, not while it moves', () => {
    const { world, baked } = mount();
    const p = pose({ chrome });
    /** One tick of the scene, the camera at `scale` times the whole-table view. */
    const tick = (scale: number, put: boolean): void => {
      const preset = camera(TABLE_VIEW, VP);
      world.setCamera({ ...preset, scale: preset.scale * scale }, VP);
      world.frame(16);
      if (put) world.putCard('a', p);
    };
    tick(1, true);
    for (const s of [1.5, 2, 3]) tick(s, true);
    expect(baked).toHaveLength(1);
    tick(3, false);
    tick(3, false);
    tick(3, false);
    expect(baked).toHaveLength(2);
    expect(baked[1]!.resolution).toBeCloseTo(0.5 * world.scaleAt({ x: 600, y: 700 }), 3);
    expect(baked[0]!.texture.destroyed).toBe(true);
  });

  it('is made again for a new pixel ratio', () => {
    const { world, baked, ratio } = mount();
    world.putCard('a', pose({ chrome }));
    for (let i = 0; i < 4; i++) world.frame(16);
    expect(baked).toHaveLength(2);   // in passing, then at rest
    ratio.now = 2;
    world.frame(16);
    expect(baked).toHaveLength(3);
    expect(baked[2]!.resolution / baked[1]!.resolution).toBeCloseTo(2, 2);
  });

  it('is drawn pixel for pixel on whole pixels at rest', () => {
    const { world, drawn, corner } = mount();
    world.putCard('a', pose({ x: 613, chrome }));
    for (let i = 0; i < 3; i++) world.frame(16);
    const tl = corner(drawn()[1]!.mesh, -1, 1);
    near(tl, { x: Math.round(tl.x), y: Math.round(tl.y) }, 0.01);
  });

  it('on the move is never coarser than the screen, nor much finer', () => {
    for (const s of [0.13, 0.2, 0.5, 0.77, 1, 2.3]) {
      expect(rasterStep(s) / s).toBeGreaterThan(0.9999);
      expect(rasterStep(s) / s).toBeLessThan(1.2);
    }
  });
});

describe('at a seat view', () => {
  it('a far card’s badge still ends on its corner', () => {
    const { world, drawn, corner } = mount();
    world.setCamera(camera(seatView(2), VP), VP);
    world.frame(0);
    const p = pose({ x: 1800, y: 300, facing: Math.PI, rotation: TAP_ANGLE, chrome: { ...bare, pt: '2/2' } });
    world.putCard('a', p);
    near(corner(drawn()[1]!.mesh, 1, -1), world.toScreen(chromeAnchor(p, FACE)));
  });
});
