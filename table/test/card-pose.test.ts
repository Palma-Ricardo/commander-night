// The renderer-neutral pose a CardActor hands its view: the same numbers the 2D
// drawing has always used, checked without drawing anything.

import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import type { Card } from '@night/core';
import { LYING, type Stance } from '../src/camera/stance';
import type { ActorPlacement } from '../src/layout/types';
import { TAP_ANGLE } from '../src/layout/world';
import { CardActor, handHoverLift } from '../src/render/CardActor';
import { identityColor } from '../src/render/textures';
import { mkCard } from './helpers';

const W = 200;
const H = 280;
const mkTexture = (w = W, h = H): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });

const at = (o: Partial<ActorPlacement> = {}): ActorPlacement =>
  ({ x: 300, y: 400, rotation: 0, scale: 0.5, zone: 'battlefield', faceUp: true, ...o });

function actorAt(placement: ActorPlacement, card?: Card, texture = mkTexture()): CardActor {
  const actor = new CardActor('k', 'id', texture);
  actor.card = card;
  actor.snapTo(placement);
  return actor;
}

const bear = mkCard('Bear', ['CREATURE'], { power: '2', toughness: '2' });

describe('CardActor.pose', () => {
  it('a resting card is its placement and nothing else', () => {
    const texture = mkTexture();
    expect(actorAt(at(), bear, texture).pose()).toEqual({
      x: 300, y: 400, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0,
      height: 0, yaw: 0, pitch: -Math.PI / 2, layer: 0,
      stretch: { x: 1, y: 1 }, texture, tint: 0xffffff, alpha: 1, fade: 1, flash: 0,
      glow: undefined, highlight: undefined,
      chrome: { pt: '2/2', ptEdge: identityColor(bear), counters: false, tapped: false, faceDown: false, stackEffect: undefined },
    });
  });

  it('a tapped card is turned, dimmed and marked', () => {
    const pose = actorAt(at({ rotation: TAP_ANGLE, tapped: true }), bear).pose();
    expect(pose.rotation).toBe(TAP_ANGLE);
    expect(pose.tint).toBe(0x8b8b8b);
    expect(pose.chrome.tapped).toBe(true);
  });

  it('a queued tap shows the turn see-through, not dimmed', () => {
    const actor = actorAt(at(), bear);
    actor.setTapPending(true);
    actor.update(1000);
    const pose = actor.pose();
    expect(pose.rotation).toBeCloseTo(TAP_ANGLE, 10);
    expect(pose).toMatchObject({ fade: 0.5, alpha: 1, tint: 0xffffff });
    expect(pose.chrome.tapped).toBe(false);
  });

  it('a card mid-arc carries the bow as lift, apart from its place on the table', () => {
    const actor = actorAt(at({ x: 0, y: 0 }));
    actor.animateTo(at({ x: 100, y: 200 }), 300, 60);
    actor.update(100);
    const t = 1 - (1 - 1 / 3) ** 3;   // ease-out cubic, a third of the way through
    const pose = actor.pose();
    expect(pose.x).toBeCloseTo(100 * t, 6);
    expect(pose.y).toBeCloseTo(200 * t, 6);
    expect(pose.lift).toBeCloseTo(60 * Math.sin(Math.PI * t), 6);
    expect(pose.lift).toBeGreaterThan(0);

    actor.update(300);
    expect(actor.pose().lift).toBeCloseTo(0, 9);
  });

  it('a hovered hand card grows and lifts, and remembers its resting scale', () => {
    const actor = actorAt(at({ zone: 'hand' }));
    actor.setHover(true);
    actor.update(1000);
    const grown = handHoverLift(H, 0.5, 1);
    expect(actor.pose()).toMatchObject({ y: 400, scale: grown.scale, lift: grown.lift, restScale: 0.5 });
  });

  it('a dimmed seat dims the whole card; the exile fade is the face alone', () => {
    const actor = actorAt(at());
    actor.alpha = 0.4;                 // how the scene dims a seat
    expect(actor.pose()).toMatchObject({ alpha: 0.4, fade: 1 });
    actor.chill(200);
    expect(actor.pose()).toMatchObject({ alpha: 0.4, fade: 0.55 });
  });

  it('a highlighted target glows; a chosen one harder and filled, an unpayable one less', () => {
    const actor = actorAt(at());
    const haloFor = (spec: Parameters<CardActor['setHighlight']>[0]) => {
      actor.setHighlight(spec);
      return actor.pose().highlight;
    };
    expect(haloFor({ color: 0x7aa2f7 })).toEqual({ color: 0x7aa2f7, width: 1, pulse: 1, fill: 0 });
    expect(haloFor({ color: 0x7aa2f7, selected: true })).toEqual({ color: 0x7aa2f7, width: 1, pulse: 1.35, fill: 0.26 });
    expect(haloFor({ color: 0xe0af68, dim: true })).toEqual({ color: 0xe0af68, width: 1, pulse: 0.42, fill: 0 });
    expect(haloFor(undefined)).toBeUndefined();
  });

  it('impulses land in their own channels: squash, glow, flash, lunge', () => {
    const actor = actorAt(at());
    actor.land();
    actor.sparkGlow(0x00ff00);
    actor.sparkFlash();
    expect(actor.pose()).toMatchObject({
      stretch: { x: 1.16, y: 0.74 }, glow: { color: 0x00ff00, amount: 1 }, flash: 1,
    });
    actor.lunge(40, -20, 320);
    actor.update(160);
    const f = Math.sin(Math.PI * 0.5 ** 0.72);
    expect(actor.pose().x).toBeCloseTo(300 + 40 * f, 6);
    expect(actor.pose().y).toBeCloseTo(400 - 20 * f, 6);
  });

  it('says what the chrome is: whether there are counters, a stack effect, nothing on a face-down card', () => {
    const counters = [{ name: '+1/+1', count: 2 }, { name: 'charge', count: 3 }, { name: 'oil', count: 0 }];
    const land = mkCard('Mine', ['LAND'], { power: '0', toughness: '0', counters });
    const chrome = actorAt(at(), land).pose().chrome;
    expect(chrome.counters).toBe(true);
    const spent = mkCard('Mine', ['LAND'], { counters: [{ name: 'oil', count: 0 }] });
    expect(actorAt(at(), spent).pose().chrome.counters).toBe(false);
    expect(chrome.pt).toBeUndefined();

    const stackEffect = { label: 'ABILITY', lines: ['Draw a card.'] };
    expect(actorAt(at({ zone: 'stack', stackEffect }), bear).pose().chrome)
      .toMatchObject({ stackEffect, counters: false, tapped: false });

    const hidden = actorAt(at({ faceUp: false, tapped: true })).pose();
    expect(hidden.chrome).toMatchObject({ faceDown: true, tapped: false });
    expect(hidden.tint).toBe(0x8b8b8b);
  });

  describe('what the P/T slot says, and which counters it leaves to the pip', () => {
    // As XMage ships them: "0" for every number the card does not have.
    const zeros = { power: '0', toughness: '0', loyalty: '0', defense: '0' };
    const loyalty = { name: 'loyalty', count: 4 }, charge = { name: 'charge', count: 1 };
    const chromeOf = (types: string[], over: Partial<Card>) => actorAt(at(), mkCard('X', types, { ...zeros, ...over })).pose().chrome;

    it('a planeswalker shows its loyalty, and no pip for that alone', () => {
      expect(chromeOf(['PLANESWALKER'], { loyalty: '4', counters: [loyalty] })).toMatchObject({ pt: '4', counters: false });
      expect(chromeOf(['PLANESWALKER'], { loyalty: '4', counters: [{ name: 'Loyalty', count: 4 }] }).counters).toBe(false);
    });

    it('a planeswalker keeps the pip for a counter of another kind', () => {
      expect(chromeOf(['PLANESWALKER'], { loyalty: '4', counters: [loyalty, charge] })).toMatchObject({ pt: '4', counters: true });
      expect(chromeOf(['PLANESWALKER'], { loyalty: '4', counters: [loyalty, { ...charge, count: 0 }] }).counters).toBe(false);
      expect(chromeOf(['PLANESWALKER'], { loyalty: '4', counters: [{ name: 'defense', count: 1 }] }).counters).toBe(true);
    });

    it('a battle shows its defense, and no pip for that alone', () => {
      const defense = { name: 'defense', count: 5 };
      expect(chromeOf(['BATTLE'], { defense: '5', counters: [defense] })).toMatchObject({ pt: '5', counters: false });
      expect(chromeOf(['BATTLE'], { defense: '5', counters: [defense, charge] }).counters).toBe(true);
    });

    it('a creature shows power and toughness and any counter, also when it is a planeswalker', () => {
      const body = { power: '3', toughness: '2', loyalty: '4', counters: [loyalty] };
      expect(chromeOf(['CREATURE'], body)).toMatchObject({ pt: '3/2', counters: true });
      expect(chromeOf(['CREATURE', 'PLANESWALKER'], body)).toMatchObject({ pt: '3/2', counters: true });
    });

    it('any other card shows nothing there', () => {
      expect(chromeOf(['ENCHANTMENT'], { counters: [loyalty] })).toMatchObject({ pt: undefined, counters: true });
    });

    it('a change of loyalty redraws it', () => {
      const texture = mkTexture();
      const walker = (n: number): Card => mkCard('X', ['PLANESWALKER'], { ...zeros, loyalty: `${n}`, counters: [{ ...loyalty, count: n }] });
      const actor = actorAt(at(), walker(4), texture);
      actor.card = walker(3);
      actor.setTexture(texture);
      expect(actor.pose().chrome.pt).toBe('3');
    });
  });

  it('a chrome change alone wakes a card at rest; an identical refresh keeps the same object', () => {
    const texture = mkTexture();
    const actor = actorAt(at(), mkCard('Rock', ['ARTIFACT']), texture);
    const flat = { toScreen: (p: { x: number; y: number }) => p, scaleAt: () => 1 };
    actor.render(flat);
    expect(actor.needsRender).toBe(false);
    const before = actor.pose().chrome;

    actor.setTexture(texture);
    expect(actor.pose().chrome).toBe(before);
    expect(actor.needsRender).toBe(false);

    actor.card = mkCard('Rock', ['ARTIFACT'], { counters: [{ name: 'charge', count: 1 }] });
    actor.setTexture(texture);
    expect(actor.pose().chrome.counters).toBe(true);
    expect(actor.needsRender).toBe(true);
  });
});

