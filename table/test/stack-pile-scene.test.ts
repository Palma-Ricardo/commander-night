// The stack on the 3D table, on a scene in node: the cards lie in a pile at the table's
// center, and the pile on the screen mirrors them.

import { View3D } from '@pixi/3d';
import type { GameEvent, GameState, Id, PromptStoreState, StackItem } from '@night/core';
import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import { seatView } from '../src/camera/camera';
import { CAMERA_SWING_MS, turnBetween } from '../src/camera/pose';
import { pilePlace } from '../src/layout/stack-pile';
import type { Point } from '../src/layout/types';
import type { CardActor } from '../src/render/CardActor';
import type { WorldEffects } from '../src/render/world/WorldRenderer';
import type { RendererKind } from '../src/render/world3d/load';
import { World3D } from '../src/render/world3d/World3D';
import { HOVER_DWELL_MS } from '../src/tuning';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const VP = { w: 1600, h: 900 };
const CENTER = { x: 1258, y: 818 };
const image = (): Texture => new Texture({ source: new TextureSource({ width: 8, height: 8 }) });
const world3d = (): World3D => new World3D({
  bakeFelt: image, roomImages: () => ({ floor: image(), wall: image() }), labelTexture: image,
  bake: () => ({ texture: image(), rect: { x: 0, y: 0, w: 8, h: 8 } }), resolution: () => 1, now: () => 0, lookHeld: () => false,
}, () => new View3D({ width: VP.w, height: VP.h }));

const spell = (id: string, o: Partial<StackItem> = {}): StackItem =>
  ({ id: `s-${id}`, kind: 'spell', controllerId: 'p1', text: [], card: mkCard(id, ['INSTANT'], { id }), ...o });
const spells = (n: number): StackItem[] => Array.from({ length: n }, (_, i) => spell(`c${i}`));
/** p1 is me; p1 and p4 sit on the near side, p2 and p3 on the far one. */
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

function setup(state: GameState, { hidden = false, renderer = '3d' as RendererKind } = {}) {
  const t = mountScene(cardFace(), renderer === '3d' ? { renderer, world: world3d() } : {});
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
  const yaw = (): number => t.inner.director.cameraShot().pose?.yaw ?? 0;
  return { ...t, ...calls, glue, run, card, mirror, seen, middle, on, click, yaw };
}

const rect = (r: { left: number; top: number; width: number; height: number } | undefined): number[] =>
  [r!.left, r!.top, r!.left + r!.width, r!.top + r!.height];
const near = (got: number[], want: number[], within = 0.1): void =>
  want.forEach((w, i) => expect(Math.abs(got[i]! - w), `${got} is ${want}`).toBeLessThan(within));

