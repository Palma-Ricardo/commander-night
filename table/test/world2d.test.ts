// The 2D world renderer on its own, with no scene around it: cards kept by key, their
// draw order, the textures they hold, and the camera both ways.

import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { camera, lerpPreset, seatView, TABLE_VIEW, worldToScreen } from '../src/camera/camera';
import { poseOf } from '../src/camera/pose';
import { LYING } from '../src/camera/stance';
import { WORLD } from '../src/layout/world';
import type { Point, Size } from '../src/layout/types';
import type { CardPose } from '../src/render/card-pose';
import { World2D } from '../src/render/world/World2D';

const VP: Size = { w: 1920, h: 1080 };
const face = (): Texture => new Texture({ source: new TextureSource({ width: 200, height: 280 }) });

const pose = (over: Partial<CardPose> = {}): CardPose => ({
  x: 0, y: 0, rotation: 0, facing: 0, scale: 1, restScale: 1, lift: 0, stretch: { x: 1, y: 1 }, ...LYING, layer: 0,
  texture: Texture.WHITE, tint: 0xffffff, alpha: 1, fade: 1, flash: 0,
  chrome: { counters: [], tapped: false, faceDown: false }, ...over,
});

function mount() {
  let bakes = 0;
  const felt = face();
  const world = new World2D(() => { bakes += 1; return felt; });
  world.setCamera({ preset: camera(TABLE_VIEW, VP) }, VP);
  const { worldActors } = world as unknown as { worldActors: World2D['view'] };
  return { world, felt, cards: worldActors.children, bakes: () => bakes };
}

describe('cards', () => {
  it('are created once per key, then updated in place', () => {
    const { world, cards } = mount();
    world.putCard('a', pose());
    const [view] = cards;
    world.putCard('a', pose({ alpha: 0.5 }));
    expect(cards).toEqual([view]);
    expect(view!.alpha).toBe(0.5);
  });

  it('lie in the order given, bottom to top', () => {
    const { world, cards } = mount();
    for (const k of ['a', 'b', 'c']) world.putCard(k, pose());
    const [a, b, c] = [...cards];
    world.setCardOrder(['c', 'a', 'b']);
    expect(cards).toEqual([c, a, b]);
  });

  it('are freed when removed, and let go of their texture', () => {
    const { world, cards } = mount();
    const [gone, kept] = [face(), face()];
    world.putCard('gone', pose({ texture: gone }));
    world.putCard('kept', pose({ texture: kept }));
    expect([...world.texturesInUse()]).toEqual([gone.source, kept.source]);
    const [view] = cards;
    world.removeCard('gone');
    expect(view!.destroyed).toBe(true);
    expect(gone.destroyed).toBe(false);   // the cache owns it
    expect(cards).toHaveLength(1);
    expect([...world.texturesInUse()]).toEqual([kept.source]);
  });
});

describe('the camera', () => {
  const views = [TABLE_VIEW, ...[0, 1, 2, 3].map(seatView)].map(v => camera(v, VP));
  const presets = [...views, lerpPreset(views[0]!, views[2]!, 0.4)];
  const points: Point[] = [
    { x: 0, y: 0 }, { x: WORLD.w, y: 0 }, { x: WORLD.w / 2, y: WORLD.h / 2 }, { x: 0, y: WORLD.h }, { x: 1700, y: 1234 },
  ];

  it.each(presets.map((p, i) => [i, p] as const))('maps to the screen and back at preset %i', (_, preset) => {
    const { world } = mount();
    world.setCamera({ preset }, VP);
    for (const p of points) {
      const back = world.toWorld(world.toScreen(p))!;
      expect(Math.abs(back.x - p.x)).toBeLessThan(1e-6);
      expect(Math.abs(back.y - p.y)).toBeLessThan(1e-6);
    }
  });

  it('goes by the preset of a shot, with or without a pose', () => {
    const { world } = mount();
    for (const preset of presets) {
      world.setCamera({ preset }, VP);
      expect(points.map(p => world.toScreen(p))).toEqual(points.map(p => worldToScreen(preset, p)));
      // Somewhere else, so that the shot with a pose is not skipped as the same place.
      world.setCamera({ preset: { ...preset, x: preset.x + 1 } }, VP);
      world.setCamera({ preset, pose: { ...poseOf(preset, VP), yaw: 0.5 } }, VP);
      expect(points.map(p => world.toScreen(p))).toEqual(points.map(p => worldToScreen(preset, p)));
    }
  });
});

describe('the rest of the table', () => {
  const plate = { rect: { x: 100, y: 100, w: 200, h: 50 }, fill: { color: 1, alpha: 1 } };
  const model = { shapes: [plate], labels: [], placardShapes: [plate], placardLabels: [] };

  it('bakes the felt once, and frees it with everything else', () => {
    const t = mount();
    t.world.setFurniture(model);
    t.world.setFurniture(model);
    t.world.putCard('a', pose());
    const [view] = t.cards;
    expect(t.bakes()).toBe(1);
    t.world.destroy();
    expect([t.felt.destroyed, view!.destroyed, t.world.view.destroyed]).toEqual([true, true, true]);
  });

  it('is redrawn when the camera or the furniture changes, and otherwise left alone', () => {
    const { world } = mount();
    const { furnitureShapes: g } = world as unknown as { furnitureShapes: { clear(): unknown } };
    let drawn = 0;
    const clear = g.clear.bind(g);
    g.clear = () => { drawn += 1; return clear(); };
    const frames = (): number => { drawn = 0; for (let i = 0; i < 3; i++) world.frame(16); return drawn; };
    world.setFurniture(model);
    expect(frames()).toBe(1);
    world.setCamera({ preset: camera(TABLE_VIEW, VP) }, VP);   // the same place
    expect(frames()).toBe(0);
    world.setCamera({ preset: camera(seatView(1), VP) }, VP);
    expect(frames()).toBe(1);
  });
});