const DEG = Math.PI / 180;
const FRAME = 10;   // ms

/** The poses of `ms` milliseconds of frames, `before` run ahead of each. */
function film(actor: CardActor, ms: number, before: (frame: number) => void = () => {}) {
  return Array.from({ length: ms / FRAME }, (_, i) => {
    before(i + 1);
    actor.update(FRAME);
    return actor.pose();
  });
}

describe('CardActor stance', () => {
  const HELD: Stance = { height: 75, yaw: 0, pitch: -75 * DEG };

  it('a card stands up along the tween, on the same curve as its place', () => {
    const actor = actorAt(at({ x: 0 }));
    actor.animateTo(at({ x: 100, stance: HELD, layer: 2 }), 200);
    expect(actor.pose()).toMatchObject({ ...LYING, layer: 2 });   // over the rest from the first frame
    let last = actor.pose();
    for (const pose of film(actor, 200)) {
      expect(pose.height).toBeGreaterThan(last.height);
      expect(pose.pitch).toBeGreaterThan(last.pitch);
      expect(pose.yaw).toBe(0);
      expect(pose.height).toBeCloseTo(0.75 * pose.x, 9);
      expect(pose.pitch).toBeCloseTo((-90 + 0.15 * pose.x) * DEG, 9);
      last = pose;
    }
    expect(last).toMatchObject(HELD);
    expect(actor.stanceNow).toEqual(HELD);
    expect(actor.animating).toBe(false);

    actor.animateTo(at({ x: 0 }), 200);
    expect(actor.pose()).toMatchObject({ ...HELD, layer: 0 });
    film(actor, 200);
    expect(actor.stanceNow).toEqual(LYING);
  });

  it('a card on its way to the table remembers the layer it left, until it lands', () => {
    const actor = actorAt(at({ x: 0, layer: 1 }));
    expect(actor.pose().leaving).toBeUndefined();
    actor.animateTo(at({ x: 100 }), 200);
    for (const pose of film(actor, 200).slice(0, -1)) expect(pose).toMatchObject({ layer: 0, leaving: 1 });
    expect(actor.pose()).not.toHaveProperty('leaving');

    actor.animateTo(at({ x: 0, layer: 1 }), 200);
    expect(actor.pose()).not.toHaveProperty('leaving');
    film(actor, 200);
    actor.animateTo(at({ x: 100 }), 200);
    film(actor, 100);
    actor.animateTo(at({ x: 200 }), 200);                  // sent elsewhere in the air
    actor.follow(at({ x: 210 }));
    expect(actor.pose()).toMatchObject({ layer: 0, leaving: 1 });
    actor.snapTo(at({ x: 100 }));
    expect(actor.pose()).not.toHaveProperty('leaving');
  });

  it('yaw goes the short way round', () => {
    const actor = actorAt(at({ stance: { ...LYING, yaw: 3 } }));
    actor.animateTo(at({ stance: { ...LYING, yaw: -3 } }), 200);
    let last = 3, turned = 0;
    for (const { yaw } of film(actor, 200)) {
      expect(Math.cos(yaw)).toBeLessThanOrEqual(Math.cos(3) + 1e-12);   // near ±π throughout
      turned += Math.abs(Math.atan2(Math.sin(yaw - last), Math.cos(yaw - last)));
      last = yaw;
    }
    expect(turned).toBeCloseTo(2 * Math.PI - 6, 9);
    expect(last).toBe(-3);
  });

  it('snapTo and seedCurrent set it at once; a seed without one keeps it', () => {
    const actor = actorAt(at({ stance: HELD }));
    expect(actor.pose()).toMatchObject(HELD);
    actor.seedCurrent({ x: 1, y: 2, rotation: 0, scale: 1 });
    expect(actor.stanceNow).toEqual(HELD);
    const other = { height: 9, yaw: 1, pitch: -1 };
    actor.seedCurrent({ x: 1, y: 2, rotation: 0, scale: 1 }, 0, other);
    expect(actor.stanceNow).toEqual(other);
    actor.snapTo(at());
    expect(actor.stanceNow).toEqual(LYING);
  });
});

