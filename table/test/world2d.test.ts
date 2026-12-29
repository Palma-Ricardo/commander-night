// The 2D world renderer on its own, with no scene around it: cards kept by key, their
// draw order, the textures they hold, and the camera both ways.

import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { camera, lerpPreset, seatView, TABLE_VIEW } from '../src/camera/camera';
import { WORLD } from '../src/layout/world';
import type { ActorPlacement, Point, Size } from '../src/layout/types';
import { CardActor } from '../src/render/CardActor';
import type { CardPose } from '../src/render/card-pose';
import { World2D } from '../src/render/world/World2D';

const VP: Size = { w: 1920, h: 1080 };
const face = (): Texture => new Texture({ source: new TextureSource({ width: 200, height: 280 }) });

const pose = (over: Partial<CardPose> = {}): CardPose => ({
  x: 0, y: 0, rotation: 0, facing: 0, scale: 1, restScale: 1, lift: 0, stretch: { x: 1, y: 1 },
  texture: Texture.WHITE, tint: 0xffffff, alpha: 1, fade: 1, flash: 0,
  chrome: { counters: [], tapped: false, faceDown: false }, ...over,
});

function mount() {
  let bakes = 0;
  const felt = face();
  const world = new World2D(() => { bakes += 1; return felt; });
  world.setCamera(camera(TABLE_VIEW, VP), VP);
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

  it('can be drawn by the view an actor brings along, and leave with it', () => {
    const { world, cards } = mount();
    const actor = new CardActor('a', 'a', Texture.WHITE);
    const at: ActorPlacement = { x: 600, y: 700, rotation: 0, scale: 1, zone: 'battlefield', faceUp: true };
    actor.snapTo(at);
    world.adoptCard('a', actor.view2d);
    world.putCard('a', actor.takePose());
    expect(cards).toEqual([actor.view]);
    const { left, top, width, height } = actor.bounds();
    const center = world.toScreen(at);
    expect(center.x).toBeGreaterThan(left);
    expect(center.x).toBeLessThan(left + width);
    expect(center.y).toBeGreaterThan(top);
    expect(center.y).toBeLessThan(top + height);

    world.releaseCard('a');
    expect(cards).toHaveLength(0);
    expect(actor.view.destroyed).toBe(false);
    expect([...world.texturesInUse()]).toEqual([]);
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
    world.setCamera(preset, VP);
    for (const p of points) {
      const back = world.toWorld(world.toScreen(p))!;
      expect(Math.abs(back.x - p.x)).toBeLessThan(1e-6);
      expect(Math.abs(back.y - p.y)).toBeLessThan(1e-6);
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
    world.setCamera(camera(TABLE_VIEW, VP), VP);   // the same place
    expect(frames()).toBe(0);
    world.setCamera(camera(seatView(1), VP), VP);
    expect(frames()).toBe(1);
  });
});
