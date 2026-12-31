// The table dressing on the live scene: each seat's mat outline, and the placard
// at the table center that carries life and what kills a player.

import { seatColorNumber, type GameState, type Id, type Permanent, type Player, type PromptStoreState } from '@night/core';
import 'pixi.js/events';   // the hit-test methods, which the browser build adds by itself
import type { FlatMaterial, Mesh3D, View3D } from '@pixi/3d';
import { EventBoundary, type Container, type Texture } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import { MIDDLE, seatLayouts, type SeatLayout } from '../src/layout/world';
import type { Point, Rect } from '../src/layout/types';
import type { Effects } from '../src/render/Effects';
import type { Quad } from '../src/render/world/geometry';
import type { WorldRenderer } from '../src/render/world/WorldRenderer';
import type { FurnitureShape } from '../src/scene/furniture';
import { fourSeats, mkCommander, mkCreature, mkPerm } from './helpers';
import { cardFace, image, mountScene, recordFurniture, standInCanvas, world3d } from './scene-harness';

standInCanvas(0.6);   // about what the placard's fonts measure in the browser

const DARK_RED = 0x7a2318;
const DARK_INK = 0x1a1a1a;

function table(state: GameState, prompt?: PromptStoreState, face?: Texture, world: WorldRenderer = world3d()) {
  const t = mountScene(face, { world });
  const furniture = recordFurniture(world);
  t.scene.present(state, []);
  if (prompt !== undefined) t.scene.setPrompt(prompt);
  t.settle();
  const inner = t.inner as unknown as {
    actors: typeof t.inner.actors; director: typeof t.inner.director;
    world: { view: Container; effects: Effects; cardQuad(key: string): Quad | undefined; toScreen(p: Point): Point; toWorld(p: Point): Point | undefined };
    handleActorTap(a: unknown, e: unknown): void;
    handleActorDown(a: unknown, e: unknown, carousel: boolean): void;
    endDrag(e: unknown): void;
    pointer?: Point;
    handleFeltTap(e: unknown): void;
    dropTargetAt(p: Point, sourceId: Id): Id | undefined;
    seatPoint(playerId: Id, state: GameState): Point | undefined;
  };
  const seat = (id: Id): SeatLayout => seatLayouts(state).find(s => s.player.id === id)!;
  const toScreen = (p: Point): Point => inner.world.toScreen(p);
  return {
    ...t, inner, seat, toScreen, furniture,
    label: (key: string) => furniture().placardLabels.find(l => l.key === key),
    placard: (id: Id) => t.scene.scene().placards.find(p => p.playerId === id)!,
    /** The shapes drawn on a seat's placard, the plate itself included. */
    shapesOn: (id: Id) => {
      const p = seat(id).placard;
      return furniture().placardShapes.filter(({ rect: r }) => r.x < p.x + p.w && p.x < r.x + r.w && r.y < p.y + p.h && p.y < r.y + r.h);
    },
    tap: (p: Point) => inner.handleFeltTap({ global: toScreen(p) }),
  };
}

/** A world that remembers which text each of its pictures was made from. */
function readableWorld() {
  const texts = new Map<Texture, string>();
  const world = world3d(1920, 1080, {
    labelTexture: ({ text }) => { const made = image(); texts.set(made, text); return made; },
  });
  /** What is drawn on the table now. */
  const tiles = (): Mesh3D[] => ((world.view.children[0] as View3D).root.children as unknown as Mesh3D[])
    .filter(c => 'renderOrder' in c && c.visible);
  const picture = (m: Mesh3D) => (m.material as FlatMaterial).textures.baseColor as Texture;
  const reads = (text: string) => (m: Mesh3D): boolean => texts.get(picture(m)) === text;
  return { world, tiles, picture, reads };
}

const middle = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Four seats whose first player's commander is `cmd-1`. */
function seated(over: Partial<Record<Id, Partial<Player>>> = {}): GameState {
  const state = fourSeats();
  state.players[0]!.commandZone = [{ ...mkCommander('Krenko, Mob Boss'), id: 'cmd-1' }];
  for (const p of state.players) Object.assign(p, over[p.id]);
  return state;
}

const hitBy = (...rows: [Id, number][]): Partial<Player> =>
  ({ commanderDamage: rows.map(([fromCommanderId, amount]) => ({ fromCommanderId, amount })) });

