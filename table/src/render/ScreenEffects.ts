// The effects that cover the screen rather than sit on the table (design §9): the
// phase ribbon, the life-loss vignette, and the screen-shake impulse. The scene owns
// them whatever draws the table. `view` is a fixed overlay on top of everything; the
// shake is an offset the scene reads and applies to the whole stage.

import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import type { Point, Size } from '../layout/types';
import { FREE_TREE } from './free';

/** One live overlay. */
interface Fx {
  readonly node: Container;
  /** Advance by `dtMs`; the node's opacity now, or undefined once it has run out. */
  step(dtMs: number): number | undefined;
}

/** The live phase ribbon: one band, re-labelled in place as phases advance. */
interface Ribbon { band: Container; bg: Graphics; label: Text; t: number }

// Phase-ribbon geometry + clock. It reads as prose, so it holds far longer than a
// particle: fade in, a long steady hold, fade out.
const RIBBON_H = 42;
const RIBBON_TTL = 1700;
const RIBBON_IN = 180;
const RIBBON_OUT = 300;
// Phases that are superseded inside this window never render at all, and a label
// already up holds RIBBON_DWELL before it can be relabelled. XMage walks
// untap→upkeep→draw→main in one burst, so without them the ribbon strobes through
// two or three labels before settling. Last-in wins while we wait, so the ribbon
// never trails the game by more than one dwell.
const RIBBON_COALESCE = 170;
const RIBBON_DWELL = 520;
/** The most the shake moves the stage, in screen px either way. */
export const SHAKE_MAX = 22;
const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);

/** Fade in, long hold, fade out — the ribbon's whole envelope, by age in ms. */
const ribbonAlpha = (t: number): number => clamp01(
  t < RIBBON_IN ? t / RIBBON_IN
    : t > RIBBON_TTL - RIBBON_OUT ? (RIBBON_TTL - t) / RIBBON_OUT : 1);

export class ScreenEffects {
  readonly view = new Container();
  private readonly list: Fx[] = [];
  private shake = 0;          // current shake amplitude in screen px, decays each frame
  private kicks = 0;          // varies the wobble's phase from one shake to the next
  // The phase ribbon is a *single* slot, not a spawn: a second phase reuses the
  // live band (swap the label, restart the hold) instead of stacking another
  // translucent slab and a second label on top of the first.
  private ribbon?: Ribbon;
  private pendingRibbon?: { text: string; viewport: Size; inset: number; wait: number };

  constructor() {
    this.view.eventMode = 'none';
  }

  private add(fx: Fx): void {
    fx.node.alpha = fx.step(0) ?? 0;   // never a frame at full strength first
    this.view.addChild(fx.node);
    this.list.push(fx);
  }

