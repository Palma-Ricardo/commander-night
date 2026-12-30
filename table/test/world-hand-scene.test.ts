// My hand on the 3D table, on a scene in node: the fan at my edge of the table is the row on
// the screen drawn a second time, and a press on either is one on the same card.

import { View3D } from '@pixi/3d';
import type { GameEvent, GameState, Id, PromptStoreState } from '@night/core';
import type { ScenePose } from '@night/core/harness';
import { Texture, TextureSource, type Container, type Graphics } from 'pixi.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { camera, TABLE_VIEW } from '../src/camera/camera';
import { CAMERA_SWING_MS, poseOf } from '../src/camera/pose';
import { handTilt } from '../src/layout/world-hand';
import { PLACARD_SLIDE_FREE, PLACARD_SLIDE_MS } from '../src/layout/stack-pile';
import type { Point } from '../src/layout/types';
import type { CardActor } from '../src/render/CardActor';
import { World3D } from '../src/render/world3d/World3D';
import type { RendererKind } from '../src/render/world3d/load';
import { carouselStore, setHandOffset } from '../src/scene/carousel-store';
import type { ScreenAnchor } from '../src/scene/interaction';
import { FAN_FADE_MS, HOVER_DWELL_MS, ROW_FADE_MS } from '../src/tuning';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();
beforeEach(() => { vi.spyOn(performance, 'now').mockReturnValue(1000); });
afterEach(() => { vi.restoreAllMocks(); setHandOffset(0); });

const VP = { w: 1600, h: 900 };
const image = (): Texture => new Texture({ source: new TextureSource({ width: 8, height: 8 }) });
const world3d = (): World3D => new World3D({
  bakeFelt: image, roomImages: () => ({ floor: image(), wall: image() }), labelTexture: image,
  bake: () => ({ texture: image(), rect: { x: 0, y: 0, w: 8, h: 8 } }), resolution: () => 1, now: () => 0, lookHeld: () => false,
}, () => new View3D({ width: VP.w, height: VP.h }));

const ids = (n: number): Id[] => Array.from({ length: n }, (_, i) => `h${i}`);
/** p1 is me; every seat holds cards. */
const table = (hand: Id[], edit: (s: GameState) => void = () => {}): GameState => {
  const s = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, id, {
    human: id === 'p1', handSize: id === 'p1' ? hand.length : 4, commandZone: [],
    battlefield: [mkPerm(id, { ...mkCreature(), id: `${id}-bear` })],
  })), 'p1', { stack: [] });
  s.me.hand = hand.map(id => mkCard(id, ['SORCERY'], { id }));
  edit(s);
  return s;
};
const move = (objectId: Id, from: string, to: string, verb: string): GameEvent =>
  ({ k: 'move', objectId, from, to, verb }) as GameEvent;
const priority = (...playable: Id[]): PromptStoreState => ({
  selected: [], inflight: false, cantPay: [],
  pending: { kind: 'priority', promptId: 1, message: '', canPass: true,
    playable: Object.fromEntries(playable.map(id => [id, [{ kind: 'cast', text: '' }]])) },
} as unknown as PromptStoreState);
const NOTHING = { selected: [], inflight: false, cantPay: [] } as unknown as PromptStoreState;

interface Glue {
  handMirrors: Map<string, CardActor>;
  pointer: Point | undefined; hoveredKey?: string; previewActorKey?: string; drag?: object;
  screenActors: Container; heldWindow: Graphics; slide: object;
  tick(dtMs: number): void; endDrag(e: object): void;
  lookDown(e: object, p: Point): boolean; lookMove(e: object, p: Point): boolean; endLook(): void;
}