const targeting = (...candidates: Id[]): PromptStoreState => ({
  selected: [], inflight: false, cantPay: [],
  pending: { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, candidates },
} as unknown as PromptStoreState);

describe('the mats', () => {
  it('outline each seat in its color, under the rest of its furniture', () => {
    const state = seated();
    const { furniture, seat } = table(state);
    const { shapes } = furniture();
    const seats = seatLayouts(state);
    const first = seats.map(s => shapes.findIndex(x => x.rect.x === s.mat.x && x.rect.y === s.mat.y));
    expect(first[0]).toBe(0);
    for (const [i, { player, mat }] of seats.entries()) {
      const mine = player.id === 'p1';
      expect(shapes[first[i]!]).toEqual({
        rect: mat, stroke: { width: mine ? 4 : 3, color: seatColorNumber(state, player.id), alpha: mine ? 1 : 0.75 },
      });
      // every other shape of the seat comes after its mat
      const q = seat(player.id).quadrant;
      const own = shapes.findIndex(({ rect: r }) =>
        r.x >= q.x && r.x < q.x + q.w && r.y >= q.y && r.y < q.y + q.h);
      expect(own).toBe(first[i]);
    }
  });
});

describe('the placards', () => {
  it('show each life total on a plate with the seat\u2019s color', () => {
    const state = seated();
    const t = table(state);
    const shown = t.scene.scene().placards;
    expect(shown).toHaveLength(4);
    for (const p of state.players) {
      expect(t.placard(p.id)).toEqual({
        playerId: p.id, rect: t.seat(p.id).placard, life: p.life, chips: [], commander: ['0', '0', '0'],
      });
      expect(t.shapesOn(p.id)[0]).toMatchObject({
        rect: t.seat(p.id).placard, stroke: { width: 3, color: seatColorNumber(state, p.id), alpha: 1 },
      });
    }
  });

  it.each([['p1', false], ['p2', true], ['p3', false], ['p4', true]])(
    'write on the color of %s in dark ink: %s', (owner, dark) => {
      const state = seated();
      const id = state.players.find(p => p.id === owner)!.commandZone[0]!.id;
      const victim = owner === 'p1' ? 'p2' : 'p1';
      Object.assign(state.players.find(p => p.id === victim)!, hitBy([id, 3]));
      const label = table(state).label(`${victim}:placard:cmdr:${owner}`)!;
      expect(label.text).toBe('3');
      expect(label.style.fill === DARK_INK).toBe(dark);
    });

  it('know whose a commander is even once it leaves the command zone', () => {
    const state = seated({ p2: { life: 9, ...hitBy(['cmd-1', 7], ['cmd-2', 4]) } });
    state.players[0]!.commandZone.push({ ...mkCommander('Tymna the Weaver'), id: 'cmd-2' });
    const t = table(state);
    expect(t.label('p2:placard:cmdr:p1')!.text).toBe('7/4');

    const later = structuredClone(state);
    later.players[0]!.graveyard = later.players[0]!.commandZone.splice(0);
    t.scene.present(later, []);
    t.settle();
    expect(t.label('p2:placard:cmdr:p1')!.text).toBe('7/4');
    expect(t.placard('p2').chips).toEqual([]);
  });

  it('forget the commanders of the last game', () => {
    const state = seated({ p2: hitBy(['cmd-1', 7]) });
    const t = table(state);
    const next = structuredClone(state);
    next.gameId = 'rematch';
    next.players[0]!.commandZone = [];
    t.scene.present(next, []);
    t.settle();
    expect(t.placard('p2')).toMatchObject({ chips: ['7'], commander: ['0', '0', '0'] });
    expect(t.shapesOn('p2').map(s => s.fill?.color)).toContain(DARK_RED);
  });

  it('write a chip that fits at the size of its style', () => {
    const t = table(seated({ p2: { counters: [{ name: 'poison', count: 3 }, { name: 'energy', count: 12 }] } }));
    // Both texts are a part of a pixel wider than a whole number.
    expect(['poison', 'energy'].map(name => t.label(`p2:placard:${name}`)!.style.fontSize)).toEqual([28, 28]);
  });

  it('count the chips that do not fit', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ name: `c${i}`, count: i }));
    const state = seated({ p2: { counters: many } });
    const { world, tiles, reads } = readableWorld();
    const t = table(state, undefined, undefined, world);
    const { chips } = t.placard('p2');
    const last = '29';                                   // the last counter, `c29 29`, is left out
    const drawn = (): number => tiles().filter(reads(`c${last} ${last}`)).length;
    expect(chips.at(-1)).toBe(`+${30 - (chips.length - 1)}`);
    const box = t.seat('p2').placard;
    for (const { rect: r } of t.shapesOn('p2')) {
      expect(r.x).toBeGreaterThanOrEqual(box.x);
      expect(r.x + r.w).toBeLessThanOrEqual(box.x + box.w);
      expect(r.y).toBeGreaterThanOrEqual(box.y);
      expect(r.y + r.h).toBeLessThanOrEqual(box.y + box.h);
    }
    // the texts on show are life, commander damage and those chips, each once
    const shown = t.furniture().placardLabels
      .filter(l => l.key.startsWith('p2:')).map(l => l.text);
    expect(shown.sort()).toEqual([`${state.players[1]!.life}`, '0', '0', '0', ...chips].sort());
    expect(drawn()).toBe(0);

    // …and it is back once there is room
    const later = structuredClone(state);
    later.players[1]!.counters = many.slice(-1);
    t.scene.present(later, []);
    t.settle();
    expect(t.placard('p2').chips).toEqual([`c${last} ${last}`]);
    expect(drawn()).toBe(1);

    // …and gone again with it
    t.scene.present(structuredClone(state), []);
    t.settle();
    expect(t.placard('p2').chips).toEqual(chips);
    expect(drawn()).toBe(0);
  });

  it('ring in the state\u2019s color, heavier than the nameplate, around the seat color', () => {
    const state = seated();
    const attacker = mkPerm('p1', mkCreature());
    state.players[0]!.battlefield.push(attacker);
    state.combat = [{ attackerIds: [attacker.id], defenderId: 'p2', blockerIds: [], blocked: false }];
    const t = table(state, targeting('p3'));
    const plateOf = (id: Id): FurnitureShape => t.furniture().shapes.filter(s => s.rect.x === t.seat(id).nameplate.x
      && s.rect.y === t.seat(id).nameplate.y && s.stroke !== undefined).at(-1)!;
    const expectRing = (id: Id, width: number): void => {
      const [plate, seat] = t.shapesOn(id);
      expect(plate!.stroke).toEqual({ ...plateOf(id).stroke, width });
      expect(seat!.stroke).toEqual({ width: 3, color: seatColorNumber(state, id), alpha: 1 });
      // a dark gap is left between the two strokes
      expect(seat!.rect.x - 1.5 - (plate!.rect.x + width / 2)).toBe(2);
    };
    expectRing('p2', 5);
    expectRing('p3', 6);
    t.scene.setPrompt({ ...targeting('p3'), selected: ['p3'] });
    expectRing('p3', 8);
  });
});

