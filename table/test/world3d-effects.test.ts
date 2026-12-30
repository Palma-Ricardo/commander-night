// The 3D table in motion: effects drawn from a card that is turned to its controller,
// and cards that change between the table and the screen, which have to be drawn by
// exactly one of the two on every frame, in the same place and turn as before. The stack
// is on the table, as a pile, and has a second drawing on the screen.

import type { GameEvent, GameState } from '@night/core';
import type { PerspectiveMesh } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { camera, TABLE_VIEW } from '../src/camera/camera';
import { project } from '../src/camera/pose';
import type { CardActor } from '../src/render/CardActor';
import type { CardPose } from '../src/render/card-pose';
import type { CardView2D } from '../src/render/CardView2D';
import { Effects } from '../src/render/Effects';
import type { Quad } from '../src/render/world/geometry';
import { BASE_STEP_MS } from '../src/scene/Director';
import { mkCard, mkCommander, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas, world3d } from './scene-harness';

standInCanvas();

// ── effects ──────────────────────────────────────────────────────────────────

describe('a card’s ghost or fly-in', () => {
  const VP = { w: 1600, h: 900 };
  const FROM = { x: 700, y: 300 }, TO = { x: 1500, y: 900 };
  /** The mesh's corners halfway along: top left, top right, bottom right, bottom left. */
  const corners = (kind: 'ghost' | 'flyIn', facing: number): number[][] => {
    const world = world3d(VP.w, VP.h);
    world.setCamera({ preset: camera(TABLE_VIEW, VP) }, VP);
    const effects = new Effects();
    if (kind === 'ghost') effects.ghost(cardFace(), FROM, TO, 0.5, facing);
    else effects.flyIn(cardFace(), FROM, TO, 0.5, 420, facing);
    effects.update(200);
    effects.render(world);
    const c = (effects.worldFx.children[0] as PerspectiveMesh).geometry.corners;
    return [0, 2, 4, 6].map(i => [c[i]!, c[i + 1]!]);
  };

  it.each(['ghost', 'flyIn'] as const)('is turned with the card: %s', kind => {
    const [tl, tr, br, bl] = corners(kind, 0);
    const turned = corners(kind, Math.PI);
    [br, bl, tl, tr].forEach((want, i) => {
      expect(turned[i]![0]).toBeCloseTo(want![0]!, 6);
      expect(turned[i]![1]).toBeCloseTo(want![1]!, 6);
    });
  });
});

// ── the seam ─────────────────────────────────────────────────────────────────