describe('where the pile is', () => {
  it('is at the table’s center, wherever its mirror is', () => {
    const t = setup(table(spells(1)), { hidden: true });
    near(rect(t.seen('c0').world), [773.8, 277.1, 826.2, 347.0]);
    expect(t.seen('c0').screen!.left).toBeGreaterThanOrEqual(1600);
    expect(t.seen('c0')).toMatchObject({ ...CENTER, zone: 'stack' });
    t.scene.setStackHidden(false);
    t.run(1000);
    const shown = rect(t.seen('c0').world);
    near([shown[0]!, shown[2]!], [637.7, 690.2]);        // the camera made room for the mirror
    expect(t.scene.scene().animating).toBe(false);
  });

  it('is mirrored exactly as the 2D table’s pile is: shown, hidden and spread', () => {
    const flat = setup(table(spells(4)), { renderer: '2d' });
    const deep = setup(table(spells(4)));
    for (const act of [
      () => {},
      (t: typeof deep) => t.scene.setStackHidden(true),
      (t: typeof deep) => t.scene.setPrompt(asking(['c1'])),
    ]) {
      for (const t of [flat, deep]) { act(t); t.run(1000); }
      for (let i = 0; i < 4; i++) {
        near(rect(deep.seen(`c${i}`).screen), rect(flat.seen(`c${i}`).screen), 1e-6);
        expect(flat.seen(`c${i}`).world).toBeUndefined();
        expect(deep.seen(`c${i}`)).toMatchObject({ x: 1258, y: pilePlace(4, i, 0).y });
      }
      expect(deep.scene.scene().animating).toBe(false);
    }
    expect(flat.glue.stackMirrors.size).toBe(0);
    expect(deep.seen('p1-bear').world).toBeUndefined();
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
    expect(t.card('c1').pos).toEqual(CENTER);
    t.scene.resize();
    expect(t.card('c1').pos).toEqual(CENTER);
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
    const { pickAt } = t.scene.scene();
    for (let i = 1; i <= 8; i++) {
      const [left, top, right] = rect(t.seen(`c${i}`).world) as [number, number, number];
      expect(pickAt!({ x: (left + right) / 2, y: top + 2 }), `c${i}`).toBe(t.card(`c${i}`).key);
    }
  });

  it('answers with the card once, from either drawing', () => {
    const t = setup(table(spells(3)));
    t.scene.setPrompt(asking(['c0', 'c2']));
    t.run(1000);
    const mirror = t.mirror('c0')!;
    t.click(mirror, t.middle(t.seen('c0').screen!));
    expect(t.onObjectClick.mock.calls).toEqual([['c0']]);
    // Below the placards, which end at y 860.
    t.click('table', t.scene.scene().toScreen!({ x: 1258, y: 890 })!);
    expect(t.onObjectClick.mock.calls).toEqual([['c0'], ['c2']]);
  });

  it('is under the placards for a click, but a mirror over one is not', () => {
    const t = setup(table(spells(2)));
    t.scene.setPrompt(asking(['c0', 'c1', 'p1', 'p2', 'p3', 'p4']));
    t.run(1000);
    const { toScreen } = t.scene.scene();
    t.click('table', toScreen!({ x: 1240, y: 797 })!);
    expect(t.onObjectClick).toHaveBeenCalledTimes(1);
    expect(t.onObjectClick.mock.calls[0]![0]).toMatch(/^p\d$/);
    t.onObjectClick.mockClear();
    const over = { x: 1100, y: 797 };   // a placard's own ground, off the pile
    t.click(t.mirror('c1')!, toScreen!(over)!);
    expect(t.onObjectClick.mock.calls).toEqual([['c1']]);
  });

  it('starts no arrow, and takes no drop, as nothing there did before', () => {
    const t = setup(table(spells(2)));
    t.scene.setPrompt(asking(['p1-bear', 'c0']));
    t.run(1000);
    const low = t.scene.scene().toScreen!({ x: 1258, y: 890 })!;
    const release = (p: Point): void => t.glue.endDrag({ clientX: p.x, clientY: p.y });
    t.on('table', 'pointerdown', low);
    t.glue.pointer = t.middle(t.seen('p1-bear').screen!);
    t.run(32);
    release(t.glue.pointer);
    expect(t.onPointTarget).not.toHaveBeenCalled();

    // From a bear that is no candidate.
    const from = t.middle(t.seen('p4-bear').screen!);
    for (const spread of [true, false]) {   // asked for, the mirrors cover the pile
      t.scene.setPrompt(asking(spread ? ['p1-bear', 'c0'] : ['p1-bear']));
      t.run(1000);
      const to = spread ? t.middle(t.seen('c0').screen!) : low;
      t.onPointTarget.mockClear();
      t.on('table', 'pointerdown', from);
      t.glue.pointer = to;
      t.run(32);
      release(to);
      expect(t.onPointTarget.mock.calls.map(c => c[0])).toEqual([spread ? 'c0' : expect.stringMatching(/^p\d$/)]);
    }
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

describe('the pile and the camera', () => {
  it('turns with a swing to a far seat, frame by frame, and rests when it does', () => {
    const t = setup(table(spells(3)));
    t.scene.focusSeat(2);
    let turned = 0;
    t.run(CAMERA_SWING_MS, () => {
      const yaw = t.yaw();
      if (yaw !== 0 && yaw !== Math.PI) turned += 1;
      ['c0', 'c1', 'c2'].forEach((id, i) => {
        expect(t.card(id).stanceNow.yaw).toBe(yaw);
        expect(t.card(id).pos.y).toBe(pilePlace(3, i, yaw).y);
      });
    });
    expect(turned).toBeGreaterThan(30);
    t.run(1000);
    expect(t.yaw()).toBe(Math.PI);
    expect(t.scene.scene().animating).toBe(false);
    const paint = vi.spyOn(t.glue, 'paint');
    t.run(200);
    expect(paint).not.toHaveBeenCalled();
    // Upright to the viewer, the buried cards peeking out above.
    const tops = ['c0', 'c1', 'c2'].map(id => t.seen(id).world!.top);
    expect(tops[0]).toBeLessThan(tops[1]!);
    expect(tops[1]).toBeLessThan(tops[2]!);
  });

  it('is no reason to widen the view: with a spell there, one asked for or one aimed at', () => {
    const viewOf = (stack: StackItem[], prompt?: PromptStoreState) => {
      const t = setup(table(stack));
      t.scene.releaseCamera();
      const named = vi.spyOn(t.inner.director, 'keepVisible');
      t.scene.setPrompt(prompt ?? asking());
      t.scene.present(table(stack), [{ k: 'step', activePlayerId: 'p1' } as GameEvent]);
      t.run(1000);
      expect(named.mock.calls.length).toBeGreaterThan(0);
      for (const [points] of named.mock.calls) expect(points).toEqual([]);   // the center is in every view as it is
      return t.inner.director.cameraView();
    };
    const bare = viewOf([]);
    expect(bare).toEqual(seatView(0));
    expect(viewOf(spells(1))).toEqual(bare);
    expect(viewOf(spells(2), asking(['c0', 'c1']))).toEqual(bare);
    expect(viewOf([spell('c0'), spell('no', { targets: ['c0'] })])).toEqual(bare);
  });

  it('does not take a card from under the pointer that holds it', () => {
    const hand = (s: GameState): void => { s.me.hand = [mkCard('h', ['INSTANT'], { id: 'h' })]; };
    const t = setup(table([], hand));
    t.scene.setPrompt({
      ...asking(), pending: { kind: 'priority', promptId: 1, message: '', canPass: true, playable: { h: [{ kind: 'cast', text: '' }] } },
    } as unknown as PromptStoreState);
    const held = t.card('h');
    t.on(held, 'pointerdown', t.middle(t.seen('h').screen!));
    t.glue.pointer = { x: 700, y: 300 };
    t.run(32);
    t.scene.present(table([spell('h')]), cast('h'));       // on its way to the pile, still held
    t.run(500);
    expect(t.card('h')).toBe(held);
    t.scene.focusSeat(2);
    t.run(CAMERA_SWING_MS / 2, () => {
      const { toScreen } = t.scene.scene();
      near(Object.values(toScreen!(held.pos)!), [700, 300], 1e-6);
    });
    t.glue.pointer = undefined;                            // off the canvas: it stays put
    const at = held.pos;
    t.run(CAMERA_SWING_MS);
    expect(held.pos).toEqual(at);
    t.glue.endDrag({ clientX: 700, clientY: 300 });
    t.run(1000);
    expect(held.stanceNow.yaw).toBe(Math.PI);
    near(Object.values(held.pos), [1258, 818], 1e-9);
  });
});

describe('a card on its way', () => {
  const landed = table([], s => { s.players[2]!.battlefield.push(mkPerm('p3', mkCard('far', ['CREATURE'], { id: 'far' }))); });
  const total = (a: CardActor): number => a.stanceNow.yaw - a.yawNow;

  it.each([0, 2])('resolves to a far seat’s board, turning the short way, seen from seat %i', seat => {
    const t = setup(table([spell('far', { controllerId: 'p3' })]));
    t.scene.focusSeat(seat);
    t.run(1000);
    const card = t.card('far');
    t.scene.present(table([spell('far', { controllerId: 'p3' })]), cast('far'));   // links its key
    t.run(500);
    const actor = t.card('far');
    const from = total(actor);
    t.scene.present(landed, [move('far', 'stack', 'battlefield', 'resolve')]);
    expect(t.glue.stackMirrors.size).toBe(0);
    expect(t.card('far')).toBe(actor);
    expect(Math.cos(total(actor))).toBeCloseTo(Math.cos(from), 9);   // no jump
    let path = 0, last = total(actor);
    t.run(500, () => { path += Math.abs(total(actor) - last); last = total(actor); });
    expect(path).toBeCloseTo(Math.abs(turnBetween(from, -Math.PI)) % (2 * Math.PI), 6);
    expect(actor.stanceNow).toEqual({ height: 0, yaw: 0, pitch: -Math.PI / 2 });
    expect(actor.facing).toBe(Math.PI);
    expect(actor.placement.layer ?? 0).toBe(0);
    expect(actor.back).toBeUndefined();
    expect(card.key).toBeDefined();
  });

  it('comes to the pile from a far seat’s hand the short way, upright to the viewer', () => {
    const t = setup(table());
    t.scene.focusSeat(2);
    t.run(1000);
    t.scene.present(table([spell('far', { controllerId: 'p3' })]), cast('far'));
    const actor = t.card('far');
    let path = 0, last = total(actor);
    t.run(500, () => { path += Math.abs(total(actor) - last); last = total(actor); });
    expect(path).toBeCloseTo(0, 6);                        // it was upright to that seat already
    expect(actor.stanceNow.yaw).toBe(Math.PI);
    expect(actor.facing).toBe(0);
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
    t.scene.present(table([spell('c0')]), [{ k: 'trigger', sourceId: 'p1-bear' } as GameEvent]);
    const [ghost, ribbon] = calls;
    expect(ghost!.mock.calls[0]![2]).toEqual(CENTER);
    expect(ribbon!.mock.calls[0]![1]).toEqual(CENTER);
  });
});