/** A table with a card of mine under p3's placard. No layout puts one there, so it is moved
 *  by hand. */
function crowded(prompt?: PromptStoreState, face?: Texture, world?: WorldRenderer, ...more: Permanent[]) {
  const state = seated();
  state.players[0]!.battlefield.push(mkPerm('p1', { ...mkCreature('Covered'), id: 'covered' }), ...more);
  const t = table(state, prompt, face, world);
  const card = t.inner.actors.get('covered')!;
  card.snapTo({ ...card.placement, x: MIDDLE.x + 40, y: MIDDLE.y - 40 });   // its inner corner
  t.settle();
  return { ...t, state };
}

describe('the placard layer', () => {
  it('is above the cards on the felt and below the effects', () => {
    const { world, tiles, picture, reads } = readableWorld();
    const face = cardFace();
    const t = crowded(undefined, face, world);
    const { state } = t;
    const [, ...overIt] = world.view.children;
    const lyingAt = (p: Point) => (m: Mesh3D): boolean =>
      Math.abs(m.position.x - p.x) < 1e-6 && Math.abs(m.position.z - p.y) < 1e-6;
    const orders = (which: (m: Mesh3D) => boolean): number[] => {
      const found = tiles().filter(which).map(m => m.renderOrder);
      expect(found).not.toEqual([]);
      return found;
    };

    const card = orders(m => picture(m) === face && lyingAt(t.inner.actors.get('covered')!.pos)(m));
    for (const { placard, player } of seatLayouts(state)) {
      const life = t.label(`${player.id}:life`)!;
      for (const above of [orders(lyingAt(middle(placard))), orders(reads(life.text))]) {
        expect(Math.min(...above)).toBeGreaterThan(Math.max(...card));
      }
    }
    expect(overIt).toContain(t.inner.world.effects.worldFx);   // over all of the 3D view
    // the other furniture stays under the cards
    for (const { text } of t.furniture().labels) {
      expect(Math.max(...orders(reads(text)))).toBeLessThan(Math.min(...card));
    }
  });

  it('lets a press through to the card under it, until a prompt wants its player', () => {
    const t = crowded();
    const { state } = t;
    const onObjectClick = vi.fn();
    Object.assign(t.scene, { onObjectClick });
    const card = t.inner.actors.get('covered')!;
    const b = t.boundsOf(card);
    const at = middle({ x: b.left, y: b.top, w: b.width, h: b.height });
    const world = t.inner.world.toWorld(at)!;
    const under = seatLayouts(state).find(({ placard: r }) =>
      world.x > r.x && world.x < r.x + r.w && world.y > r.y && world.y < r.y + r.h)!;
    expect(under).toBeDefined();
    expect(new EventBoundary(t.inner.world.view).hitTest(at.x, at.y) === t.inner.world.view
      && t.scene.scene().pickAt!(at) === card.key).toBe(true);

    const tap = (): void => { t.inner.handleActorTap(card, { global: at, pointerType: 'mouse' }); };
    t.scene.setPrompt(targeting('covered'));
    tap();
    expect(t.inner.dropTargetAt(at, 'x')).toBe('covered');
    t.scene.setPrompt(targeting('covered', under.player.id));
    tap();
    expect(t.inner.dropTargetAt(at, 'x')).toBe(under.player.id);
    expect(onObjectClick.mock.calls).toEqual([['covered'], [under.player.id]]);
  });
});