/** A real table, and which cards it was told to draw, and as what. */
function recordingWorld() {
  const world = world3d();
  const drawn = new Map<string, CardPose>();
  const put = world.putCard.bind(world), remove = world.removeCard.bind(world);
  world.putCard = (key, pose) => { drawn.set(key, pose); put(key, pose); };
  world.removeCard = key => { drawn.delete(key); remove(key); };
  return { world, drawn };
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
const cast = (id: string, from = 'hand'): GameEvent[] =>
  [move(id, from, 'stack', 'cast'), { k: 'stackLink', stackId: `s-${id}`, objectId: id }];

function setup(start = table()) {
  const { world, drawn } = recordingWorld();
  const t = mountScene(cardFace(), { world });
  const { stackMirrors, handMirrors, fanShown } = t.scene as unknown as {
    stackMirrors: Map<string, CardActor>; handMirrors: Map<string, CardActor>; fanShown: Set<string>;
  };
  const actorOf = (id: string): CardActor => [...t.inner.actors.values()].find(a => a.objectId === id)!;
  const onScreen = (a: CardActor): boolean => {
    const { view2d } = a as unknown as { view2d?: CardActor };   // `view` would make one
    return view2d !== undefined && view2d.view.parent !== null;
  };
  /** Every card is drawn on the table or on the screen, and no other is; those of the
   *  stack, on the table, also have their mirror on the screen, and those of my row theirs
   *  in the fan on the table. */
  const check = (): void => {
    for (const a of t.inner.actors.values()) {
      const onTable = a.space === 'world' || fanShown.has(a.key);
      expect([drawn.has(a.key), onScreen(a)], a.key).toEqual([onTable, a.space === 'screen']);
      expect(world.cardQuad(a.key) !== undefined, a.key).toBe(onTable);
      expect(handMirrors.has(a.key), `${a.key} in the fan`).toBe(a.space === 'screen');
      const mirror = stackMirrors.get(a.key);
      expect(mirror !== undefined && onScreen(mirror), `${a.key} mirrored`).toBe(a.placement.zone === 'stack');
    }
    for (const key of [...drawn.keys(), ...stackMirrors.keys()]) expect(t.inner.actors.has(key), `${key} left behind`).toBe(true);
  };
  /** The center, size and turn the card is seen at, on the screen. */
  const seen = (id: string) => {
    const a = actorOf(id);
    if (a.space === 'screen') { const { x, y, scale, rotation } = a.pose(); return { x, y, scale, yaw: rotation }; }
    const pose = drawn.get(a.key)!;
    const { standing, viewport } = world;
    const at = project(standing, viewport, { x: pose.x, y: pose.height, z: pose.y - pose.lift })!;
    return {
      x: at.x, y: at.y, scale: pose.scale * at.scale,
      yaw: pose.rotation + pose.facing + standing.yaw - pose.yaw,
    };
  };
  /** Its corners on the screen, which show a lean that `seen` does not. */
  const cornersOf = (id: string): Quad => {
    const a = actorOf(id);
    return a.space === 'world' ? world.cardQuad(a.key)! : (a as unknown as { view2d: CardView2D }).view2d.corners;
  };
  const run = (): void => {
    for (let ms = 0; ms < BASE_STEP_MS * 3; ms += 16) { t.inner.director.tick(16); check(); }
  };
  const present = (s: GameState, events: GameEvent[] = []): void => { t.scene.present(s, events); check(); };
  present(start);
  run();
  expect(fanShown.size).toBe(start.me.hand.length);
  return { ...t, actorOf, seen, cornersOf, run, present, check };
}

describe('a card changing space', () => {
  const onStack = table(s => { s.me.hand = s.me.hand.filter(c => c.id !== 'a'); s.stack = [spell('a', 'p1')]; });
  const resolved = table(s => {
    s.me.hand = s.me.hand.filter(c => c.id !== 'a');
    s.players[0]!.battlefield.push(mkPerm('p1', mkCard('a', ['CREATURE'], { id: 'a' })));
  });

  it('is drawn once on every frame of a cast, a resolve and a return to hand', () => {
    const t = setup();
    expect(t.actorOf('a').space).toBe('screen');
    t.present(onStack, cast('a'));
    t.run();
    expect(t.actorOf('a').space).toBe('world');
    t.present(resolved, [move('a', 'stack', 'battlefield', 'resolve')]);
    t.run();
    expect(t.actorOf('a').space).toBe('world');
    t.present(table(), [move('a', 'battlefield', 'hand', 'bounce')]);
    t.run();
    expect(t.actorOf('a').space).toBe('screen');
  });

  it('is drawn once on every frame of my commander’s cast, its resolve and its way back', () => {
    const boss = { ...mkCommander('Boss'), id: 'boss' };
    const mine = (edit: (s: GameState) => void) => table(s => { s.players[0]!.commandZone = []; edit(s); });
    const home = mine(s => { s.players[0]!.commandZone = [boss]; });
    const t = setup(home);
    const actor = t.actorOf('boss');
    t.present(mine(s => { s.stack = [{ ...spell('boss', 'p1'), card: boss }]; }), cast('boss', 'command'));
    t.run();
    expect(actor.placement.zone).toBe('stack');
    t.present(mine(s => { s.players[0]!.battlefield.push(mkPerm('p1', boss)); }), [move('boss', 'stack', 'battlefield', 'resolve')]);
    t.run();
    expect(actor.placement.zone).toBe('battlefield');
    t.present(home, [move('boss', 'battlefield', 'command', 'move')]);
    t.run();
    expect(actor.placement.zone).toBe('command');
    expect([t.actorOf('boss'), actor.space]).toEqual([actor, 'world']);
  });

  it('is drawn once when the next step cuts the last one short', () => {
    const t = setup();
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
    const t = setup();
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
    const t = setup();
    const same = (id: string, act: () => void): void => {
      const was = t.seen(id);
      act();
      const now = t.seen(id);
      for (const k of ['x', 'y', 'scale', 'yaw'] as const) expect(now[k], k).toBeCloseTo(was[k], 6);
    };
    const sprite = t.cornersOf('a');
    same('a', () => t.present(onStack, cast('a')));
    expect(t.actorOf('a').space).toBe('world');
    t.cornersOf('a').forEach((c, i) => {
      expect(Math.hypot(c.x - sprite[i]!.x, c.y - sprite[i]!.y), `corner ${i}`).toBeLessThan(1e-6);
    });
    t.run();
    same('a', () => t.present(resolved, [move('a', 'stack', 'battlefield', 'resolve')]));
    t.run();
    same('a', () => t.present(table(), [move('a', 'battlefield', 'hand', 'bounce')]));
  });
});

describe('a card of a far seat', () => {
  const theirs = table(s => { s.players[2]!.commandZone = []; s.stack = [spell('far', 'p3')]; });
  const landed = table(s => {
    s.players[2]!.commandZone = [];
    s.players[2]!.battlefield.push(mkPerm('p3', mkCard('far', ['CREATURE'], { id: 'far' })));
  });

  it('leaves its hand turned and is upright on the stack', () => {
    const t = setup();
    t.present(theirs, cast('far'));
    expect(t.seen('far').yaw).toBeCloseTo(Math.PI, 6);
    t.run();
    expect(t.seen('far').yaw).toBeCloseTo(0, 6);
  });

  it('turns on its way from the stack to its seat', () => {
    const t = setup(theirs);
    t.present(landed, [move('far', 'stack', 'battlefield', 'resolve')]);
    expect(t.seen('far').yaw).toBeCloseTo(0, 6);
    t.inner.director.tick(BASE_STEP_MS / 4);
    expect(t.seen('far').yaw).toBeGreaterThan(0.5);
    expect(t.seen('far').yaw).toBeLessThan(Math.PI - 0.5);
    t.run();
    expect(t.seen('far').yaw).toBeCloseTo(Math.PI, 6);
  });

  it('flies in from its library already turned', () => {
    const t = setup();
    const back = (): CardActor => [...t.inner.actors.values()]
      .filter(a => a.placement.zone === 'hand' && a.placement.ownerId === 'p3').at(-1)!;
    t.present(table(s => { s.players[2]!.handSize += 1; }), [
      { k: 'hidden', playerId: 'p3', from: 'library', to: 'hand', count: 1, verb: 'draw' } as GameEvent,
    ]);
    expect(back().animating).toBe(true);
    expect(back().facing).toBe(Math.PI);
  });

  it('turns around when I take control of it', () => {
    const t = setup();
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