describe('CardActor.follow', () => {
  it('mid-tween it arrives on time, and no frame goes further than the target did', () => {
    const start = at({ x: 0, y: 0 });
    const goal = (moved: number) => at({
      x: 100 + moved, y: 0, stance: { height: 50 + moved, yaw: 1 + moved / 100, pitch: -1 + moved / 100 },
    });
    const plain = actorAt(start);
    plain.animateTo(goal(0), 200);
    const steps = film(plain, 200);
    const actor = actorAt(start);
    actor.animateTo(goal(0), 200);
    const poses = film(actor, 200, frame => {
      expect(actor.animating).toBe(true);
      actor.follow(goal(2 * frame));
    });

    poses.forEach((pose, i) => {
      const moved = pose.x - (poses[i - 1]?.x ?? 0);
      const plainly = steps[i]!.x - (steps[i - 1]?.x ?? 0);
      expect(moved).toBeGreaterThan(0);
      expect(moved).toBeLessThanOrEqual(plainly + 2 + 1e-9);
    });
    expect(actor.animating).toBe(false);
    expect(actor.pos.x).toBeCloseTo(140, 9);
    expect(actor.stanceNow).toEqual(goal(40).stance);
  });

  it('ends in the same place at any frame rate', () => {
    // The target moves with time, 0.2 a ms, as the camera does.
    const run = (dt: number) => {
      const actor = actorAt(at({ x: 0 }));
      actor.animateTo(at({ x: 100 }), 240);
      for (let t = dt; t <= 120; t += dt) { actor.follow(at({ x: 100 + 0.2 * t })); actor.update(dt); }
      return actor.pos.x;
    };
    expect(run(8)).toBeCloseTo(run(24), 9);
    expect(run(8)).toBeCloseTo(100 * 0.875 + 24, 9);
  });

  it('a half turn keeps the side it set out on while its target moves', () => {
    for (const by of [0.01, -0.01]) {
      const actor = actorAt(at());
      actor.animateTo(at({ stance: { ...LYING, yaw: Math.PI } }), 200);
      let last = 0;
      for (const { yaw } of film(actor, 190, frame =>
        actor.follow(at({ stance: { ...LYING, yaw: Math.PI + by * frame } })))) {
        expect(Math.abs(yaw - last)).toBeLessThan(0.5);
        last = yaw;
      }
      expect(last).toBeGreaterThan(2.9);
    }
  });

  it('a target whose yaw wraps does not turn the card round', () => {
    const actor = actorAt(at({ stance: { ...LYING, yaw: 3 } }));
    actor.animateTo(at({ stance: { ...LYING, yaw: 3.1 } }), 200);
    actor.update(100);
    actor.follow(at({ stance: { ...LYING, yaw: -3.1 } }));   // 0.083 further on
    expect(actor.stanceNow.yaw).toBeCloseTo(3.0875 + 2 * Math.PI - 6.2, 9);
    actor.update(100);
    expect(actor.stanceNow.yaw).toBe(-3.1);
  });

  it('at rest it is there at once', () => {
    const actor = actorAt(at());
    const stance = { height: 6, yaw: 2, pitch: -1 };
    actor.follow(at({ x: 7, y: 8, rotation: 0.1, scale: 0.7, stance, layer: 1 }));
    expect(actor.pose()).toMatchObject({ x: 7, y: 8, rotation: 0.1, scale: 0.7, ...stance, layer: 1 });
    expect(actor.animating).toBe(false);
  });

  it('a smaller target mid-tween never makes the card less than nothing', () => {
    const actor = actorAt(at({ scale: 0.1 }));
    actor.animateTo(at({ scale: 1 }), 200);
    actor.update(FRAME);
    actor.follow(at({ scale: 0.2 }));
    for (const { scale } of film(actor, 190)) expect(scale).toBeGreaterThan(0.1);
    expect(actor.scaleNow).toBeCloseTo(0.2, 9);
  });
});