describe('the nameplate', () => {
  it('says who sits there and leaves life, damage and every counter to the placard', () => {
    const t = table(seated({
      p2: { ...hitBy(['cmd-1', 7]), counters: [{ name: 'poison', count: 3 }, { name: 'energy', count: 2 }] },
    }));
    const { nameplate: n } = t.seat('p2');
    const near = [...t.furniture().labels, ...t.furniture().placardLabels]
      .filter(({ anchor: a }) => a.x >= n.x && a.x <= n.x + n.w && Math.abs(a.y - middle(n).y) < 60)
      .map(({ key }) => key);
    expect(near.sort()).toEqual(['p2:commander', 'p2:name']);
    expect(t.placard('p2').chips).toEqual(['☠ 3', '⚡ 2']);
  });
});

describe('a player as a target', () => {
  it.each(['placard', 'nameplate'] as const)('is picked by a click on the %s', place => {
    const t = table(seated(), targeting('p3'));
    const onObjectClick = vi.fn();
    const onFocusSeat = vi.fn();
    Object.assign(t.scene, { onObjectClick, onFocusSeat });
    t.tap(middle(t.seat('p3')[place]));
    expect(onObjectClick.mock.calls).toEqual([['p3']]);
    t.tap(middle(t.seat('p2')[place]));   // not a candidate
    expect(onObjectClick).toHaveBeenCalledTimes(1);
    expect(onFocusSeat).toHaveBeenCalledTimes(1);
  });

  it('is picked anywhere on the placard, which is the mark for what points at them', () => {
    const state = seated();
    const t = table(state, targeting('p1', 'p2', 'p3', 'p4'));
    const onObjectClick = vi.fn();
    Object.assign(t.scene, { onObjectClick });
    for (const id of ['p1', 'p2', 'p3', 'p4']) {
      const { x, y, w, h } = t.seat(id).placard;
      for (const p of [{ x: x + 3, y: y + 3 }, { x: x + w - 3, y: y + 3 }, { x: x + 3, y: y + h - 3 }, { x: x + w - 3, y: y + h - 3 }]) {
        t.tap(p);
        expect(onObjectClick.mock.lastCall).toEqual([id]);
        expect(t.inner.dropTargetAt(t.toScreen(p), 'x')).toBe(id);
      }
      expect(t.inner.seatPoint(id, state)).toEqual({ x: x + w / 2, y: y + h / 2 });
    }
    expect(onObjectClick).toHaveBeenCalledTimes(16);
  });

  it.each(['placard', 'nameplate'] as const)('is where a drag released on the %s lands', place => {
    const t = table(seated());
    expect(t.inner.dropTargetAt(t.toScreen(middle(t.seat('p3')[place])), 'x')).toBe('p3');
  });

  it('gives a drag release on the placard to a card under it, unless the player is a candidate', () => {
    const state = seated();
    const t = table(state);
    const p = t.toScreen(middle(t.seat('p3').placard));
    const wall = state.players[2]!.battlefield[0]!.id;
    // the harness's card faces have no size, so give this one its reach
    const reach: Quad = [
      { x: p.x - 20, y: p.y - 20 }, { x: p.x + 20, y: p.y - 20 },
      { x: p.x + 20, y: p.y + 20 }, { x: p.x - 20, y: p.y + 20 },
    ];
    vi.spyOn(t.inner.world, 'cardQuad').mockImplementation(key => (key === wall ? reach : undefined));
    expect(t.inner.dropTargetAt(p, 'x')).toBe(wall);
    t.scene.setPrompt(targeting('p3'));
    expect(t.inner.dropTargetAt(p, 'x')).toBe('p3');
  });
});

