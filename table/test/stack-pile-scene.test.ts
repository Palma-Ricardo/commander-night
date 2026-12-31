// The stack on the 3D table, on a scene in node: the cards lie in a row at the table's
// center, each facing its player, and the pile on the screen mirrors them.

import type { Mesh3D } from '@pixi/3d';
import type { GameEvent, GameState, Id, PromptStoreState, StackItem } from '@night/core';
import type { ScenePose } from '@night/core/harness';
import { describe, expect, it, vi } from 'vitest';
import { seatView } from '../src/camera/camera';
import { CAMERA_SWING_MS } from '../src/camera/pose';
import { handBandHeight, layoutScreen } from '../src/layout/screen';
import { PLACARD_SLIDE_MS, pilePlace, STACK_CARD_SCALE, stackSpan } from '../src/layout/stack-pile';
import type { Point } from '../src/layout/types';
import { MIDDLE, PLACARD, PLACARD_GAP } from '../src/layout/world';
import type { CardActor } from '../src/render/CardActor';
import type { WorldEffects } from '../src/render/world/WorldRenderer';
import { ORDER } from '../src/render/world3d/surfaces';
import { HOVER_DWELL_MS } from '../src/tuning';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { boxOnScreen, cardFace, image, mountScene, standInCanvas, world3d } from './scene-harness';

standInCanvas();

const VP = { w: 1600, h: 900 };
const CENTER = MIDDLE;

const spell = (id: string, o: Partial<StackItem> = {}): StackItem =>
  ({ id: `s-${id}`, kind: 'spell', controllerId: 'p1', text: [], card: mkCard(id, ['INSTANT'], { id }), ...o });
const spells = (n: number): StackItem[] => Array.from({ length: n }, (_, i) => spell(`c${i}`));
/** p1 is me; p1 and p2 sit on the near side, p3 and p4 on the far one. */
const table = (stack: StackItem[] = [], edit: (s: GameState) => void = () => {}): GameState => {
  const s = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, id, {
    human: id === 'p1', handSize: 0, commandZone: [],
    battlefield: [mkPerm(id, { ...mkCreature(), id: `${id}-bear` })],
  })), 'p1', { stack });
  s.me.hand = [];
  edit(s);
  return s;
};
const move = (objectId: Id, from: string, to: string, verb: string): GameEvent =>
  ({ k: 'move', objectId, from, to, verb }) as GameEvent;
const cast = (id: Id): GameEvent[] => [move(id, 'hand', 'stack', 'cast'), { k: 'stackLink', stackId: `s-${id}`, objectId: id }];
const asking = (candidates?: Id[]): PromptStoreState => ({
  selected: [], inflight: false, cantPay: [],
  pending: candidates && { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, required: true, candidates },
} as unknown as PromptStoreState);

interface Glue {
  stackMirrors: Map<string, CardActor>;
  stackTethers: { bounds: { width: number } };
  pointer: Point | undefined; previewActorKey?: string;
  screenActors: { children: unknown[] };
  tick(dtMs: number): void;
  paint(): void;
  endDrag(e: object): void;
}

