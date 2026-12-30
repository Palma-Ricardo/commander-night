// The 3D table in motion: effects drawn from a card that is turned to its controller,
// and cards that change between the table and the screen, which have to be drawn by
// exactly one of the two on every frame, in the same place and turn as before.

import type { GameEvent, GameState } from '@night/core';
import { Texture, type PerspectiveMesh } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { camera, TABLE_VIEW } from '../src/camera/camera';
import type { CardActor } from '../src/render/CardActor';
import type { CardPose } from '../src/render/card-pose';
import { Effects } from '../src/render/Effects';
import { World2D } from '../src/render/world/World2D';
import type { RendererKind } from '../src/render/world3d/load';
import { BASE_STEP_MS } from '../src/scene/Director';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();

// ── effects ──────────────────────────────────────────────────────────────────

describe('a card’s ghost or fly-in', () => {
  const VP = { w: 1600, h: 900 };
  const FROM = { x: 700, y: 300 }, TO = { x: 1500, y: 900 };
  /** The mesh's corners halfway along: top left, top right, bottom right, bottom left. */
  const corners = (kind: 'ghost' | 'flyIn', faced: boolean, facing: number): number[][] => {
    const world = new World2D(() => Texture.WHITE);
    world.setCamera({ preset: camera(TABLE_VIEW, VP) }, VP);
    const effects = new Effects(faced);
    if (kind === 'ghost') effects.ghost(cardFace(), FROM, TO, 0.5, facing);
    else effects.flyIn(cardFace(), FROM, TO, 0.5, 420, facing);
    effects.update(200);
    effects.render(world);
    const c = (effects.worldFx.children[0] as PerspectiveMesh).geometry.corners;
    return [0, 2, 4, 6].map(i => [c[i]!, c[i + 1]!]);
  };

  it.each(['ghost', 'flyIn'] as const)('is turned with the card in 3D: %s', kind => {
    const [tl, tr, br, bl] = corners(kind, true, 0);
    const turned = corners(kind, true, Math.PI);
    [br, bl, tl, tr].forEach((want, i) => {
      expect(turned[i]![0]).toBeCloseTo(want![0]!, 6);
      expect(turned[i]![1]).toBeCloseTo(want![1]!, 6);
    });
  });

  it.each(['ghost', 'flyIn'] as const)('is upright on the 2D table: %s', kind => {
    expect(corners(kind, false, Math.PI)).toEqual(corners(kind, false, 0));
  });
});

// ── the seam ─────────────────────────────────────────────────────────────────

/** Which cards the table draws, and as what. */
class RecordingWorld extends World2D {
  readonly drawn = new Map<string, CardPose>();
  override putCard(key: string, pose: CardPose): void { this.drawn.set(key, pose); super.putCard(key, pose); }
  override removeCard(key: string): void { this.drawn.delete(key); super.removeCard(key); }
}

/** p1 (me) and p2 sit on the near side, p3 and p4 on the far one. */
const table = (edit: (s: GameState) => void = () => {}): GameState => {
  const s = mkState(['p1', 'p2', 'p3', 'p4'].map(id =>
    mkPlayer(id, id, { human: id === 'p1', handSize: 2, battlefield: [mkPerm(id, { ...mkCreature(), id: `${id}-bear` })] })), 'p1');
  s.me.hand = ['a', 'b'].map(id => mkCard(id, ['CREATURE'], { id }));
  edit(s);
  return s;
};
const spell = (id: string, controllerId: string) =>
  ({ id: `s-${id}`, kind: 'spell' as const, controllerId, card: mkCard(id, ['CREATURE'], { id }), text: [] });
const move = (objectId: string, from: string, to: string, verb: string): GameEvent =>
  ({ k: 'move', objectId, from, to, verb }) as GameEvent;
const cast = (id: string): GameEvent[] =>
  [move(id, 'hand', 'stack', 'cast'), { k: 'stackLink', stackId: `s-${id}`, objectId: id }];

function setup(renderer: RendererKind, start = table()) {
  const world = new RecordingWorld(() => Texture.WHITE);
  const t = mountScene(cardFace(), { renderer, world });
  const actorOf = (id: string): CardActor => [...t.inner.actors.values()].find(a => a.objectId === id)!;
  const onScreen = (a: CardActor): boolean => {
    const { view2d } = a as unknown as { view2d?: CardActor };   // `view` would make one
    return view2d !== undefined && view2d.view.parent !== null;
  };
  /** Every card is drawn on the table or on the screen, and no other is. */
  const check = (): void => {
    for (const a of t.inner.actors.values()) {
      expect([world.drawn.has(a.key), onScreen(a)], a.key).toEqual(a.space === 'world' ? [true, false] : [false, true]);
    }
    for (const key of world.drawn.keys()) expect(t.inner.actors.has(key), `${key} left behind`).toBe(true);
  };
  /** The center, size and turn the card is seen at, on the screen. */
  const seen = (id: string) => {
    const a = actorOf(id);
    const pose = world.drawn.get(a.key);
    if (pose === undefined) { const { x, y, scale, rotation } = a.pose(); return { x, y, scale, yaw: rotation }; }
    return {
      ...world.toScreen(pose), scale: pose.scale * world.scaleAt(pose),
      yaw: pose.rotation + (renderer === '3d' ? pose.facing : 0),
    };
  };
  const run = (): void => {
    for (let ms = 0; ms < BASE_STEP_MS * 3; ms += 16) { t.inner.director.tick(16); check(); }
  };
  const present = (s: GameState, events: GameEvent[] = []): void => { t.scene.present(s, events); check(); };
  present(start);
  run();
  return { ...t, world, actorOf, seen, run, present, check };
}

