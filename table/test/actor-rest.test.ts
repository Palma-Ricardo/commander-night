// A still table must not be repainted: every CardActor says whether its next
// render would differ from its last (`needsRender`), and the scene skips the paint
// when nobody has anything new. Two ways to get that wrong — an actor that never
// comes to rest (the table repaints forever), and a change that doesn't wake it
// (the change is never drawn). Both are asserted here, per mutator.

import { Texture } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { samePreset, sameShot } from '../src/camera/camera';
import { poseOf } from '../src/camera/pose';
import type { Stance } from '../src/camera/stance';
import type { ActorPlacement } from '../src/layout/types';
import { CardActor } from '../src/render/CardActor';
import type { Projector } from '../src/scene/interaction';

const FLAT: Projector = { toScreen: p => p, scaleAt: () => 1 };
const at = (x: number, zone: ActorPlacement['zone'] = 'hand'): ActorPlacement =>
  ({ x, y: 0, rotation: 0, scale: 1, zone, faceUp: false });

const HELD: Stance = { height: 75, yaw: 0.4, pitch: -1 };

/** Run frames the way the scene does — render only on demand — and count renders. */
function rendersOver(actor: CardActor, frames: number): number {
  let n = 0;
  for (let i = 0; i < frames; i++) {
    actor.update(16);
    if (actor.needsRender) { actor.render(FLAT); n++; }
  }
  return n;
}

function restingActor(): CardActor {
  const actor = new CardActor('a', 'a', Texture.WHITE);
  actor.snapTo(at(0));
  actor.render(FLAT);
  expect(rendersOver(actor, 10)).toBe(0);
  return actor;
}

const CHANGES: Record<string, (a: CardActor) => void> = {
  setTexture: a => a.setTexture(Texture.EMPTY),
  setHighlight: a => a.setHighlight({ color: 0xff0000 }),
  snapTo: a => a.snapTo(at(50)),
  animateTo: a => a.animateTo(at(50), 300),
  seedCurrent: a => a.seedCurrent({ x: 5, y: 5, rotation: 0, scale: 1 }),
  'seedCurrent, the stance alone': a => a.seedCurrent({ x: 0, y: 0, rotation: 0, scale: 1 }, undefined, HELD),
  'snapTo, the stance alone': a => a.snapTo({ ...at(0), stance: HELD }),
  'animateTo, the stance alone': a => a.animateTo({ ...at(0), stance: HELD }, 300),
  follow: a => a.follow(at(50)),
  'follow, the stance alone': a => a.follow({ ...at(0), stance: HELD }),
  'follow, the layer alone': a => a.follow({ ...at(0), layer: 1 }),
  'follow, the zone alone': a => a.follow(at(0, 'graveyard')),
  'follow, tapped alone': a => a.follow({ ...at(0), tapped: true }),
  back: a => { a.back = Texture.EMPTY; },
  wear: a => {
    const from = new CardActor('b', 'b', Texture.WHITE);
    from.snapTo(at(0));                                    // the glow is all that differs
    from.sparkGlow(0xff0000, 200);
    a.wear(from);
  },
  land: a => a.land(),
  overshoot: a => a.overshoot(0.14),
  sparkGlow: a => a.sparkGlow(0xff0000, 200),
  sparkFlash: a => a.sparkFlash(),
  die: a => a.die(),
  chill: a => a.chill(200),
  vanish: a => a.vanish(),
  lunge: a => a.lunge(40, 0),
  hover: a => a.setHover(true),
  tapPending: a => a.setTapPending(true),
  alpha: a => { a.alpha = 0.5; },
};