function setup(state: GameState, { hidden = false, labelTexture = () => image() } = {}) {
  const t = mountScene(cardFace(), { world: world3d(VP.w, VP.h, { labelTexture }) });
  const calls = { onObjectClick: vi.fn(), onObjectHover: vi.fn(), onPointTarget: vi.fn() };
  Object.assign(t.scene, calls);
  (t.inner.app as { screen: object }).screen = { width: VP.w, height: VP.h };
  t.inner.director.setViewport(VP);
  const glue = t.scene as unknown as Glue;
  t.scene.setStackHidden(hidden);
  t.scene.present(state);
  t.scene.showTable();
  const run = (ms: number, each: () => void = () => {}): void => { for (let i = 0; i < ms; i += 16) { glue.tick(16); each(); } };
  run(1000);
  const card = (id: Id): CardActor => [...t.inner.actors.values()].find(a => a.objectId === id)!;
  const mirror = (id: Id): CardActor | undefined => glue.stackMirrors.get(card(id).key);
  const seen = (id: Id) => {
    const found = t.scene.scene().actors.filter(a => a.objectId === id);
    expect(found, `one actor for ${id}`).toHaveLength(1);
    return found[0]!;
  };
  const middle = (b: { left: number; top: number; width: number; height: number }): Point =>
    ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
  /** Report the mouse on the table or on a card off it. */
  const on = (target: CardActor | 'table', type: string, p: Point): void => {
    glue.pointer = p;
    const view = target === 'table' ? t.inner.world.view : target.view;
    view.emit(type as 'pointerdown', { button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', global: p } as never);
  };
  const click = (target: CardActor | 'table', p: Point): void => { on(target, 'pointerdown', p); on(target, 'pointertap', p); };
  /** Take what was pressed to a point of the table or the screen, and let go there. The
   *  camera may be moving, so a table point is looked up at the release. */
  const drop = (at: Point | (() => Point)): void => {
    glue.pointer = typeof at === 'function' ? at() : at;
    run(32);
    const p = typeof at === 'function' ? at() : at;
    glue.endDrag({ clientX: p.x, clientY: p.y });
  };
  const yaw = (): number => t.inner.director.cameraShot().pose?.yaw ?? 0;
  return { ...t, ...calls, glue, run, card, mirror, seen, middle, on, click, drop, yaw };
}

const rect = (r: { left: number; top: number; width: number; height: number } | undefined): number[] =>
  [r!.left, r!.top, r!.left + r!.width, r!.top + r!.height];
const near = (got: number[], want: number[], within = 0.1): void =>
  want.forEach((w, i) => expect(Math.abs(got[i]! - w), `${got} is ${want}`).toBeLessThan(within));

describe('where the pile is', () => {
  it('is at the table’s center, wherever its mirror is', () => {
    const t = setup(table(spells(1)), { hidden: true });
    /** The box around a card at the center, as the camera shows it now. */
    const atCenter = (): number[] => {
      const { toScreen } = t.scene.scene();
      const [w, h] = [200 * STACK_CARD_SCALE / 2, 280 * STACK_CARD_SCALE / 2];
      const [far, left, right] = [[-w, -h], [-w, h], [w, h]].map(([x, y]) => toScreen!({ x: CENTER.x + x!, y: CENTER.y + y! })!);
      return [left!.x, far!.y, right!.x, left!.y];
    };
    const alone = rect(t.seen('c0').world);
    near(alone, atCenter());
    expect(t.seen('c0').screen!.left).toBeGreaterThanOrEqual(1600);
    expect(t.seen('c0')).toMatchObject({ ...CENTER, zone: 'stack' });
    t.scene.setStackHidden(false);
    t.run(1000);
    const shown = rect(t.seen('c0').world);
    near(shown, atCenter());
    expect(shown[2]!).toBeLessThan(alone[0]!);           // the camera made room for the mirror
    expect(t.scene.scene().animating).toBe(false);
  });

  it('is mirrored where the pile on the screen is laid out: shown, hidden and spread', () => {
    const t = setup(table(spells(4)));
    const stack = table(spells(4));
    for (const [act, shown, spread] of [
      [() => {}, true, false],
      [() => t.scene.setStackHidden(true), false, false],
      [() => t.scene.setPrompt(asking(['c1'])), true, true],
    ] as const) {
      act();
      t.run(1000);
      const places = layoutScreen(stack, VP, 0, spread, 0, [], shown);
      expect(places).toHaveLength(4);
      for (const [i, { placement }] of places.entries()) {
        near(rect(t.seen(`c${i}`).screen), rect(boxOnScreen(placement)), 1e-6);
        expect(t.seen(`c${i}`)).toMatchObject({ x: pilePlace(4, i).x, y: CENTER.y });
      }
      expect(t.scene.scene().animating).toBe(false);
    }
    expect(t.seen('p1-bear').world).toBeUndefined();
  });

  it('leaves the pile alone when only the mirrors move', () => {
    const t = setup(table(spells(2)));
    const home = t.mirror('c1')!.pos.x;
    t.scene.setLogInset(200);
    t.glue.tick(16);
    expect(t.card('c1').animating).toBe(false);
    expect(t.scene.scene().animating).toBe(true);
    t.run(1000);
    expect(t.mirror('c1')!.pos.x).toBeCloseTo(home - 200, 6);
    const place = { x: pilePlace(2, 1).x, y: CENTER.y };
    expect(t.card('c1').pos).toEqual(place);
    t.scene.resize();
    expect(t.card('c1').pos).toEqual(place);
    expect(t.seen('c1').screen).toBeDefined();
  });

  it('is not painted again once it is at rest', () => {
    const t = setup(table(spells(3)));
    const paint = vi.spyOn(t.glue, 'paint');
    t.run(500);
    expect(paint).not.toHaveBeenCalled();
  });

  it('has a back, and lies on the felt or over it', () => {
    const t = setup(table(spells(3)));
    for (const id of ['c0', 'c1', 'c2']) {
      expect(t.card(id).back).toBeDefined();
      expect(t.card(id).stanceNow.height).toBeGreaterThanOrEqual(0);
    }
    expect(t.card('p1-bear').back).toBeUndefined();
  });
});

describe('the pile under the pointer', () => {
  it('has a strip of every buried card', () => {
    const t = setup(table(spells(9)));
    const { pickAt, toScreen } = t.scene.scene();
    for (let i = 0; i < 9; i++) {
      const left = pilePlace(9, i).x - 200 * STACK_CARD_SCALE / 2;
      expect(pickAt!(toScreen!({ x: left + 20, y: CENTER.y })!), `c${i}`).toBe(t.card(`c${i}`).key);
    }
  });

  it('answers with the card once, from either drawing', () => {
    const t = setup(table(spells(3)));
    t.scene.setPrompt(asking(['c0', 'c2']));
    t.run(1000);
    const mirror = t.mirror('c0')!;
    t.click(mirror, t.middle(t.seen('c0').screen!));
    expect(t.onObjectClick.mock.calls).toEqual([['c0']]);
    // Below the placards.
    t.click('table', t.scene.scene().toScreen!({ x: CENTER.x, y: CENTER.y + 72 })!);
    expect(t.onObjectClick.mock.calls).toEqual([['c0'], ['c2']]);
  });

  it('is over the placards for a click, in either drawing', () => {
    const t = setup(table(spells(2)));
    t.scene.setPrompt(asking(['c0', 'c1', 'p1', 'p2', 'p3', 'p4']));
    t.run(1000);
    const { toScreen } = t.scene.scene();
    t.click('table', toScreen!({ x: CENTER.x - 18, y: CENTER.y - 21 })!);   // an inner end of a placard, before it slid away
    expect(t.onObjectClick.mock.calls).toEqual([['c1']]);
    t.onObjectClick.mockClear();
    const over = { x: CENTER.x - 158, y: CENTER.y - 21 };   // a placard's own ground, off the pile
    t.click(t.mirror('c1')!, toScreen!(over)!);
    expect(t.onObjectClick.mock.calls).toEqual([['c1']]);
    t.click('table', toScreen!(over)!);
    expect(t.onObjectClick.mock.lastCall![0]).toMatch(/^p\d$/);
  });

  it('starts no arrow', () => {
    const t = setup(table(spells(2)));
    t.scene.setPrompt(asking(['p1-bear', 'c0']));
    t.run(1000);
    t.on('table', 'pointerdown', t.scene.scene().toScreen!({ x: CENTER.x, y: CENTER.y + 72 })!);
    t.drop(t.middle(t.seen('p1-bear').screen!));
    expect(t.onPointTarget).not.toHaveBeenCalled();
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it('is previewed beside the drawing the pointer is on', () => {
    const t = setup(table(spells(1)));
    const { screen, world } = t.seen('c0');
    t.on(t.mirror('c0')!, 'pointerover', t.middle(screen!));
    t.run(HOVER_DWELL_MS + 32);
    expect(t.onObjectHover.mock.lastCall).toEqual(['c0', screen]);

    t.scene.setStackHidden(true);                     // it slides away with its preview
    expect(t.onObjectHover.mock.lastCall).toEqual([undefined]);
    t.scene.setStackHidden(false);
    t.run(1000);

    t.on('table', 'pointermove', t.middle(world!));
    t.run(HOVER_DWELL_MS + 32);
    expect(t.onObjectHover.mock.lastCall![0]).toBe('c0');
    near(rect(t.onObjectHover.mock.lastCall![1]), rect(world), 1e-6);
  });

  it('keeps its preview while the pile on the screen is tucked away', () => {
    const t = setup(table(spells(1)));
    // A point on the pile before the camera takes the room back, and after.
    const [left] = rect(t.seen('c0').world) as [number];
    t.on('table', 'pointermove', { x: left + 20, y: 312 });
    t.run(HOVER_DWELL_MS + 32);
    expect(t.glue.previewActorKey).toBe(t.card('c0').key);
    t.scene.setStackHidden(true);
    expect(t.glue.previewActorKey).toBe(t.card('c0').key);
  });
});

const free = (yawDeg: number): ScenePose => {
  const yaw = yawDeg * Math.PI / 180;
  return { eye: { x: CENTER.x + 900 * Math.sin(yaw), y: 1000, z: CENTER.y + 900 * Math.cos(yaw) }, yaw, pitch: -Math.atan2(1000, 900), fovY: 0.9 };
};

describe('the placards make room for the pile', () => {
  /** The left ends of the left placards and of the right ones, moved apart by twice `by`. */
  const ends = (by: number): number[] => [CENTER.x - PLACARD_GAP / 2 - PLACARD.w - by, CENTER.x + PLACARD_GAP / 2 + by];
  const HOME = ends(0), APART = ends(stackSpan(1) / 2), WIDE = ends(stackSpan(9) / 2);
  type Table = ReturnType<typeof setup>;
  const xs = (t: Table): number[] => [...new Set(t.scene.scene().placards.map(p => p.rect.x))].sort((a, b) => a - b);
  const gone = (id: Id): GameEvent[] => [move(id, 'stack', 'graveyard', 'resolve')];
  /** The slide that has just begun ends after 240 ms, not before. */
  const slides = (t: Table, to: number[]): void => {
    const moving = (): boolean => t.scene.scene().animating;
    const seen: number[] = [];
    expect(moving()).toBe(true);
    for (let ms = 0; ms < PLACARD_SLIDE_MS - 16; ms += 16) {
      t.glue.tick(16);
      seen.push(xs(t)[0]!);
      expect(xs(t)).not.toEqual(to);
      expect(moving()).toBe(true);
    }
    t.glue.tick(16);
    expect(xs(t)).toEqual(to);
    const sorted = [...seen].sort((a, b) => (to[0]! < seen[0]! ? b - a : a - b));
    expect(seen).toEqual(sorted);                // one way, in many steps
    expect(new Set(seen).size).toBe(seen.length);
  };

  it('for the first spell, until the last has resolved', () => {
    const t = setup(table());
    expect(xs(t)).toEqual(HOME);
    expect(t.scene.scene().animating).toBe(false);
    t.scene.present(table(spells(1)), cast('c0'));
    slides(t, APART);
    t.run(1000);
    t.scene.present(table(), gone('c0'));
    slides(t, HOME);
    t.run(1000);
    expect(t.scene.scene().animating).toBe(false);
    const paint = vi.spyOn(t.glue, 'paint');
    const furniture = vi.spyOn(t.inner.world, 'setFurniture');
    t.run(200);
    expect(paint).not.toHaveBeenCalled();
    expect(furniture).not.toHaveBeenCalled();
  });

  it('turning back from where they are when it fills again', () => {
    const t = setup(table(spells(1)));
    t.scene.present(table());
    t.run(96);
    const [at] = xs(t);
    expect(at).toBeGreaterThan(APART[0]!);
    expect(at).toBeLessThan(HOME[0]!);
    t.scene.present(table(spells(1)));
    expect(xs(t)[0]).toBe(at);
    slides(t, APART);
  });

  it('as wide as it is, and closer again as it empties', () => {
    const t = setup(table(spells(1)));
    t.scene.present(table(spells(9)));
    slides(t, WIDE);
    t.run(1000);
    t.scene.present(table(spells(1)));
    slides(t, APART);
    t.run(1000);
    t.scene.present(table(spells(9)));
    t.run(1000);
    t.scene.present(table());
    slides(t, HOME);
  });

  it('as far as ever under the free camera', () => {
    const t = setup(table(spells(1)));
    t.scene.scene().setPose!(free(55));
    t.run(500, () => expect(xs(t)).toEqual(APART));
  });

  it('at once with reduced motion', () => {
    const t = setup(table());
    (t.scene as unknown as { reducedMotion: boolean }).reducedMotion = true;
    t.scene.present(table(spells(1)));
    expect(xs(t)).toEqual(APART);
  });

  it.each([
    ['a preset', undefined],
    ['a free pose close by', { eye: { x: CENTER.x + 500, y: 400, z: CENTER.y }, yaw: Math.PI / 2, pitch: -0.6, fovY: 0.9 }],
  ])('without a label rastered again, at %s', (_, pose) => {
    const labelTexture = vi.fn(() => image());
    const t = setup(table(), { labelTexture, hidden: true });   // no mirror, so the camera stands still
    if (pose !== undefined) t.scene.scene().setPose!(pose);
    t.run(2000);
    const count = labelTexture.mock.calls.length;
    expect(count).toBeGreaterThan(0);
    t.scene.present(table(spells(1)));
    t.run(PLACARD_SLIDE_MS);
    expect(t.scene.scene().placards[0]!.rect.x).not.toBe(HOME[0]);
    expect(labelTexture).toHaveBeenCalledTimes(count);
  });

  it('with the damage and life numbers where they will rest, when the spell that dealt it was the last', () => {
    const t = setup(table(spells(1)));
    const fx = t.inner.world.effects;
    const number = vi.spyOn(fx, 'damageNumber'), pip = vi.spyOn(fx, 'pip');
    t.scene.present(table(), [
      ...gone('c0'), { k: 'damage', targetId: 'p2', amount: 3, combat: false }, { k: 'life', playerId: 'p2', from: 40, to: 37 },
    ] as GameEvent[]);
    t.run(1000);
    const { rect: r } = t.scene.scene().placards.find(p => p.playerId === 'p2')!;
    for (const spy of [number, pip]) expect(spy.mock.calls[0]![0]).toEqual({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
  });

  it('with all that belongs to them: the plate, clicks, damage, life, pings and arrows', () => {
    const t = setup(table([spell('c0', { targets: ['p2'] })]));
    const { rect: r } = t.scene.scene().placards.find(p => p.playerId === 'p2')!;
    const middleOf = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    const { toScreen } = t.scene.scene();
    const tethered = vi.spyOn(t.scene as unknown as { tether(...a: unknown[]): void }, 'tether');
    t.glue.paint();
    near(Object.values(tethered.mock.calls[0]![2] as Point), Object.values(toScreen!(middleOf)!), 1e-6);

    const fx = t.inner.world.effects;
    const number = vi.spyOn(fx, 'damageNumber'), pip = vi.spyOn(fx, 'pip'), ping = vi.spyOn(fx, 'pingRipple');
    vi.stubGlobal('document', { hidden: false });
    t.scene.showPing({ n: 1, playerId: 'p2', target: { card: 'gone' } }, table(spells(1)));
    vi.unstubAllGlobals();
    t.scene.present(table(spells(1)), [
      { k: 'damage', targetId: 'p2', amount: 3, combat: false }, { k: 'life', playerId: 'p2', from: 40, to: 37 },
    ] as GameEvent[]);
    t.run(32);
    for (const spy of [number, pip, ping]) expect(spy.mock.calls[0]![0]).toEqual(middleOf);
    const model = vi.spyOn(t.inner.world, 'setFurniture');
    t.scene.setPrompt(asking(['p2']));
    expect(model.mock.lastCall![0].placardShapes.filter(s => s.rect.x === r.x && s.rect.y === r.y)).toHaveLength(1);

    t.run(1000);
    t.click('table', toScreen!(middleOf)!);
    t.click('table', toScreen!({ x: r.x + 4, y: middleOf.y })!);
    expect(t.onObjectClick.mock.calls).toEqual([['p2'], ['p2']]);
  });
});

describe('the placards and the viewport panel', () => {
  const LOG = 352, PANEL = 174;   // styles.css: .hud-topright and .compass
  type Table = ReturnType<typeof setup>;
  const resized = (t: Table, w: number, h: number): void => {
    (t.inner.app as { screen: object }).screen = { width: w, height: h };
    t.scene.resize();
  };
  /** Where the corners of the placards are on the screen. */
  const corners = (t: Table): Point[] => t.scene.scene().placards.flatMap(({ rect: r }) =>
    [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]
      .map(([x, y]) => t.scene.scene().toScreen!({ x: x!, y: y! })!));
  /** The right end of the placard farthest to the right. */
  const reach = (t: Table): number => Math.max(...corners(t).map(p => p.x));

  // A far seat is framed from its own side as the near one across from it: 2 as 0.
  it.each([
    [1600, 900, 0, LOG], [1600, 900, 2, LOG], [1440, 900, 0, LOG], [1440, 900, 2, LOG], [1366, 768, 0, LOG],
    [1280, 720, 0, LOG], [1280, 720, 2, LOG], [1440, 900, 0, 0], [1440, 900, 2, 0], [1280, 960, 0, 0],
  ])(
    'keep clear of each other, also with a spell on the stack and its mirror hidden (%i×%i, seat %i, log %i)', (w, h, seat, log) => {
      const t = setup(table(), { hidden: true });
      resized(t, w, h);
      t.scene.setLogInset(log);
      t.scene.focusSeat(seat);
      t.run(1000);
      const { preset, pose } = t.inner.director.cameraShot();
      const before = reach(t);
      expect(before).toBeLessThan(w - log - PANEL);
      t.scene.present(table(spells(1)));
      let last = reach(t);
      expect(Math.abs(last - before)).toBeLessThan(1e-6);          // no jump
      t.run(1000, () => {
        const now = reach(t);
        expect(Math.abs(now - last)).toBeLessThan(14);
        last = now;
      });
      expect(last).toBeLessThan(w - log - PANEL);
      t.scene.present(table());
      t.run(1000);
      expect(t.inner.director.cameraShot()).toEqual({ preset, ...(pose && { pose }) });
    });

  /** Every placard is whole on the screen, over the hand and left of the log and the panel. */
  const whole = (t: Table, w: number, h: number, log: number, how: string): void => {
    for (const { x, y } of corners(t)) {
      expect(x, how).toBeGreaterThanOrEqual(0);
      expect(x, how).toBeLessThanOrEqual(w - log - PANEL);
      expect(y, how).toBeGreaterThanOrEqual(0);
      expect(y, how).toBeLessThanOrEqual(h - handBandHeight({ w, h }));
    }
  };

  it.each([[1600, 900], [1920, 1080]].flatMap(([w, h]) => [LOG, 0].flatMap(log => [true, false].map(hidden => ({ w: w!, h: h!, log, hidden })))))(
    'stay whole on the screen however far the stack has moved them, at every seat’s view ($w×$h, log $log, mirror hidden: $hidden)',
    ({ w, h, log, hidden }) => {
      const t = setup(table(), { hidden });
      resized(t, w, h);
      t.scene.setLogInset(log);
      for (const seat of [0, 1, 2, 3]) {
        t.scene.focusSeat(seat);
        t.run(1000);
        const { preset, pose } = t.inner.director.cameraShot();
        for (const n of [1, 3, 4, 9]) {
          t.scene.present(table(spells(n)));
          t.run(1000);
          whole(t, w, h, log, `seat ${seat}, ${n} items`);
          if (n === 1) expect(t.inner.director.cameraView()).toEqual(seatView(seat));   // no wider than it has to be
          t.scene.present(table());
          t.run(1000);
          expect(t.inner.director.cameraShot()).toEqual({ preset, ...(pose && { pose }) });
        }
      }
    });

  it('stay so when the log opens or the mirror is hidden over a deep stack', () => {
    const t = setup(table(), { hidden: false });
    t.scene.focusSeat(0);
    t.scene.present(table(spells(9)));
    for (const [act, log] of [
      [() => t.scene.setLogInset(LOG), LOG], [() => t.scene.setStackHidden(true), LOG], [() => t.scene.setLogInset(0), 0],
    ] as const) {
      act();
      t.run(1000);
      whole(t, VP.w, VP.h, log, String(act));
    }
  });

  it('stay so when an ask comes while the stack is still filling', () => {
    const t = setup(table(), { hidden: true });
    t.scene.setLogInset(LOG);
    t.scene.focusSeat(0);
    t.run(1000);
    t.scene.present(table(spells(9)), cast('c8'));
    t.scene.setPrompt(asking(['p1-bear']));
    t.run(1000);
    whole(t, VP.w, VP.h, LOG, 'after the ask');
  });

  it.each([['the free camera', (t: Table) => t.scene.scene().setPose!(free(55))], ['a pin', (t: Table) => t.scene.focusSeat(2)]] as const)(
    'stay so when Esc returns from %s over a deep stack', (_, leave) => {
      const t = setup(table(), { hidden: true });
      t.scene.setLogInset(LOG);
      t.scene.present(table(spells(9)), [{ k: 'step', activePlayerId: 'p1' } as GameEvent]);
      leave(t);
      t.run(1000);
      t.scene.releaseCamera();
      t.run(1000);
      expect(t.inner.director.isFree()).toBe(false);
      whole(t, VP.w, VP.h, LOG, 'after Esc');
      t.scene.present(table());
      t.run(1000);
      expect(t.inner.director.cameraView()).toEqual(seatView(0));   // the turn's own view, once there is room
    });

  it('move the camera for no spell while its mirror is hidden', () => {
    const shotOf = (stack: StackItem[], { log = LOG, seat = 0, hidden = true } = {}) => {
      const t = setup(table(stack), { hidden });
      t.scene.setLogInset(log);
      if (seat >= 0) t.scene.focusSeat(seat); else t.scene.showTable();
      t.run(1000);
      return t.inner.director.lookFrom();
    };
    for (const how of [{}, { log: 0 }, { seat: 1 }, { seat: 3 }, { seat: -1 }]) {
      expect(shotOf(spells(1), how), JSON.stringify(how)).toEqual(shotOf([], how));
    }
  });
});

describe('an ask for a spell or a player, over the pile', () => {
  const PLAYERS = ['p1', 'p2', 'p3', 'p4'];
  /** A point of the pile where a placard still is: the slide has only begun. */
  function overlapped(candidates: Id[], pose?: ScenePose) {
    const t = setup(table());
    if (pose !== undefined) t.scene.scene().setPose!(pose);
    t.run(1000);
    t.scene.present(table(spells(3)));             // no events: the pile is there at once
    t.scene.setPrompt(asking(candidates));
    t.glue.tick(16);
    const world = { x: CENTER.x + 30, y: CENTER.y - 21 };
    const under = t.scene.scene().placards.find(({ rect: r }) =>
      world.x > r.x && world.x < r.x + r.w && world.y > r.y && world.y < r.y + r.h)!;
    expect(under).toBeDefined();
    const at = (): Point => t.scene.scene().toScreen!(world)!;
    expect(t.scene.scene().pickAt!(at())).toBe(t.card('c2').key);
    return { ...t, at, player: under.playerId };
  }
  const dropped = (t: Pick<ReturnType<typeof setup>, 'on' | 'middle' | 'seen' | 'drop' | 'onPointTarget'>, at: () => Point): Id[] => {
    t.on('table', 'pointerdown', t.middle(t.seen('p4-bear').screen!));
    t.drop(at);
    return t.onPointTarget.mock.calls.map(c => c[0] as Id);
  };

  describe.each([['a preset', undefined], ['a free pose', free(0)], ['a turned free pose', free(8)]])('at %s', (_, pose) => {
    it('takes a click for the spell that is seen, whether or not it can be picked', () => {
      const both = overlapped(['c2', ...PLAYERS], pose);
      both.click('table', both.at());
      expect(both.onObjectClick.mock.calls).toEqual([['c2']]);
      // The click router drops an id the ask does not offer, so this answers nothing.
      const players = overlapped(PLAYERS, pose);
      players.click('table', players.at());
      expect(players.onObjectClick.mock.calls).toEqual([['c2']]);
    });

    it('takes a drop for the spell if it can be picked, else for the player', () => {
      const both = overlapped(['c0', 'c1', 'c2', ...PLAYERS], pose);
      expect(dropped(both, both.at)).toEqual(['c2']);   // the one on top, not one buried there
      const players = overlapped(PLAYERS, pose);
      expect(dropped(players, players.at)).toEqual([players.player]);
      expect(players.onObjectClick).not.toHaveBeenCalled();
    });

    it('gives the player a click and a drop beside the pile', () => {
      const t = overlapped(['c2', ...PLAYERS], pose);
      t.run(1000);
      const { rect: r } = t.scene.scene().placards.find(p => p.playerId === t.player)!;
      const beside = (): Point => t.scene.scene().toScreen!({ x: r.x + 6, y: r.y + r.h / 2 })!;
      t.click('table', beside());
      expect(t.onObjectClick.mock.calls).toEqual([[t.player]]);
      expect(dropped(t, beside)).toEqual([t.player]);
    });
  });

  // The spell being cast lies on top while it asks, over the ones it could counter.
  it.each([['a preset', undefined], ['a free pose', free(0)], ['a turned free pose', free(8)]])(
    'gives a drop to no spell but the one that is seen, at %s', (_, pose) => {
      const t = setup(table(spells(3)), { hidden: true });
      if (pose !== undefined) t.scene.scene().setPose!(pose);
      t.run(1000);
      t.scene.setPrompt(asking(['c0', 'c1']));   // the mirrors, which spread over the pile, set out only now
      const at = (): Point => t.scene.scene().toScreen!({ x: CENTER.x, y: CENTER.y + 62 })!;   // below the placards
      expect(t.inner.world.cardsAt(at()).map(key => t.inner.actors.get(key)!.objectId)).toEqual(['c2', 'c1', 'c0']);
      // No candidate, so `pointTarget` answers nothing with it.
      expect(dropped(t, at)).toEqual(['c2']);
      expect(t.onObjectClick).not.toHaveBeenCalled();
    });

  it('answers with the spell once: beside its mirror, as that comes back, and for a drag', () => {
    for (const hidden of [false, true]) {
      const t = setup(table(spells(1)), { hidden });
      t.scene.setPrompt(asking(['c0', ...PLAYERS]));   // hidden, the mirror sets out only now
      const at = t.middle(t.seen('c0').world!);
      t.click('table', at);
      expect(t.onObjectClick.mock.calls).toEqual([['c0']]);
      expect(dropped(t, () => t.middle(t.seen('c0').world!))).toEqual(['c0']);
      expect(t.onObjectClick).toHaveBeenCalledTimes(1);
    }
  });

  it('finds a buried spell by its strip', () => {
    // Hidden, so that the mirrors, which spread over the pile, are only on their way.
    const t = setup(table(spells(3)), { hidden: true });
    t.scene.setPrompt(asking(['c0', 'c1', 'c2']));
    const strip = (): Point => {
      const left = pilePlace(3, 1).x - 200 * STACK_CARD_SCALE / 2;
      return t.scene.scene().toScreen!({ x: left + 20, y: CENTER.y })!;
    };
    t.click('table', strip());
    expect(t.onObjectClick.mock.calls).toEqual([['c1']]);
    expect(dropped(t, strip)).toEqual(['c1']);
  });
});

/** How a card lies on the table: its turn, whichever way it came by it. */
const lies = (a: CardActor): number => a.yawNow - a.stanceNow.yaw;

describe('the pile and the camera', () => {
  const EACH = ['p1', 'p2', 'p3', 'p4'].map(id => spell(`by-${id}`, { controllerId: id }));
  const TURNS = [0, 0, Math.PI, Math.PI];
  const lying = (t: ReturnType<typeof setup>): void => EACH.forEach(({ card }, i) => {
    const actor = t.card(card!.id);
    expect(actor.yawNow, card!.id).toBe(TURNS[i]);
    expect(actor.stanceNow.yaw).toBe(0);
    expect(actor.pos).toEqual({ x: pilePlace(4, i).x, y: CENTER.y });
  });

  it('has each item face its player, at every preset, on the swings between them and at a free pose', () => {
    const t = setup(table(EACH));
    lying(t);
    for (const seat of [0, 1, 2, 3]) {
      t.scene.focusSeat(seat);
      t.run(CAMERA_SWING_MS + 200, () => lying(t));
      expect(t.yaw()).toBeCloseTo(seat === 1 || seat === 2 ? Math.PI : 0, 9);
    }
    t.scene.scene().setPose!(free(55));
    t.run(500, () => lying(t));
    const paint = vi.spyOn(t.glue, 'paint');
    t.run(200);
    expect(paint).not.toHaveBeenCalled();
  });

  it('has the upper edge of a far player’s item toward me', () => {
    const t = setup(table(EACH), { hidden: true });
    const quads = (t.inner.world as unknown as { cardQuad(key: string): [Point, Point, Point, Point] });
    const upright = EACH.map(({ card }) => {
      const [topLeft, , , bottomLeft] = quads.cardQuad(t.card(card!.id).key);
      return topLeft.y < bottomLeft.y;
    });
    expect(upright).toEqual([true, true, false, false]);
  });

  it('has an item with no controller face the player its source belongs to, else my side', () => {
    const howl = (id: Id, card?: StackItem['card']): StackItem => ({ id, kind: 'ability', text: [], card });
    const t = setup(table([
      howl('theirs', { ...mkCreature(), id: 'p3-bear' }), howl('mine', { ...mkCreature(), id: 'p2-bear' }),
      howl('gone', { ...mkCreature(), id: 'gone' }), howl('bare'),
    ]));
    expect(['theirs', 'mine', 'gone', 'bare'].map(id => t.card(id).yawNow)).toEqual([Math.PI, 0, 0, 0]);
  });

  it('has a far player’s spell face them as the bridge sends it: under the spell’s own id, which its card has too', () => {
    const t = setup(table());
    const sent: StackItem = { id: 'spell-1', kind: 'spell', controllerId: 'p3', text: [], card: mkCard('Bolt', ['INSTANT'], { id: 'spell-1' }) };
    t.scene.present(table([sent]), [{ k: 'hidden', playerId: 'p3', from: 'hand', to: 'stack', count: 1, verb: 'cast' } as GameEvent]);
    t.run(1000);
    expect(t.card('spell-1').yawNow).toBe(Math.PI);
    expect(t.card('spell-1').stanceNow.yaw).toBe(0);
  });

  it('has an item keep the facing it arrived with when its source leaves or changes hands', () => {
    const howl: StackItem = { id: 'howl', kind: 'ability', text: [], card: { ...mkCreature(), id: 'p3-bear' } };
    const t = setup(table([howl]));
    const stays = (): void => expect(t.card('howl').yawNow).toBe(Math.PI);
    stays();
    t.scene.present(table([howl], s => { s.players[2]!.battlefield = []; }), [move('p3-bear', 'battlefield', 'graveyard', 'die')]);
    t.run(1000, stays);
    t.scene.present(table([{ ...howl, controllerId: 'p1' }, spell('c0')]));
    t.run(1000, stays);
    t.scene.resize();
    stays();
  });

  it('is no reason to widen the view by itself: with a spell there, one asked for or one aimed at', () => {
    const viewOf = (stack: StackItem[], prompt?: PromptStoreState) => {
      const t = setup(table(stack));
      t.scene.releaseCamera();
      const named = vi.spyOn(t.inner.director, 'keepVisible');
      t.scene.setPrompt(prompt ?? asking());
      t.scene.present(table(stack), [{ k: 'step', activePlayerId: 'p1' } as GameEvent]);
      t.run(1000);
      expect(named.mock.calls.length).toBeGreaterThan(0);
      // The center is in every view as it is, so only the placards are named: their 16 corners.
      for (const [points] of named.mock.calls) expect(points).toHaveLength(stack.length > 0 ? 16 : 0);
      return t.inner.director.cameraView();
    };
    const bare = viewOf([]);
    expect(bare).toEqual(seatView(0));
    expect(viewOf(spells(1))).toEqual(bare);
    expect(viewOf(spells(2), asking(['c0', 'c1']))).toEqual(bare);
    expect(viewOf([spell('c0'), spell('no', { targets: ['c0'] })])).toEqual(bare);
  });

  it('gets a card that was still held, which then lies there like the others', () => {
    const hand = (s: GameState): void => { s.me.hand = [mkCard('h', ['INSTANT'], { id: 'h' })]; };
    const t = setup(table([], hand));
    t.scene.setPrompt({
      ...asking(), pending: { kind: 'priority', promptId: 1, message: '', canPass: true, playable: { h: [{ kind: 'cast', text: '' }] } },
    } as unknown as PromptStoreState);
    const held = t.card('h');
    t.on(held, 'pointerdown', t.middle(t.seen('h').screen!));
    t.glue.pointer = { x: 700, y: 300 };
    t.run(32);
    t.scene.present(table([spell('h')]), cast('h'));       // answered by other means
    t.run(500);
    expect(t.card('h')).toBe(held);
    near(Object.values(held.pos), [CENTER.x, CENTER.y], 1e-9);      // no longer the pointer's
    expect(lies(held)).toBeCloseTo(0, 9);
    t.scene.focusSeat(2);
    t.run(CAMERA_SWING_MS);
    t.glue.endDrag({ clientX: 700, clientY: 300 });
    t.run(1000);
    expect(lies(held)).toBeCloseTo(0, 9);
    near(Object.values(held.pos), [CENTER.x, CENTER.y], 1e-9);
  });
});

describe('a card on its way', () => {
  const landed = table([], s => { s.players[2]!.battlefield.push(mkPerm('p3', mkCard('far', ['CREATURE'], { id: 'far' }))); });
  /** How far a card turns in the next half second. */
  const turned = (t: ReturnType<typeof setup>, actor: CardActor): number => {
    let path = 0, last = lies(actor);
    t.run(500, () => { path += Math.abs(lies(actor) - last); last = lies(actor); });
    return path;
  };

  it.each([0, 2])('goes from a far seat’s hand to the pile and on to its board without a turn, seen from seat %i', seat => {
    const t = setup(table());
    t.scene.focusSeat(seat);
    t.run(1000);
    t.scene.present(table([spell('far', { controllerId: 'p3' })]), cast('far'));
    const actor = t.card('far');
    expect(turned(t, actor)).toBe(0);
    expect(actor.facing).toBe(Math.PI);
    t.scene.present(landed, [move('far', 'stack', 'battlefield', 'resolve')]);
    expect(t.glue.stackMirrors.size).toBe(0);
    expect(t.card('far')).toBe(actor);
    expect(turned(t, actor)).toBe(0);
    expect(actor.stanceNow).toEqual({ height: 0, yaw: 0, pitch: -Math.PI / 2 });
    expect(actor.facing).toBe(Math.PI);
    expect(actor.placement.layer ?? 0).toBe(0);
    expect(actor.back).toBeUndefined();
  });

  it('leaves over the pile and the placards, and lands under them', () => {
    const t = setup(table(spells(3)));
    t.scene.present(table(spells(3)), cast('c2'));         // links its key
    t.run(500);
    const cards = (t.inner.world as unknown as { cards: Map<string, { face: { tile: Mesh3D } }> }).cards;
    const place = (id: Id): number => cards.get(t.card(id).key)!.face.tile.renderOrder;
    const grave = table(spells(2), s => { s.players[0]!.graveyard = [mkCard('c2', ['INSTANT'], { id: 'c2' })]; });
    t.scene.present(grave, [move('c2', 'stack', 'graveyard', 'resolve')]);
    const flying = t.card('c2');
    expect(flying.placement.layer ?? 0).toBe(0);           // no longer the pile's to the pointer
    let frames = 0;
    for (; flying.animating && frames < 100; frames++) {
      expect(place('c2')).toBeGreaterThan(place('c1'));
      expect(place('c2')).toBeLessThan(ORDER.hand);
      t.glue.tick(16);
    }
    expect(frames).toBeGreaterThan(5);
    expect(place('c2')).toBeLessThan(ORDER.placards);
    expect(place('c1')).toBeGreaterThan(ORDER.pile);
  });

  it('slides a new mirror in from the right, and drops one at once', () => {
    const t = setup(table());
    t.scene.present(table([spell('c0')]), cast('c0'));
    expect(t.mirror('c0')!.pos.x).toBeGreaterThan(VP.w);
    t.run(1000);
    expect(rect(t.seen('c0').screen)[2]).toBeLessThan(VP.w);
    const { view } = t.mirror('c0')!;
    t.scene.present(table([], s => { s.players[0]!.graveyard = [mkCard('c0', ['INSTANT'], { id: 'c0' })]; }),
      [move('c0', 'stack', 'graveyard', 'resolve')]);
    expect(t.glue.stackMirrors.size).toBe(0);
    expect(t.glue.screenActors.children).not.toContain(view);
  });

  it('shows an ability’s effect in both drawings', () => {
    const howl: StackItem = { id: 'howl', kind: 'ability', controllerId: 'p1', text: ['Draw a card.'], card: mkCreature() };
    const t = setup(table([howl]));
    const want = t.card('howl').pose().chrome.stackEffect;
    expect(want).toMatchObject({ lines: ['Draw a card.'] });
    expect(t.mirror('howl')!.pose().chrome.stackEffect).toEqual(want);
  });
});

describe('what points at the pile', () => {
  it('has arrows and an anchor on the mirror while it is shown, else on the pile', () => {
    const t = setup(table([spell('c0', { targets: ['p1-bear'] })]));
    const inside = (a: { left: number; top: number; width: number; height: number } | undefined, r: typeof a): void =>
      near(rect(a), rect(r), 1e-6);
    inside(t.scene.anchorFor('c0'), t.seen('c0').screen);
    expect(t.glue.stackTethers.bounds.width).toBeGreaterThan(0);
    t.scene.setStackHidden(true);
    t.run(1000);
    inside(t.scene.anchorFor('c0'), t.seen('c0').world);
    expect(t.glue.stackTethers.bounds.width).toBeGreaterThan(0);
  });

  it('ripples a ping there, and sends a trigger’s ghost there', () => {
    const t = setup(table([spell('c0')]));
    const fx = t.inner.world.effects;
    const ping = vi.spyOn(fx, 'pingRipple');
    const calls = (['ghost', 'triggerRibbon'] as const satisfies readonly (keyof WorldEffects)[]).map(k => vi.spyOn(fx, k));
    vi.stubGlobal('document', { hidden: false });
    t.scene.showPing({ n: 1, playerId: 'p2', target: { card: 'c0' } }, table([spell('c0')]));
    vi.unstubAllGlobals();
    expect(ping.mock.calls[0]![0]).toEqual(CENTER);
    const howl = (id: Id): StackItem => ({ id, kind: 'ability', controllerId: 'p1', text: [], card: { ...mkCreature(), id: 'p1-bear' } });
    t.scene.present(table([spell('c0'), howl('h1'), howl('h2')]), [
      ...['h1', 'h2', undefined].map(stackId => ({ k: 'trigger', sourceId: 'p1-bear', stackId }) as GameEvent),
    ]);
    // Each to the place its own item takes in the row; to the middle when the event names none.
    const places = [pilePlace(3, 1), pilePlace(3, 2), CENTER].map(({ x, y }) => ({ x, y }));
    const [ghost, ribbon] = calls;
    expect(ghost!.mock.calls.map(c => c[2])).toEqual(places);
    expect(ribbon!.mock.calls.map(c => c[1])).toEqual(places);
  });

  it('only lights up a spell there that triggers by itself', () => {
    const t = setup(table([spell('c0')]));
    const fx = t.inner.world.effects;
    const flights = [vi.spyOn(fx, 'ghost'), vi.spyOn(fx, 'triggerRibbon')];
    const glow = vi.spyOn(t.card('c0'), 'sparkGlow');
    t.scene.present(table([spell('c0'), spell('copy')]), [{ k: 'trigger', sourceId: 'c0' } as GameEvent]);
    expect(glow).toHaveBeenCalledTimes(1);
    for (const spy of flights) expect(spy).not.toHaveBeenCalled();
  });
});