describe.each(['2d', '3d'] as const)('a card changing space (%s)', renderer => {
  const onStack = table(s => { s.me.hand = s.me.hand.filter(c => c.id !== 'a'); s.stack = [spell('a', 'p1')]; });
  const resolved = table(s => {
    s.me.hand = s.me.hand.filter(c => c.id !== 'a');
    s.players[0]!.battlefield.push(mkPerm('p1', mkCard('a', ['CREATURE'], { id: 'a' })));
  });

  it('is drawn once on every frame of a cast, a resolve and a return to hand', () => {
    const t = setup(renderer);
    t.present(onStack, cast('a'));
    t.run();
    expect(t.actorOf('a').space).toBe('screen');
    t.present(resolved, [move('a', 'stack', 'battlefield', 'resolve')]);
    t.run();
    expect(t.actorOf('a').space).toBe('world');
    t.present(table(), [move('a', 'battlefield', 'hand', 'bounce')]);
    t.run();
    expect(t.actorOf('a').space).toBe('screen');
  });

  it('is drawn once when the next step cuts the last one short', () => {
    const t = setup(renderer);
    t.present(onStack, cast('a'));
    t.inner.director.tick(16);
    t.present(resolved, [move('a', 'stack', 'battlefield', 'resolve')]);
    t.inner.director.flush();
    t.check();
    t.present(table(), [move('a', 'battlefield', 'hand', 'bounce')]);
    t.inner.director.flush();
    t.check();
    t.run();
  });

  it('is drawn once on every frame of a draw, mine or an opponent’s', () => {
    const t = setup(renderer);
    t.present(table(s => {
      s.me.hand.push(mkCard('new', ['LAND'], { id: 'new' }));
      s.players[2]!.handSize += 1;
    }), [
      move('new', 'library', 'hand', 'draw'),
      { k: 'hidden', playerId: 'p3', from: 'library', to: 'hand', count: 1, verb: 'draw' } as GameEvent,
    ]);
    t.run();
    expect(t.actorOf('new').space).toBe('screen');
  });

  it('takes over where the other left off', () => {
    const t = setup(renderer);
    const same = (id: string, act: () => void): void => {
      const was = t.seen(id);
      act();
      const now = t.seen(id);
      for (const k of ['x', 'y', 'scale'] as const) expect(now[k]).toBeCloseTo(was[k], 6);
      if (renderer === '3d') expect(now.yaw).toBeCloseTo(was.yaw, 6);
    };
    t.present(onStack, cast('a'));
    t.run();
    same('a', () => t.present(resolved, [move('a', 'stack', 'battlefield', 'resolve')]));
    t.run();
    same('a', () => t.present(table(), [move('a', 'battlefield', 'hand', 'bounce')]));
  });
});

describe('a card of a far seat on the 3D table', () => {
  const theirs = table(s => { s.players[2]!.commandZone = []; s.stack = [spell('far', 'p3')]; });
  const landed = table(s => {
    s.players[2]!.commandZone = [];
    s.players[2]!.battlefield.push(mkPerm('p3', mkCard('far', ['CREATURE'], { id: 'far' })));
  });

  it('leaves its hand turned and is upright on the stack', () => {
    const t = setup('3d');
    t.present(theirs, cast('far'));
    expect(t.seen('far').yaw).toBeCloseTo(Math.PI, 6);
    t.run();
    expect(t.seen('far').yaw).toBeCloseTo(0, 6);
  });

  it('turns on its way from the stack to its seat', () => {
    const t = setup('3d', theirs);
    t.present(landed, [move('far', 'stack', 'battlefield', 'resolve')]);
    expect(t.seen('far').yaw).toBeCloseTo(0, 6);
    t.inner.director.tick(BASE_STEP_MS / 4);
    expect(t.seen('far').yaw).toBeGreaterThan(0.5);
    expect(t.seen('far').yaw).toBeLessThan(Math.PI - 0.5);
    t.run();
    expect(t.seen('far').yaw).toBeCloseTo(Math.PI, 6);
  });

  it('flies in from its library already turned', () => {
    const t = setup('3d');
    const back = (): CardActor => [...t.inner.actors.values()]
      .filter(a => a.placement.zone === 'hand' && a.placement.ownerId === 'p3').at(-1)!;
    t.present(table(s => { s.players[2]!.handSize += 1; }), [
      { k: 'hidden', playerId: 'p3', from: 'library', to: 'hand', count: 1, verb: 'draw' } as GameEvent,
    ]);
    expect(back().animating).toBe(true);
    expect(back().facing).toBe(Math.PI);
  });

  it('turns around when I take control of it', () => {
    const t = setup('3d');
    const bear = t.actorOf('p3-bear');
    expect(bear.facing).toBe(Math.PI);
    t.present(table(s => {
      const [taken] = s.players[2]!.battlefield.splice(0);
      s.players[0]!.battlefield.push({ ...taken!, controllerId: 'p1' });
    }), [{ k: 'step', phase: 'PRECOMBAT_MAIN', step: 'PRE_MAIN' } as GameEvent]);
    expect(bear.facing).toBe(Math.PI);
    t.run();
    expect(bear.facing).toBe(0);
  });
});