function setup(n = 3, { renderer = '3d' as RendererKind, prompt = NOTHING } = {}) {
  const t = mountScene(cardFace(), renderer === '3d' ? { renderer, world: world3d() } : {});
  const calls = {
    onObjectClick: vi.fn(), onReorderHand: vi.fn((order: Id[]) => t.scene.setHandOrder(order)), onPointTarget: vi.fn(),
    onObjectHover: vi.fn<(id: Id | undefined, anchor?: ScreenAnchor) => void>(), onInspect: vi.fn(),
  };
  Object.assign(t.scene, calls);
  (t.inner.app as { screen: object }).screen = { width: VP.w, height: VP.h };
  t.inner.director.setViewport(VP);
  const glue = t.scene as unknown as Glue;
  t.scene.present(table(ids(n)));
  t.scene.setPrompt(prompt);
  t.scene.showTable();
  const run = (ms: number, each: () => void = () => {}): void => {
    for (let i = 0; i < ms; i += 16) { glue.tick(16); each(); }
  };
  run(1000);
  const card = (id: Id): CardActor => [...t.inner.actors.values()].find(a => a.objectId === id)!;
  const seen = (id: Id) => {
    const found = t.scene.scene().actors.filter(a => a.objectId === id);
    expect(found, `one actor for ${id}`).toHaveLength(1);
    return found[0]!;
  };
  const middle = (b: ScreenAnchor | undefined): Point => ({ x: b!.left + b!.width / 2, y: b!.top + b!.height / 2 });
  const onTable = (id: Id): boolean => (t.inner.world as unknown as { cards: Map<string, unknown> }).cards.has(card(id).key);
  /** Report the mouse on the fan, or on a card of the row. */
  const on = (where: 'fan' | Id, type: string, p: Point, o: object = {}): void => {
    glue.pointer = p;
    const view = where === 'fan' ? t.inner.world.view : card(where).view;
    view.emit(type as 'pointerdown', { button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', global: p, ...o } as never);
  };
  const to = (x: number, y: number): void => { glue.pointer = { x, y }; glue.tick(16); };
  const release = (): void => { const { x, y } = glue.pointer!; glue.endDrag({ clientX: x, clientY: y }); };
  const click = (where: 'fan' | Id, p: Point): void => {
    on(where, 'pointerdown', p); glue.tick(16); on(where, 'pointertap', p); release();
  };
  const pose = (p: ScenePose): void => { t.scene.scene().setPose!(p); run(300); };
  const above = (): void => { t.inner.director.setFreePose(ABOVE); run(300); };
  /** The ids of the fan's cards as they lie, left to right. */
  const fan = (): Id[] => [...glue.handMirrors.values()].sort((a, b) => a.placement.x - b.placement.x).map(a => a.objectId!);
  return { ...t, ...calls, glue, run, card, seen, middle, onTable, on, to, release, click, pose, above, fan };
}

const near = (rect: ScreenAnchor | undefined, want: number[], within = 0.1): void => {
  expect(rect).toBeDefined();
  const { left, top, width, height } = rect!;
  [left, top, left + width, top + height].forEach((v, i) => expect(Math.abs(v - want[i]!), `${[left, top, left + width, top + height]}`).toBeLessThan(within));
};

const { fovY: FOV } = poseOf(camera(TABLE_VIEW, VP), VP);
/** The free camera, just where the whole table's view has it, which the harness cannot say. */
const ABOVE = poseOf(camera(TABLE_VIEW, VP), VP);
/** In my chair, looking down at my cards. */
const CHAIR: ScenePose = { eye: { x: 658, y: 420, z: 2100 }, yaw: 0, pitch: -35 * Math.PI / 180, fovY: FOV };
const ACROSS: ScenePose = { eye: { x: 658, y: 500, z: -300 }, yaw: Math.PI, pitch: -0.3, fovY: FOV };

describe('the fan', () => {
  it('is the row again: one actor per card, with its rect in either', () => {
    const flat = setup(3, { renderer: '2d' }), deep = setup(3);
    for (const id of ids(3)) {
      expect(deep.seen(id).screen).toEqual(flat.seen(id).screen);
      expect(flat.seen(id)).not.toHaveProperty('world');
      expect(deep.seen(id)).toMatchObject({ x: flat.seen(id).x, y: flat.seen(id).y, zone: 'hand', faceUp: true });
    }
    deep.above();
    expect(deep.seen('h1').screen).toEqual(flat.seen('h1').screen);
    near(deep.seen('h1').world, [463.6, 712.9, 510.6, 778.6]);
    expect(deep.glue.handMirrors.size).toBe(3);        // mine alone
    expect(flat.glue.handMirrors.size).toBe(0);
    expect(deep.scene.scene().animating).toBe(false);
    expect(deep.glue.handMirrors.get('h1')!.pose()).toMatchObject({ layer: 2, height: 75, facing: 0, alpha: 1 });
    expect(deep.glue.handMirrors.get('h1')!.back).toBeDefined();
  });

  it.each([['hidden', false], ['shown', true]])('is not painted again once it is at rest, %s', (_, shown) => {
    const t = setup(15);
    if (shown) t.pose(CHAIR);
    expect(t.onTable('h5')).toBe(shown);
    const paint = vi.spyOn(t.scene as unknown as { paint(): void }, 'paint');
    t.run(300);
    expect(paint).not.toHaveBeenCalled();
  });

  it('has no more cards than the row shows, and scrolls with it', () => {
    const t = setup(15);
    t.above();
    const inFan = (): Id[] => ids(15).filter(id => t.seen(id).world !== undefined);
    const inRow = (): Id[] => ids(15).filter(id => t.card(id).view.eventMode === 'static');
    expect(inFan()).toEqual(inRow());
    expect(inFan()).not.toContain('h14');
    expect(inFan()).toContain('h0');
    expect(t.onTable('h14')).toBe(false);
    setHandOffset(10_000);
    t.scene.scrollHandBy(1);
    t.scene.applyTransition(table(ids(15)), undefined, [], 0, new Map());
    t.run(400);
    expect(inFan()).toEqual(inRow());
    expect(inFan()).toContain('h14');
    expect(inFan()).not.toContain('h0');
  });

  it('draws a card that is back from beyond the end where it belongs in the order', () => {
    const t = setup(15);
    setHandOffset(10_000);
    t.scene.applyTransition(table(ids(15)), undefined, [], 0, new Map());
    t.run(400);
    setHandOffset(0);
    t.scene.applyTransition(table(ids(15)), undefined, [], 0, new Map());
    t.run(400);
    t.pose(CHAIR);
    const shown = t.fan().filter(id => t.seen(id).world !== undefined);
    expect(shown.length).toBeGreaterThan(10);
    shown.slice(1).forEach((id, i) => {                // each lies over the one before it
      const a = t.seen(shown[i]!).world!, b = t.seen(id).world!;
      const both = { x: (b.left + a.left + a.width) / 2, y: a.top + a.height / 2 };
      expect(t.inner.world.pick(both)).toEqual({ kind: 'card', key: id });
    });
  });

  it('is in the row’s order, also as it changes', () => {
    const t = setup(4);
    expect(t.fan()).toEqual(['h0', 'h1', 'h2', 'h3']);
    t.scene.setHandOrder(['h3', 'h1', 'h0', 'h2']);
    expect(t.scene.scene().animating).toBe(true);
    t.run(400);
    expect(t.fan()).toEqual(['h3', 'h1', 'h0', 'h2']);
    expect(t.scene.scene().animating).toBe(false);
    t.pose(CHAIR);
    const a = t.seen('h3').world!, b = t.seen('h1').world!;
    expect(t.inner.world.pick({ x: (b.left + a.left + a.width) / 2, y: a.top + a.height / 2 }))
      .toEqual({ kind: 'card', key: 'h1' });           // the next one lies over it
  });

  it('tilts with the camera, and is at rest when the camera is', () => {
    const t = setup(3);
    const pitch = (): number => t.glue.handMirrors.get('h1')!.stanceNow.pitch;
    t.scene.focusSeat(2);
    t.run(CAMERA_SWING_MS + 200, () => {
      const { yaw, pitch: look } = t.inner.director.lookFrom();
      expect(pitch()).toBeCloseTo(handTilt({ yaw, pitch: look }) - Math.PI / 2, 9);
    });
    expect(pitch()).toBeCloseTo(-15 * Math.PI / 180, 6);
    t.run(200);
    expect(t.scene.scene().animating).toBe(false);
  });
});

describe('cards that come and go', () => {
  it('flies in from the library in both drawings', () => {
    const t = setup(2);
    t.scene.present(table(ids(3)), [move('h2', 'library', 'hand', 'draw')]);
    const mirror = t.glue.handMirrors.get('h2')!;
    expect(mirror.pos.y).toBeLessThan(1636);           // over the felt
    expect(mirror.stanceNow.height).toBe(0);
    expect(t.seen('h2').animating).toBe(true);
    t.run(1000);
    expect(mirror.pos).toEqual({ x: mirror.placement.x, y: mirror.placement.y });
    expect(mirror.stanceNow.height).toBeGreaterThan(70);
  });

  it('is drawn once in the world as a card leaves the row for the table, or the game', () => {
    const t = setup(3);
    t.above();
    const gone = table(['h0', 'h2'], s => { s.players[0]!.graveyard = [mkCard('h1', ['SORCERY'], { id: 'h1' })]; });
    t.scene.present(gone, [move('h1', 'hand', 'graveyard', 'discard')]);
    expect(t.fan()).toEqual(['h0', 'h2']);
    expect(t.onTable('h1')).toBe(true);                // the card itself
    expect(t.seen('h1')).not.toHaveProperty('world');
    t.run(1000);
    t.scene.present(table(['h0', 'h1', 'h2']), [move('h1', 'graveyard', 'hand', 'bounce')]);   // and back
    t.run(1000);
    expect(t.fan()).toEqual(['h0', 'h1', 'h2']);
    expect(t.seen('h1').world).toBeDefined();
    t.scene.present(table(['h1', 'h2']));
    t.run(1000);
    expect((t.inner.world as unknown as { cards: Map<string, unknown> }).cards.has('h0')).toBe(false);
  });

  it('leaves the fan while it is held, and is back in place at once', () => {
    const t = setup(3, { prompt: priority('h1') });
    t.above();
    const home = t.seen('h1').world!, { x } = t.card('h1').placement;
    t.on('h1', 'pointerdown', t.middle(t.seen('h1').screen));
    t.to(900, 650);
    expect(t.fan()).toEqual(['h0', 'h2']);
    expect(t.seen('h1')).not.toHaveProperty('world');
    t.to(x, 650);
    t.release();
    t.glue.tick(0);
    near(t.seen('h1').world, [home.left, home.top, home.left + home.width, home.top + home.height]);
  });
});

describe('a press on the fan', () => {
  it('finds the card where it is seen', () => {
    const t = setup(7);
    t.pose(CHAIR);
    near(t.seen('h3').world, [746.4, 438.3, 853.6, 588.3]);
    const p = t.middle(t.seen('h3').world);
    expect(t.scene.scene().pickAt!(p)).toBe('h3');
    expect(t.inner.world.pick(p)).toEqual({ kind: 'card', key: 'h3' });
  });

  const drag = (t: ReturnType<typeof setup>, dx: number, dy: number): void => {
    const p = t.middle(t.seen('h3').world);
    t.on('fan', 'pointerdown', p);
    for (let i = 1; i <= 5; i++) t.to(p.x + dx * i / 5, p.y + dy * i / 5);
    t.on('fan', 'pointertap', t.glue.pointer!);
    t.release();
  };

  it.each([[20, 0], [98, 0], [110, 1]])('and a drag %i px up casts %i times', (up, times) => {
    const t = setup(7, { prompt: priority('h3') });
    t.pose(CHAIR);
    drag(t, 0, -up);
    t.run(400);
    expect(t.onObjectClick.mock.calls).toEqual(Array.from({ length: times }, () => ['h3']));
    expect(t.onReorderHand).not.toHaveBeenCalled();
    expect(t.card('h3').space).toBe('screen');
    expect(t.fan()).toEqual(ids(7));
    expect(t.glue.drag).toBeUndefined();
  });

  it('holds the card as one of the table from the first frame there', () => {
    const t = setup(7, { prompt: priority('h3') });
    t.pose(CHAIR);
    const p = t.middle(t.seen('h3').world);
    t.on('fan', 'pointerdown', p);
    t.to(p.x, p.y - 8);
    expect(t.card('h3').space).toBe('world');
    expect(t.card('h3').placement.layer).toBe(3);
    const at = t.middle(t.boundsOf(t.card('h3')));
    expect(at.x).toBeCloseTo(p.x, 6);
    expect(at.y).toBeCloseTo(p.y - 8, 6);
  });

  it('casts nothing with no ask for it, one in flight, or a discard asked since', () => {
    for (const prompt of [NOTHING, priority('h0'), { ...priority('h3'), inflight: true }]) {
      const t = setup(7, { prompt });
      t.pose(CHAIR);
      drag(t, 0, -200);
      expect(t.onObjectClick).not.toHaveBeenCalled();
      expect(t.card('h3').space).toBe('screen');
      expect(t.onReorderHand).not.toHaveBeenCalled();
    }
    const t = setup(7, { prompt: priority('h3') });
    t.pose(CHAIR);
    const p = t.middle(t.seen('h3').world);
    t.on('fan', 'pointerdown', p);
    t.to(p.x, p.y - 200);
    t.scene.setPrompt({ selected: [], inflight: false, cantPay: [], pending:
      { kind: 'chooseTargets', promptId: 2, message: '', min: 1, max: 1, required: true, candidates: ['h3'] } } as unknown as PromptStoreState);
    t.release();
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it('dragged sideways neither sorts nor scrolls the hand', () => {
    for (const prompt of [NOTHING, priority('h3')]) {
      const t = setup(7, { prompt });
      t.pose(CHAIR);
      const p = t.middle(t.seen('h3').world);
      t.on('fan', 'pointerdown', p);
      for (const dx of [20, 150, 300]) { t.to(p.x + dx, p.y + 5); expect(t.fan().filter(id => id !== 'h3')).toEqual(ids(7).filter(id => id !== 'h3')); }
      t.to(p.x + 300, 850);                            // over the row too
      t.release();
      t.run(400);
      expect(t.onReorderHand).not.toHaveBeenCalled();
      expect(t.onObjectClick).not.toHaveBeenCalled();
      expect(t.fan()).toEqual(ids(7));
    }
  });

  it('by a finger that slides sideways scrolls nothing, as it would on the row', () => {
    const slide = (where: 'fan' | Id): number => {
      const t = setup(15);
      t.pose(CHAIR);
      const p = t.middle(where === 'fan' ? t.seen('h5').world : t.seen('h5').screen);
      t.on(where, 'pointerdown', p, { pointerType: 'touch' });
      for (const dx of [20, 60, 120, 200]) t.to(p.x - dx, p.y);
      const moved = carouselStore.getState().handOffset;
      t.release();
      setHandOffset(0);
      return moved;
    };
    expect(slide('fan')).toBe(0);
    expect(slide('h5')).toBeGreaterThan(50);
  });

  it.each(['touch', 'pen'].flatMap(pointerType => [[8, 0], [20, 0], [200, 1]].map(([up, times]) => ({ pointerType, up: up!, times: times! }))))(
    'by a $pointerType that moves $up px up casts $times times, tap or no tap', ({ pointerType, up, times }) => {
      const t = setup(7, { prompt: priority('h3') });
      t.pose(CHAIR);
      const p = t.middle(t.seen('h3').world);
      t.on('fan', 'pointerdown', p, { pointerType });
      t.to(p.x, p.y - up);
      expect(t.card('h3').space).toBe('world');
      t.on('fan', 'pointertap', t.glue.pointer!, { pointerType });   // Pixi's comes before our own release
      t.release();
      t.run(400);
      expect(t.onObjectClick.mock.calls).toEqual(Array.from({ length: times }, () => ['h3']));
      expect(t.card('h3').space).toBe('screen');
    });

  it('by a finger answers nothing with the tap that ends it, if the ask has changed since', () => {
    const t = setup(7, { prompt: priority('h3') });
    t.pose(CHAIR);
    const p = t.middle(t.seen('h3').world);
    t.on('fan', 'pointerdown', p, { pointerType: 'touch' });
    t.to(p.x, p.y - 20);
    t.scene.setPrompt({ selected: [], inflight: false, cantPay: [], pending:
      { kind: 'chooseTargets', promptId: 2, message: '', min: 1, max: 1, required: true, candidates: ['h3'] } } as unknown as PromptStoreState);
    t.on('fan', 'pointertap', t.glue.pointer!, { pointerType: 'touch' });
    t.release();
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expect(t.onPointTarget).not.toHaveBeenCalled();
  });

  it.each(['touch', 'pen'])('by a %s that wobbles 20 px on a card the ask names answers once', pointerType => {
    const t = setup(7, { prompt: { selected: [], inflight: false, cantPay: [], pending:
      { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, required: true, candidates: ['h3'] } } as unknown as PromptStoreState });
    t.pose(CHAIR);
    const p = t.middle(t.seen('h3').world);
    t.on('fan', 'pointerdown', p, { pointerType });
    t.to(p.x, p.y - 20);
    t.on('fan', 'pointertap', t.glue.pointer!, { pointerType });
    t.release();
    t.run(400);
    expect([...t.onObjectClick.mock.calls, ...t.onPointTarget.mock.calls]).toEqual([['h3']]);
  });

  it('starts as the sprite below the hand’s line, and crosses there', () => {
    const t = setup(3, { prompt: priority('h1') });
    t.above();
    const p = t.middle(t.seen('h1').world);
    t.on('fan', 'pointerdown', p);
    t.to(p.x, p.y - 20);
    expect(t.card('h1').space).toBe('screen');
    t.to(p.x, 680);
    expect(t.card('h1').space).toBe('world');
    t.to(p.x, 590);
    t.release();
    expect(t.onObjectClick.mock.calls).toEqual([['h1']]);
  });

  it('answers a click as the row does, once', () => {
    const asking = { selected: [], inflight: false, cantPay: [], pending:
      { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, required: true, candidates: ['h3'] } } as unknown as PromptStoreState;
    for (const where of ['fan', 'h3'] as const) {
      const t = setup(7, { prompt: asking });
      t.pose(CHAIR);
      const p = t.middle(where === 'fan' ? t.seen('h3').world : t.seen('h3').screen);
      t.click(where, p);
      expect(t.onObjectClick.mock.calls).toEqual([['h3']]);
      // A bare click casts nothing, on either.
      const u = setup(7, { prompt: priority('h3') });
      u.pose(CHAIR);
      u.click(where, p);
      expect(u.onObjectClick).not.toHaveBeenCalled();
      u.on(where, 'pointerdown', p, { button: 2 });
      u.on(where, 'rightclick', p, { button: 2 });
      expect(u.onInspect.mock.calls.map(c => c[0])).toEqual(['h3']);
    }
  });

  it('gives a target dragged onto it, before what is behind it', () => {
    const t = setup(7, { prompt: { selected: [], inflight: false, cantPay: [], pending:
      { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, required: true, candidates: ['h3'] } } as unknown as PromptStoreState });
    t.pose(CHAIR);
    t.on('fan', 'pointerdown', t.middle(t.boundsOf(t.card('p1-bear'))));
    const p = t.middle(t.seen('h3').world);
    t.to(p.x, p.y);
    t.release();
    expect(t.onPointTarget.mock.calls).toEqual([['h3']]);
  });

  it('offers nothing from behind', () => {
    const t = setup(7, { prompt: priority('h3') });
    t.pose(ACROSS);
    const p = t.middle(t.seen('h3').world);
    expect(t.scene.scene().pickAt!(p)).toBeUndefined();
    t.on('fan', 'pointermove', p);
    t.run(HOVER_DWELL_MS + 100);
    expect(t.onObjectHover).not.toHaveBeenCalled();
    t.click('fan', p);
    t.on('fan', 'pointerdown', p);
    t.to(p.x, p.y - 200);
    t.release();
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });
});

describe('the pointer resting on the fan', () => {
  const rest = () => {
    const t = setup(7);
    t.pose(CHAIR);
    const p = t.middle(t.seen('h3').world);
    t.on('fan', 'pointermove', p);
    t.run(HOVER_DWELL_MS + 50);
    return { ...t, p };
  };

  it('opens the panel beside that card, and leaves the row down', () => {
    const t = rest();
    expect(t.onObjectHover.mock.calls).toEqual([['h3', t.seen('h3').world]]);
    expect(t.glue.hoveredKey).toBeUndefined();
    t.run(1000);
    expect(t.glue.previewActorKey).toBe('h3');         // and it stays
    expect(t.card('h3').hoverRise(1)).toBe(0);
  });

  it('goes over to the row: the panel closes and the card lifts', () => {
    const t = rest();
    t.on('fan', 'pointerout', t.p);
    t.on('h3', 'pointerover', t.middle(t.seen('h3').screen));
    t.run(100);
    expect(t.glue.hoveredKey).toBe('h3');
    expect(t.onObjectHover.mock.calls.at(-1)).toEqual([undefined]);
    expect(t.glue.previewActorKey).toBeUndefined();
    t.run(1000);
    expect(t.onObjectHover).toHaveBeenCalledTimes(2);
    expect(t.glue.hoveredKey).toBe('h3');
  });

  it('closes the panel a while after it has left', () => {
    const t = rest();
    t.on('fan', 'pointermove', { x: 100, y: 100 });
    t.run(400);
    expect(t.glue.previewActorKey).toBeUndefined();
  });

  it('is on the row where that lies over the fan', () => {
    const t = setup(12);
    t.above();
    const { left, top, height } = t.seen('h7').world!;
    const p = { x: left + 5, y: top + height / 2 };
    const inFan = t.inner.world.pick(p) as { key: string };
    const inRow = t.scene.scene().pickAt!(p)!;
    expect(inFan.key).not.toBe(inRow);
    expect(t.card(inRow).hitBounds().left).toBeLessThan(p.x);
    // One that was read in the fan is let go of as soon as the row is over it.
    t.on('fan', 'pointermove', p);
    t.run(HOVER_DWELL_MS * 3);
    expect(t.onObjectHover).not.toHaveBeenCalled();
  });
});

describe('one press, one answer', () => {
  it('where the row and the fan are both under the pointer', () => {
    const t = setup(12, { prompt: priority(...ids(12)) });
    t.above();
    const { left, top, height } = t.seen('h7').world!;
    const p = { x: left + 5, y: top + height / 2 };
    const id = t.scene.scene().pickAt!(p)!;
    t.on(id, 'pointerdown', p);
    t.to(p.x, 400);
    t.release();
    t.release();
    expect(t.onObjectClick.mock.calls).toEqual([[id]]);
  });
});

describe('the row while the free camera is held', () => {
  const look = (t: ReturnType<typeof setup>, p: Point): void => {
    t.glue.pointer = p;
    t.glue.lookDown({ button: 2, pointerType: 'mouse' }, p);
  };
  const turn = (t: ReturnType<typeof setup>, x: number, y: number): void => {
    t.glue.pointer = { x, y };
    t.glue.lookMove({ buttons: 2 }, { x, y });
  };

  it('fades out and takes no pointer, and is back after', () => {
    const t = setup(3);
    const p = t.middle(t.seen('h1').screen);
    look(t, { x: 100, y: 100 });
    turn(t, 160, 100);
    t.glue.tick(16);
    expect(t.card('h1').alpha).toBeCloseTo(1 - 16 / ROW_FADE_MS, 9);
    expect(t.scene.scene().animating).toBe(true);
    t.run(300);                                        // the placards too
    for (const id of ids(3)) {
      expect(t.card(id).alpha).toBe(0);
      expect(t.card(id).view.eventMode).toBe('none');
      expect(t.glue.handMirrors.get(id)!.alpha).toBe(1);
      expect(t.seen(id).screen).toBeDefined();
    }
    expect(t.scene.scene().pickAt!({ x: p.x, y: 890 })).not.toBe('h1');
    expect(t.scene.scene().animating).toBe(false);
    t.glue.endLook();
    t.glue.tick(16);
    expect(t.scene.scene().animating).toBe(true);      // nothing else moves
    t.run(ROW_FADE_MS / 2 - 16);
    expect(t.card('h1').alpha).toBeGreaterThan(0.3);
    expect(t.card('h1').alpha).toBeLessThan(0.8);
    t.run(ROW_FADE_MS);
    expect(t.card('h1').alpha).toBe(1);
    expect(t.card('h1').view.eventMode).toBe('static');
    expect(t.scene.scene().pickAt!(p)).toBe('h1');
    t.run(300);
    expect(t.scene.scene().animating).toBe(false);
  });

  it('is not faded by the button alone', () => {
    const t = setup(3);
    look(t, { x: 100, y: 100 });
    turn(t, 103, 100);
    t.run(300);
    expect(t.card('h1').alpha).toBe(1);
  });

  it('comes back with a hole in it for a card already held', () => {
    const t = setup(3, { prompt: priority('h1') });
    look(t, { x: 100, y: 100 });
    turn(t, 160, 100);
    t.run(300);
    t.scene.scene().setPose!(CHAIR);
    t.run(16);
    t.glue.endLook();
    const p = t.middle(t.seen('h1').world);
    t.on('fan', 'pointerdown', p);
    t.to(p.x, 650);
    t.to(p.x, 700);
    expect(t.card('h0').alpha).toBeLessThan(0.5);
    expect(t.card('h1').alpha).toBe(1);
    expect(t.glue.screenActors.mask).toBe(t.glue.heldWindow);
    t.run(ROW_FADE_MS + 16);
    expect(t.card('h0').alpha).toBe(1);
    expect(t.glue.screenActors.mask).toBe(t.glue.heldWindow);
  });
});

describe('the fan is there with the free camera only', () => {
  const world = (t: ReturnType<typeof setup>): (ScreenAnchor | undefined)[] => ids(7).map(id => t.seen(id).world);
  const alpha = (t: ReturnType<typeof setup>): number => t.glue.handMirrors.get('h3')!.alpha;
  /** A free pose, as it begins: nothing has been drawn from it. */
  const begin = (t: ReturnType<typeof setup>): void => { t.inner.director.setFreePose(ABOVE); };
  /** Where h1 of three is in the fan from there, clear of the row. */
  const spot = (): Point => {
    const t = setup(3, { prompt: priority(...ids(3)) });
    t.above();
    const p = t.middle(t.seen('h1').world);
    expect(t.scene.scene().pickAt!(p)).toBe('h1');
    return p;
  };

  it('and at no preset view, nor between two', () => {
    const t = setup(7, { prompt: priority(...ids(7)) });
    const none = (): void => {
      expect(world(t).every(rect => rect === undefined)).toBe(true);
      expect(ids(7).some(id => t.onTable(id))).toBe(false);
    };
    none();
    for (const go of [() => t.scene.focusSeat(0), () => t.scene.focusSeat(2), () => t.scene.showTable(), () => t.scene.releaseCamera()]) {
      go();
      t.run(CAMERA_SWING_MS + 300, none);
      expect(t.scene.scene().animating).toBe(false);
    }
  });

  it('so there its place gives what is behind it', () => {
    const p = spot();
    const t = setup(3, { prompt: priority(...ids(3)) }), bare = setup(0);
    expect(t.inner.world.pick(p)).toEqual(bare.inner.world.pick(p));
    expect(t.scene.scene().pickAt!(p)).toBeUndefined();
    t.on('fan', 'pointermove', p);
    t.run(HOVER_DWELL_MS + 100);
    t.on('fan', 'pointerdown', p);
    expect(t.glue.drag).toBeUndefined();
    t.to(p.x, 400);
    t.release();
    expect(t.onObjectHover).not.toHaveBeenCalled();
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it('fades in, takes the pointer when it is all there, and rests', () => {
    const p = spot();
    const t = setup(3, { prompt: priority(...ids(3)) });
    const at = (): number => t.glue.handMirrors.get('h1')!.alpha;
    begin(t);
    const text = vi.spyOn(t.inner.world as World3D, 'sharpening', 'get').mockReturnValue(false);
    expect(t.scene.scene().animating).toBe(true);
    for (const part of [1 / 3, 2 / 3]) {
      t.glue.tick(FAN_FADE_MS / 3);
      Object.assign(t.glue.slide, { to: PLACARD_SLIDE_FREE, now: PLACARD_SLIDE_FREE, elapsed: PLACARD_SLIDE_MS });   // the fan alone moves
      expect(at()).toBeCloseTo(part, 9);
      expect(t.seen('h1').world).toBeDefined();
      expect(t.scene.scene().pickAt!(p)).toBeUndefined();
      t.on('fan', 'pointerdown', p);
      expect(t.glue.drag).toBeUndefined();
      expect(t.scene.scene().animating).toBe(true);
    }
    t.glue.tick(FAN_FADE_MS / 3 + 0.001);
    expect(at()).toBe(1);
    expect(t.scene.scene().pickAt!(p)).toBe('h1');
    text.mockRestore();
    t.run(300);                                        // the placards too
    expect(t.scene.scene().animating).toBe(false);
  });

  it.each([['Esc', 'releaseCamera'], ['a view', 'showTable']] as const)('fades out by %s, and offers nothing from the first frame', (_, leave) => {
    const p = spot();
    const t = setup(3, { prompt: priority(...ids(3)) });
    t.above();
    const at = (): number => t.glue.handMirrors.get('h1')!.alpha;
    t.scene[leave]();
    t.glue.tick(FAN_FADE_MS / 3);
    expect(at()).toBeCloseTo(2 / 3, 9);
    expect(t.onTable('h1')).toBe(true);
    expect(t.scene.scene().animating).toBe(true);
    expect(t.scene.scene().pickAt!(p)).toBeUndefined();
    t.on('fan', 'pointerdown', p);
    expect(t.glue.drag).toBeUndefined();
    t.glue.tick(2 * FAN_FADE_MS / 3 + 0.001);
    expect(at()).toBe(0);
    expect(t.onTable('h1')).toBe(false);
    expect(t.seen('h1')).not.toHaveProperty('world');
    t.run(CAMERA_SWING_MS + 300);
    expect(t.scene.scene().animating).toBe(false);
  });

  it('closes the panel of a card in it as it goes', () => {
    const t = setup(7);
    t.pose(CHAIR);
    t.on('fan', 'pointermove', t.middle(t.seen('h3').world));
    t.run(HOVER_DWELL_MS + 50);
    expect(t.glue.previewActorKey).toBe('h3');
    t.scene.releaseCamera();
    t.glue.tick(16);
    expect(t.glue.previewActorKey).toBeUndefined();
    expect(alpha(t)).toBeGreaterThan(0);
  });

  it('a card held out of it stays in the hold, and still casts', () => {
    const t = setup(7, { prompt: priority('h3') });
    t.pose(CHAIR);
    const p = t.middle(t.seen('h3').world);
    t.on('fan', 'pointerdown', p);
    t.to(p.x, p.y - 150);
    expect(t.card('h3').placement.layer).toBe(3);
    t.scene.releaseCamera();
    t.run(CAMERA_SWING_MS + 300, () => {
      expect(t.card('h3').space).toBe('world');
      expect(t.onTable('h3')).toBe(true);
      expect(t.card('h3').alpha).toBe(1);
      const { x, y } = t.middle(t.boundsOf(t.card('h3')));
      expect(Math.hypot(x - t.glue.pointer!.x, y - t.glue.pointer!.y)).toBeLessThan(1e-6);
    });
    expect(ids(7).filter(id => t.onTable(id))).toEqual(['h3']);
    t.release();
    expect(t.onObjectClick.mock.calls).toEqual([['h3']]);
    t.run(400);
    expect(ids(7).some(id => t.onTable(id))).toBe(false);   // home, in the row alone
    expect(t.card('h3').space).toBe('screen');
  });

  it('a card only pressed in it is let go of', () => {
    const t = setup(7, { prompt: priority('h3') });
    t.pose(CHAIR);
    const p = t.middle(t.seen('h3').world);
    t.on('fan', 'pointerdown', p);
    t.scene.releaseCamera();
    t.to(p.x, p.y - 150);
    expect(t.glue.drag).toBeUndefined();
    expect(t.card('h3').space).toBe('screen');
    t.release();
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });
});
