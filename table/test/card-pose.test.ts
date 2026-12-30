// The renderer-neutral pose a CardActor hands its view: the same numbers the 2D
// drawing has always used, checked without drawing anything.

import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import type { Card } from '@night/core';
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
      chrome: { pt: '2/2', ptEdge: identityColor(bear), counters: [], tapped: false, faceDown: false, stackEffect: undefined },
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

  it('words the chrome: counters by kind, a stack effect, nothing on a face-down card', () => {
    const counters = [{ name: '+1/+1', count: 2 }, { name: 'charge', count: 3 }, { name: 'oil', count: 0 }];
    const land = mkCard('Mine', ['LAND'], { power: '0', toughness: '0', counters });
    const chrome = actorAt(at(), land).pose().chrome;
    expect(chrome.counters).toEqual(['+2/+2', '3× charge']);
    expect(chrome.pt).toBeUndefined();

    const stackEffect = { label: 'ABILITY', lines: ['Draw a card.'] };
    expect(actorAt(at({ zone: 'stack', stackEffect }), bear).pose().chrome)
      .toMatchObject({ stackEffect, counters: [], tapped: false });

    const hidden = actorAt(at({ faceUp: false, tapped: true })).pose();
    expect(hidden.chrome).toMatchObject({ faceDown: true, tapped: false });
    expect(hidden.tint).toBe(0x8b8b8b);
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
    expect(actor.pose().chrome.counters).toEqual(['1× charge']);
    expect(actor.needsRender).toBe(true);
  });
});
