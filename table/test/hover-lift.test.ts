// The hand hover-lift geometry (§9), `.hover` lift and scale.
// The one property that matters for feel is the no-flicker invariant: the lifted
// card's *bottom* edge must never rise above its resting bottom, or it slides up
// out from under the pointer that triggered the hover — dropping :hover, lowering
// the card, re-entering, and oscillating. Asserted here without Pixi.

import { Texture } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import type { ActorSpace } from '../src/layout/types';
import { CardActor, handHoverLift } from '../src/render/CardActor';
import type { Projector } from '../src/scene/interaction';

const TEX_H = 300;   // a card texture's native height (portrait tier)
const SCALE = 0.8;

/** The card's bottom edge (own-space y, card centred at 0) at hover amount `amt`. */
function bottomEdge(amt: number): number {
  const { scale, lift } = handHoverLift(TEX_H, SCALE, amt);
  return -lift + (TEX_H * scale) / 2;   // centre shifts up by `lift`, half-height grows
}

describe('handHoverLift', () => {
  it('at rest it is a no-op — no grow, no lift', () => {
    expect(handHoverLift(TEX_H, SCALE, 0)).toEqual({ scale: SCALE, lift: 0 });
  });

  it('grows the card toward 1.6× and raises it', () => {
    const full = handHoverLift(TEX_H, SCALE, 1);
    expect(full.scale).toBeCloseTo(SCALE * 1.6, 6);
    expect(full.lift).toBeGreaterThan(0);
  });

  it('NO FLICKER: the bottom edge never rises above rest, at any hover amount', () => {
    const rest = bottomEdge(0);
    for (let amt = 0; amt <= 1.0001; amt += 0.05) {
      expect(bottomEdge(amt)).toBeGreaterThanOrEqual(rest - 1e-9);
    }
  });

  it('NO FLICKER holds past full hover, where the #13 wheel zoom lives', () => {
    // Alt+wheel drives the hover amount past 1 to zoom a hand card in place (the
    // hand reads by lift, never by preview panel). The invariant is the same one,
    // and it survives because bottom = texH·scale·(0.5 + (GROW/2 − LIFT)·amt) is
    // monotonically increasing while LIFT ≤ GROW/2 — so it can't flicker at ANY
    // zoom, not merely up to the resting cap. Swept past HAND_ZOOM_MAX (4, raised
    // from 2.5 on 2026-07-30) so the ceiling stays a taste call and never a safety
    // one: raising it again needs no thought about flicker.
    const rest = bottomEdge(0);
    for (let amt = 0; amt <= 5.0001; amt += 0.1) {
      expect(bottomEdge(amt)).toBeGreaterThanOrEqual(rest - 1e-9);
    }
    expect(handHoverLift(TEX_H, SCALE, 4).scale).toBeGreaterThan(handHoverLift(TEX_H, SCALE, 1).scale);
  });

  it('the lift is monotonic in the hover amount (a smooth rise, never a dip)', () => {
    let prev = -Infinity;
    for (let amt = 0; amt <= 1.0001; amt += 0.1) {
      const { lift } = handHoverLift(TEX_H, SCALE, amt);
      expect(lift).toBeGreaterThanOrEqual(prev);
      prev = lift;
    }
  });
});

describe('hand card hit footprint', () => {
  // Nothing like the identity, so own-space numbers can't pass for screen px.
  const FELT: Projector = { toScreen: p => ({ x: 500 + p.x / 4, y: 300 + p.y / 8 }), scaleAt: () => 0.25 };
  const SCREEN: Projector = { toScreen: p => p, scaleAt: () => 1 };

  function handActor(space: ActorSpace, proj: Projector): CardActor {
    const actor = new CardActor('a', 'a', Texture.WHITE);
    actor.space = space;
    actor.snapTo({ x: 800, y: 1200, rotation: 0.3, scale: 90, zone: 'hand', faceUp: space === 'screen' });
    actor.render(proj);
    return actor;
  }

  it('a face-down hand on the felt is hit where it is drawn, not at its world numbers', () => {
    const actor = handActor('world', FELT);
    expect(actor.hitBounds()).toEqual(actor.bounds());
    // Like any other felt card: the mesh's own hit test, no override rectangle.
    expect(actor.view.hitArea).toBeNull();
  });

  it('refuses the box of a table card that another renderer drew', () => {
    const actor = handActor('world', FELT);
    actor.takePose();
    expect(() => actor.hitBounds()).toThrow(/cardQuad/);
    expect(() => actor.bounds()).toThrow(/cardQuad/);
  });

  it('your own hand keeps its resting footprint while the hover enlarges it', () => {
    const actor = handActor('screen', SCREEN);
    const rest = actor.hitBounds();
    const drawn = actor.bounds();
    actor.setHover(true);
    for (let i = 0; i < 60; i++) actor.update(16);
    actor.render(SCREEN);
    expect(actor.bounds().height).toBeGreaterThan(drawn.height);
    expect(actor.hitBounds()).toEqual(rest);
    expect(actor.view.hitArea).toMatchObject({ x: rest.left, y: rest.top, width: rest.width, height: rest.height });
  });
});