describe('CardActor at rest', () => {
  for (const [name, change] of Object.entries(CHANGES)) {
    it(`${name} wakes it, and it settles again`, () => {
      const actor = restingActor();
      change(actor);
      expect(actor.needsRender).toBe(true);
      expect(rendersOver(actor, 200)).toBeGreaterThan(0);
      expect(rendersOver(actor, 50)).toBe(0);
    });
  }

  it('undoing a held state wakes it too', () => {
    for (const [hold, release] of [
      [(a: CardActor) => a.die(), (a: CardActor) => a.revive()],
      [(a: CardActor) => a.vanish(), (a: CardActor) => a.unvanish()],
      [(a: CardActor) => a.setHover(true), (a: CardActor) => a.setHover(false)],
      [(a: CardActor) => a.setTapPending(true), (a: CardActor) => a.setTapPending(false)],
      [(a: CardActor) => a.setHighlight({ color: 1 }), (a: CardActor) => a.setHighlight(undefined)],
    ] as const) {
      const actor = restingActor();
      hold(actor);
      rendersOver(actor, 200);
      expect(actor.needsRender).toBe(false);
      release(actor);
      expect(rendersOver(actor, 200)).toBeGreaterThan(0);
      expect(actor.needsRender).toBe(false);
    }
  });

  it('paints the final frame of a tween, not the one before it', () => {
    const actor = restingActor();
    actor.animateTo(at(100), 300);
    rendersOver(actor, 100);
    const b = actor.bounds();
    expect(b.left + b.width / 2).toBeCloseTo(100, 6);
  });

  it('an unchanged texture or highlight does not wake it', () => {
    const actor = restingActor();
    actor.setTexture(Texture.WHITE);
    expect(actor.needsRender).toBe(false);
    actor.setHighlight({ color: 1, selected: true });
    rendersOver(actor, 5);
    actor.setHighlight({ color: 1, selected: true });
    expect(actor.needsRender).toBe(false);
  });
});

describe('CardActor.follow and wear on a still table', () => {
  it('a follow to an equal placement does not wake it, lying or held, snapped or landed', () => {
    for (const p of [at(100), { ...at(100), stance: HELD, layer: 1 as const }]) {
      for (const arrive of [(a: CardActor) => a.snapTo(p), (a: CardActor) => a.animateTo(p, 100)]) {
        const actor = restingActor();
        arrive(actor);
        rendersOver(actor, 20);
        expect(actor.needsRender).toBe(false);
        actor.follow({ ...p, ...(p.stance && { stance: { ...p.stance } }) });
        expect(actor.needsRender).toBe(false);
      }
    }
  });

  it('wearing the same look again does not wake it', () => {
    const from = new CardActor('b', 'b', Texture.EMPTY);
    from.snapTo({ ...at(0, 'stack'), faceUp: true, stackEffect: { label: 'MODE', lines: ['Draw.'] } });
    from.setHighlight({ color: 1, selected: true });
    const actor = new CardActor('a', 'a', Texture.WHITE);
    actor.snapTo(at(0, 'stack'));
    actor.wear(from);
    expect(actor.needsRender).toBe(true);
    actor.takePose();   // as the 3D table draws it; `render` would need a canvas for the panel
    expect(actor.needsRender).toBe(false);
    actor.wear(from);
    expect(actor.needsRender).toBe(false);
  });
});

describe('samePreset', () => {
  it('compares by value on every field the projection reads', () => {
    const p = { x: 1, y: 2, scale: 3, tilt: 4 };
    expect(samePreset(p, { ...p })).toBe(true);
    for (const k of ['x', 'y', 'scale', 'tilt'] as const) expect(samePreset(p, { ...p, [k]: 9 })).toBe(false);
  });
});

describe('sameShot', () => {
  const preset = { x: 1, y: 2, scale: 0.5, tilt: 0.1 };
  const pose = poseOf(preset, { w: 1920, h: 1080 });

  it('compares the presets, and the poses once either shot has one', () => {
    expect(sameShot({ preset }, { preset: { ...preset } })).toBe(true);
    expect(sameShot({ preset }, { preset: { ...preset, x: 9 } })).toBe(false);
    expect(sameShot({ preset, pose }, { preset })).toBe(false);
    expect(sameShot({ preset }, { preset, pose })).toBe(false);
    expect(sameShot({ preset, pose }, { preset, pose: { ...pose } })).toBe(true);
    expect(sameShot({ preset, pose }, { preset, pose: { ...pose, yaw: 1 } })).toBe(false);
  });
});