describe('one gesture on a placard over a card', () => {
  const second = 'second';
  /** p3's placard with p1's card `covered` under its inner corner; `second` is p1's too. */
  function over(prompt: PromptStoreState) {
    const t = crowded(prompt, cardFace(), undefined, mkPerm('p1', { ...mkCreature('Second'), id: second }));
    const calls = { onObjectClick: vi.fn(), onPointTarget: vi.fn(), onInspect: vi.fn() };
    Object.assign(t.scene, calls);
    const at = t.toScreen(t.inner.actors.get('covered')!.pos);
    const event = (p: Point, button = 0) => ({ global: p, clientX: p.x, clientY: p.y, button, pointerType: 'mouse' });
    const press = (id: Id, p: Point): void => {
      t.inner.handleActorDown(t.inner.actors.get(id)!, event(p), false);
    };
    const moveTo = (p: Point): void => { t.inner.pointer = p; t.inner.director.tick(16); };
    return { ...t, ...calls, at, event, press, moveTo };
  }
  const attackers = {
    selected: [], inflight: false, cantPay: [],
    pending: {
      kind: 'priority', promptId: 1, message: '', playable: {},
      combat: { role: 'attackers', candidates: [second], declared: ['covered'] },
    },
  } as unknown as PromptStoreState;

  it('answers once for a drag that ends where it began', () => {
    const t = over(targeting('p3'));
    const card = t.inner.actors.get('covered')!;
    t.press('covered', { x: t.at.x - 10, y: t.at.y });
    t.moveTo(t.at);
    t.inner.handleActorTap(card, t.event(t.at));   // Pixi's tap comes before our own release
    t.inner.endDrag(t.event(t.at));
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expect(t.onPointTarget.mock.calls).toEqual([['p3']]);
  });

  it('only inspects on a right-click', () => {
    const t = over(targeting('p3'));
    const card = t.inner.actors.get('covered')!;
    for (const type of ['pointerdown', 'rightclick']) t.emit(card, type, t.event(t.at, 2));
    t.inner.handleActorTap(card, t.event(t.at, 2));
    t.inner.handleFeltTap(t.event(t.at, 2));
    expect(t.onInspect.mock.calls.map(c => c[0])).toEqual(['covered']);
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it('attacks the player, not the card under their placard', () => {
    const t = over(attackers);
    t.press(second, { x: 0, y: 0 });
    t.moveTo(t.at);
    t.inner.endDrag(t.event(t.at));
    expect(t.onPointTarget.mock.calls).toEqual([['p3']]);
  });

  it('still blocks the card under the placard', () => {
    const combat = { role: 'blockers', candidates: [second], declared: [] };
    const t = over({ ...attackers, pending: { ...attackers.pending, combat } } as unknown as PromptStoreState);
    t.press(second, { x: 0, y: 0 });
    t.moveTo(t.at);
    t.inner.endDrag(t.event(t.at));
    expect(t.onPointTarget.mock.calls).toEqual([['covered']]);
  });
});

describe('effects aimed at a player', () => {
  it('pop the life change at the center of the placard', () => {
    const state = seated();
    const t = table(state);
    const pip = vi.spyOn(t.inner.world.effects, 'pip');
    const after = structuredClone(state);
    after.players[1]!.life -= 3;
    t.scene.present(after, [{ k: 'life', playerId: 'p2', from: 22, to: 19 }]);
    t.settle();
    expect(pip.mock.calls.map(c => c.slice(0, 2))).toEqual([[middle(t.seat('p2').placard), '-3']]);
  });
});