describe('CardActor.wear', () => {
  it('a mirror takes the look and the identity, and keeps its own place', () => {
    const stackEffect = { label: 'ABILITY', lines: ['Draw a card.'] };
    const from = actorAt(at({ zone: 'stack', stackEffect }), bear);
    from.setHighlight({ color: 0x7aa2f7, selected: true });
    from.clickable = true;
    from.sparkGlow(0x00ff00, 100);
    const mirror = new CardActor('m', undefined, mkTexture());
    mirror.snapTo(at({ x: 9, zone: 'stack', faceUp: false }));

    const alike = () => {
      const { texture, highlight, glow, chrome } = from.pose();
      expect(mirror.pose()).toMatchObject({ x: 9, highlight, glow, chrome });
      expect(mirror.pose().texture).toBe(texture);
    };
    mirror.wear(from);
    alike();
    expect(mirror).toMatchObject({ card: bear, objectId: 'id', clickable: true });
    for (const actor of [from, mirror]) { actor.update(100); actor.update(100); }   // past the hold: both fade alike
    expect(from.pose().glow!.amount).toBeLessThan(1);
    alike();

    from.setHighlight(undefined);
    from.clickable = false;
    from.update(1000);
    mirror.wear(from);
    expect(mirror.pose()).toMatchObject({ highlight: undefined, glow: undefined });
    expect(mirror.clickable).toBe(false);
  });

  it('a back is drawn on the reverse once it has one', () => {
    const actor = actorAt(at());
    expect(actor.pose().back).toBeUndefined();
    const back = mkTexture();
    actor.back = back;
    expect(actor.pose().back).toBe(back);
  });
});