  /** Advance every effect; drop the finished ones. Also decays the shake. */
  update(dtMs: number): void {
    this.advancePendingRibbon(dtMs);
    this.shake *= Math.exp(-dtMs / 90);
    if (this.shake < 0.3) this.shake = 0;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const { node, step } = this.list[i]!;
      const alpha = step(dtMs);
      if (alpha !== undefined) { node.alpha = alpha; continue; }
      node.destroy(FREE_TREE);
      this.list.splice(i, 1);
    }
  }

  /** The current screen-shake offset (design §9: scaled to damage). The scene adds
   *  this to the stage each frame; it decays on its own. */
  shakeOffset(): Point {
    if (this.shake === 0) return { x: 0, y: 0 };
    // A fixed high-frequency wobble, phase-varied per axis — deterministic given
    // the amplitude, so no Math.random in the frame path.
    const p = this.kicks;
    return { x: Math.sin(p * 12.9) * this.shake, y: Math.cos(p * 7.3) * this.shake };
  }

  /** Kick the screen-shake up to `px` (kept if a bigger hit lands mid-decay). */
  addShake(px: number): void {
    this.kicks += 1;
    this.shake = Math.max(this.shake, Math.min(px, SHAKE_MAX));
  }

  /** Announce a phase across the screen (design §9 `step`). `inset` is the gutter
   *  the open log steals from the right (§8) — the label centres on the *felt*, not
   *  on the window, so it stays under the DOM turn ribbon as the panel opens.
   *  Coalescing: the ribbon lands a beat late and a label already up holds its
   *  dwell, so a phase superseded inside that window never renders — a burst of
   *  steps yields one readable label instead of a strobe. */
  phaseRibbon(text: string, viewport: Size, inset = 0): void {
    const live = this.ribbon;
    const dwell = live === undefined ? 0 : RIBBON_DWELL - live.t;
    const wait = Math.max(RIBBON_COALESCE, dwell);
    this.pendingRibbon = { text, viewport: { ...viewport }, inset, wait };
  }

  private advancePendingRibbon(dtMs: number): void {
    const p = this.pendingRibbon;
    if (p === undefined) return;
    p.wait -= dtMs;
    if (p.wait > 0) return;
    this.pendingRibbon = undefined;
    this.showRibbon(p.text, p.viewport, p.inset);
  }

  private showRibbon(text: string, viewport: Size, inset: number): void {
    const live = this.ribbon;
    if (live !== undefined) {
      // Reuse: relabel and restart the hold, so consecutive phases read as one
      // band changing its word rather than a stack of slabs. Rewind onto the
      // fade-in ramp at the alpha it is already showing — a band caught mid
      // fade-out swells back rather than popping to full.
      live.label.text = text;
      live.t = Math.min(RIBBON_IN, ribbonAlpha(live.t) * RIBBON_IN);
      this.placeRibbon(live, viewport, inset);
      return;
    }
    const band = new Container();
    const bg = new Graphics();
    const label = new Text({
      text, style: new TextStyle({
        fontFamily: 'Georgia, serif', fontSize: 20, fontWeight: '700', fill: 0xe8d9b0, letterSpacing: 3,
      }),
    });
    label.anchor.set(0.5, 0.5);
    band.addChild(bg, label);
    const r: Ribbon = { band, bg, label, t: 0 };
    this.placeRibbon(r, viewport, inset);
    this.ribbon = r;
    this.add({
      node: band,
      step: dt => {
        r.t += dt;
        if (r.t < RIBBON_TTL) return ribbonAlpha(r.t);
        if (this.ribbon === r) this.ribbon = undefined;
        return undefined;
      },
    });
  }

  /** (Re)size the band to the window and re-centre the label on the visible felt. */
  private placeRibbon(r: Ribbon, viewport: Size, inset: number): void {
    r.bg.clear().rect(0, 0, viewport.w, RIBBON_H).fill({ color: 0x0c0a08, alpha: 0.55 });
    r.label.position.set(Math.max(0, viewport.w - inset) / 2, RIBBON_H / 2);
    r.band.position.set(0, viewport.h * 0.16);
  }

  /** A red vignette pulse on a large life loss (design §9). */
  vignette(viewport: Size, intensity: number): void {
    const g = new Graphics();
    // a thick soft red frame — cheap stand-in for a radial gradient
    const inset = Math.min(viewport.w, viewport.h) * 0.5;
    g.rect(0, 0, viewport.w, viewport.h).stroke({ width: inset, color: 0x8b0000, alpha: 1 });
    let t = 0;
    const ttl = 620;
    const peak = clamp01(intensity) * 0.5;
    this.add({
      node: g,
      step: dt => {
        t += dt;
        if (t >= ttl) return undefined;
        const k = clamp01(t / ttl);
        return (k < 0.25 ? k / 0.25 : (1 - k) / 0.75) * peak;
      },
    });
  }

  clear(): void {
    for (const fx of this.list) fx.node.destroy(FREE_TREE);
    this.list.length = 0;
    this.shake = 0;
    this.ribbon = undefined;
    this.pendingRibbon = undefined;
  }
}
