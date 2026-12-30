// Pings on the table side: what the pointer is on, where a ripple is drawn, and
// which entries of the pings store still need drawing.

import { createPingsStore, seatColor, type Ping, type PingTarget } from '@night/core';
import { View3D } from '@pixi/3d';
import { Texture, TextureSource } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { worldToScreen } from '../src/camera/camera';
import { followPings } from '../src/chrome/pings';
import { seatPointToWorld } from '../src/layout/seat-point';
import { seatLayouts, WORLD } from '../src/layout/world';
import type { Point } from '../src/layout/types';
import type { CardActor } from '../src/render/CardActor';
import type { Effects } from '../src/render/Effects';
import { World3D } from '../src/render/world3d/World3D';
import { fourSeats, mkCard } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const SEAT_POINT: PingTarget = { seat: 'p2', u: 0.4, v: 0.6 };
const ping = (n: number, target: PingTarget = SEAT_POINT): Ping => ({ n, playerId: 'p3', target });

function table() {
  const state = fourSeats();
  state.stack = [{ id: 's1', controllerId: 'p2', kind: 'spell', text: [], card: mkCard('Shock', ['INSTANT'], { id: 'shock' }) }];
  state.players[1]!.topCard = mkCard('Known Top', ['SORCERY'], { id: 'top' });
  const m = mountScene();
  const { scene } = m;
  scene.present(state, []);
  m.settle();
  const inner = m.inner as unknown as {
    pointer?: Point; world: { effects: Effects }; actors: Map<string, CardActor>;
    director: typeof m.inner.director;
    handleActorOver(a: CardActor, e: unknown): void;
  };
  const toScreen = (p: Point) => worldToScreen(inner.director.cameraPreset(), p);
  /** Rest the pointer on an actor, as Pixi would report it. */
  const hover = (a: CardActor): void => {
    const b = m.boundsOf(a);
    inner.pointer = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    inner.handleActorOver(a, { pointerType: 'mouse', buttons: 0 });
  };
  const actor = (find: (a: CardActor) => boolean) => [...inner.actors.values()].find(find)!;
  return { state, scene, inner, toScreen, hover, actor };
}

/** My hand floats in sight of a camera in my chair. */
function table3d() {
  const image = (): Texture => new Texture({ source: new TextureSource({ width: 8, height: 8 }) });
  const world = new World3D({
    bakeFelt: image, roomImages: () => ({ floor: image(), wall: image() }), labelTexture: image,
    bake: () => ({ texture: image(), rect: { x: 0, y: 0, w: 8, h: 8 } }), resolution: () => 1, now: () => 0, lookHeld: () => false,
  }, () => new View3D({ width: 1920, height: 1080 }));
  const m = mountScene(cardFace(), { renderer: '3d', world });
  const state = fourSeats();
  state.me.hand = [mkCard('Shock', ['INSTANT'], { id: 'mine' })];
  m.scene.present(state, []);
  m.settle();
  m.scene.scene().setPose!({ eye: { x: 658, y: 420, z: 2100 }, yaw: 0, pitch: -0.61, fovY: 0.87 });
  m.settle();
  const glue = m.scene as unknown as {
    pointer?: Point; pointerOverKey?: string; handleActorOver(a: CardActor, e: unknown, inFan: boolean): void;
  };
  return { ...m, glue, id: 'mine' };
}

describe('pingTargetAtPointer', () => {
  it.each(['battlefield', 'graveyard', 'exile', 'command', 'stack'])('names a card in the %s zone', zone => {
    const t = table();
    const a = t.actor(x => x.placement.zone === zone);
    t.hover(a);
    expect(t.scene.pingTargetAtPointer()).toEqual({ card: a.objectId });
  });

  it.each(['p1', 'p2'])('is nothing over a card in the hand of %s', owner => {
    const t = table();
    t.hover(t.actor(a => a.placement.zone === 'hand'
      && (owner === 'p1' ? a.space === 'screen' : a.placement.ownerId === owner)));
    expect(t.scene.pingTargetAtPointer()).toBeUndefined();
  });

  it('is nothing over my hand on the 3D table, also once it is being read', () => {
    const t = table3d();
    const { left, top, width, height } = t.scene.scene().actors.find(a => a.objectId === t.id)!.world!;
    t.glue.pointer = { x: left + width / 2, y: top + height / 2 };
    expect(t.inner.world.pick(t.glue.pointer)).toMatchObject({ kind: 'card' });
    expect(t.scene.pingTargetAtPointer()).toBeUndefined();
    t.glue.handleActorOver([...t.inner.actors.values()].find(a => a.objectId === t.id)!, { pointerType: 'mouse', buttons: 0 }, true);
    expect(t.glue.pointerOverKey).toBeDefined();
    expect(t.scene.pingTargetAtPointer()).toBeUndefined();
  });

  it('is the felt point over a revealed library card, never its id', () => {
    const t = table();
    t.hover(t.actor(a => a.objectId === 'top'));
    expect(t.scene.pingTargetAtPointer()).toMatchObject({ seat: 'p2' });
  });

  it('is the seat-relative point over bare felt', () => {
    const t = table();
    t.inner.pointer = t.toScreen(seatPointToWorld(seatLayouts(t.state), { seat: 'p2', u: 0.02, v: 0.02 })!);
    const target = t.scene.pingTargetAtPointer() as { seat: string; u: number; v: number };
    expect(target.seat).toBe('p2');
    expect(target.u).toBeCloseTo(0.02, 6);
    expect(target.v).toBeCloseTo(0.02, 6);
  });

  it('is nothing on the rail or with the pointer off the canvas', () => {
    const t = table();
    t.inner.pointer = t.toScreen({ x: WORLD.w / 2, y: 10 });
    expect(t.scene.pingTargetAtPointer()).toBeUndefined();
    t.inner.pointer = undefined;
    expect(t.scene.pingTargetAtPointer()).toBeUndefined();
  });
});

describe('showPing', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const shown = (target: (t: ReturnType<typeof table>) => PingTarget, playerId = 'p3') => {
    const t = table();
    const ripple = vi.spyOn(t.inner.world.effects, 'pingRipple');
    t.scene.showPing({ n: 1, playerId, target: target(t) }, t.state);
    return { ...t, calls: ripple.mock.calls };
  };

  it('ripples on the card, in the color of the pinger', () => {
    const { calls, state, actor } = shown(t => ({ card: t.state.players[1]!.battlefield[0]!.id }));
    const { x, y } = actor(a => a.objectId === state.players[1]!.battlefield[0]!.id).placement;
    expect(calls).toEqual([[{ x, y }, seatColor(state, 'p3')]]);
  });

  it('ripples on the table point', () => {
    const { calls, state } = shown(() => SEAT_POINT);
    expect(calls).toEqual([[seatPointToWorld(seatLayouts(state), SEAT_POINT as never), seatColor(state, 'p3')]]);
  });

  it('ripples on the placard of the pinger for a card with no place on the felt', () => {
    const { calls, state } = shown(() => ({ card: 'gone' }));
    const { placard } = seatLayouts(state).find(s => s.player.id === 'p3')!;
    expect(calls).toEqual([[
      { x: placard.x + placard.w / 2, y: placard.y + placard.h / 2 }, seatColor(state, 'p3'),
    ]]);
  });

  it('draws nothing for a seat that is not at the table', () => {
    expect(shown(() => ({ seat: 'nobody', u: 0, v: 0 })).calls).toEqual([]);
  });

  it.each([[true, 0], [false, 1]])('with the tab hidden %s, draws %i ripples', (hidden, count) => {
    vi.stubGlobal('document', { hidden });
    expect(shown(() => SEAT_POINT).calls).toHaveLength(count);
  });

  it('leaves no effect behind once the ripple has run', () => {
    const { inner } = shown(() => SEAT_POINT);
    expect(inner.world.effects.active).toBe(true);
    for (let i = 0; i < 100; i++) inner.director.tick(16);
    expect(inner.world.effects.active).toBe(false);
  });
});

describe('followPings', () => {
  const follow = (...before: Ping[]) => {
    const store = createPingsStore();
    store.setState({ pings: before, count: before.length });
    const drawn: number[] = [];
    const stop = followPings(store, p => drawn.push(p.n));
    const push = (n: number) => store.setState(s => ({ pings: [...s.pings, ping(n)].slice(-16), count: n }));
    return { store, drawn, stop, push };
  };

  it('skips what was there before it, then draws each ping once', () => {
    const f = follow(ping(1), ping(2));
    f.push(3);
    f.push(4);
    f.store.setState({ count: 4 });   // a change that adds none
    expect(f.drawn).toEqual([3, 4]);
    f.stop();
    f.push(5);
    expect(f.drawn).toEqual([3, 4]);
  });

  it('starts over when a new game resets the count', () => {
    const f = follow(ping(1), ping(2));
    f.store.setState({ pings: [], count: 0 });
    f.push(1);
    f.push(2);
    expect(f.drawn).toEqual([1, 2]);
  });
});
