// The table's surface, baked into one texture that a world renderer lays on the table.

import { FillGradient, Graphics, Rectangle, type Renderer, type Texture } from 'pixi.js';
import { RAIL, WORLD } from '../../layout/world';
import type { Rect } from '../../layout/types';

// ── the palette (design §7.2, Issues.txt #3) ─────────────────────────────────
// Lifted from the mockup's `:root` (table-mockup-reference) rather than eyeballed.
// What shipped through the first night was a flat mid-green slab with no rail, no
// gradient and four hard-edged discs of "lamplight": legible, but it read as a
// diagram of a table rather than a table. The named tokens below are the mockup's;
// where our renderer can't do a CSS thing directly (gradients on keystoned quads)
// the comment says what we do instead.
const WOOD = 0x241a11;         // --wood: the rail the felt is inlaid into
const WOOD_HI = 0x3a2a19;      // --wood-hi
const WOOD_LO = 0x150f09;
// The felt is a radial pool, not a colour: bright where the lamp falls, sinking to
// near-black in the corners. These are the mockup's four stops.
const FELT_STOPS = [0x2a3a30, 0x1e2b23, 0x17211b, 0x121a16] as const;
const LAMP = 0xe8c07a;         // the hanging lamp's warm core

// Table geometry, in world px. The felt is *inlaid* into a wooden rail (the
// mockup's `--rail: 40px`, in proportion to the table as it was at first) — an edge you
// can see the table end at. `RAIL` itself is the layout's (seat quadrants tile the cloth
// inside it).
const TABLE_RADIUS = 38;
const FELT_RADIUS = 18;
const WEAVE_PITCH = 7;         // spacing of the cloth's diagonal hairlines
/** The widest texture that every GPU takes. The table's image is that wide at most, so it has
 *  fewer px than the table has units. */
const WIDEST = 4096;

/** A soft pool of light: concentric discs painted outside-in, since a Graphics
 *  circle is a hard-edged disc and four of those at 5% is exactly what read as
 *  "four pale circles on a green rectangle" after the first night (#3).
 *
 *  The stack composites to a chosen profile rather than an arbitrary ramp: the
 *  light should reach `peak` alpha at the centre and fall to nothing at `radius`
 *  as (1−t)^`power`, so each ring carries only the *difference* between its own
 *  target and the next one out. That keeps `peak` meaning what it says instead of
 *  being a number you tune by eye against the ring count. */
function feather(
  g: Graphics, cx: number, cy: number, radius: number, color: number, peak: number, power: number,
): void {
  const steps = 18;
  const at = (t: number): number => peak * Math.max(0, 1 - t) ** power;
  for (let i = steps; i >= 1; i--) {
    const alpha = at((i - 0.5) / steps) - at((i + 0.5) / steps);
    if (alpha <= 0.0006) continue;
    g.circle(cx, cy, (radius * i) / steps).fill({ color, alpha });
  }
}

/** Bake the whole table surface into a world-sized texture: the wood rail,
 *  the felt inlaid into it, the cloth's weave and quarter folds, and the hanging
 *  lamp. Everything rides the one texture, so all of it keystones with the surface
 *  for free. Nothing on it depends on the seats any more (the per-seat pools are
 *  gone), so a renderer bakes it once. The caller owns the texture.
 *
 *  Issues.txt #3: this used to be a flat green rounded rectangle with a darker
 *  border and four hard-edged discs at 5% alpha. Every one of those is now the
 *  mockup's own treatment — a rail the cloth is *inset* into (so the table has an
 *  edge you can see it end at), a radial felt that is brightest under the lamp,
 *  a weave, and light that falls off instead of stopping. */
export function bakeFelt(renderer: Renderer): Texture {
  const g = new Graphics();
  const { w, h } = WORLD;

  // The rail: a wooden table top, lit from the upper left.
  g.roundRect(0, 0, w, h, TABLE_RADIUS).fill(new FillGradient({
    type: 'linear', textureSpace: 'local', start: { x: 0.15, y: 0 }, end: { x: 0.85, y: 1 },
    colorStops: [
      { offset: 0, color: WOOD_HI }, { offset: 0.46, color: WOOD }, { offset: 1, color: WOOD_LO },
    ],
  }));
  // ...with a hairline of light along its top edge, so the rail reads as raised.
  g.roundRect(2, 2, w - 4, h - 4, TABLE_RADIUS - 2)
    .stroke({ width: 3, color: 0xffffff, alpha: 0.06 });

  // The felt inlay. Brightest where the lamp hangs (a touch above centre, as the
  // mockup has it), sinking toward the corners — this is what makes the table
  // read as lit from one point rather than uniformly filled.
  const inner = { x: RAIL, y: RAIL, w: w - 2 * RAIL, h: h - 2 * RAIL };
  g.roundRect(inner.x, inner.y, inner.w, inner.h, FELT_RADIUS).fill(new FillGradient({
    type: 'radial', textureSpace: 'local',
    center: { x: 0.5, y: 0.46 }, innerRadius: 0,
    outerCenter: { x: 0.5, y: 0.46 }, outerRadius: 0.62,
    colorStops: [
      { offset: 0, color: FELT_STOPS[0] }, { offset: 0.52, color: FELT_STOPS[1] },
      { offset: 0.8, color: FELT_STOPS[2] }, { offset: 1, color: FELT_STOPS[3] },
    ],
  }));
  // The cloth's shadowed lip where it meets the rail.
  g.roundRect(inner.x, inner.y, inner.w, inner.h, FELT_RADIUS)
    .stroke({ width: 6, color: 0x000000, alpha: 0.4 });

  paintWeave(g, inner);

  // The quarter folds — where the cloth was creased, so *light* catching a raised
  // crease, not a drawn line. (They were dark before, which read as ruled ink and
  // was the single strongest "this is a diagram" cue.) Both stop short of the
  // edges: a fold does not run off a table.
  for (const fold of [
    { x1: w / 2, y1: h * 0.08, x2: w / 2, y2: h * 0.92 },
    { x1: w * 0.08, y1: h / 2, x2: w * 0.92, y2: h / 2 },
  ]) {
    g.moveTo(fold.x1, fold.y1).lineTo(fold.x2, fold.y2)
      .stroke({ width: 2, color: 0xffffff, alpha: 0.055 });
  }

  // One lamp over the middle of the table — and only that one. Each place setting
  // used to carry a pool of its own; feathered they no longer read as the four
  // pale discs the first night reported, but four warm patches under one hanging
  // lamp is still a light rig no room has (asked for 2026-08-01). Feathered by
  // hand because a Graphics circle is a hard-edged disc.
  feather(g, w / 2, h * 0.46, w * 0.46, LAMP, 0.15, 1.5);

  const tex = renderer.generateTexture({
    target: g, frame: new Rectangle(0, 0, w, h), resolution: Math.min(1, WIDEST / w),
  });
  g.destroy();
  return tex;
}

/** The cloth's weave: two sets of fine diagonal hairlines, one catching light and
 *  one in shadow, clipped to the felt. Baked once with the felt, so the cost is a
 *  few hundred line ops at layout time and nothing per frame. Without it the felt
 *  is a plane of solid colour, and no amount of gradient makes that read as cloth. */
function paintWeave(g: Graphics, r: Rect): void {
  const pitch = WEAVE_PITCH;
  // Each 45° line is addressed by where it crosses the felt's top edge and walks
  // down at ±1; clipped analytically to the felt rect (there is no mask on a
  // baked texture, and an unclipped diagonal runs out over the rail).
  for (const [dir, color, alpha] of [[1, 0xffffff, 0.022], [-1, 0x000000, 0.05]] as const) {
    for (let x0 = r.x - r.h; x0 < r.x + r.w + r.h; x0 += pitch) {
      const a = dir === 1 ? r.x - x0 : x0 - r.x - r.w;
      const b = dir === 1 ? r.x + r.w - x0 : x0 - r.x;
      const t0 = Math.max(0, a);
      const t1 = Math.min(r.h, b);
      if (t1 <= t0) continue;
      g.moveTo(x0 + dir * t0, r.y + t0).lineTo(x0 + dir * t1, r.y + t1);
    }
    g.stroke({ width: 1, color, alpha });
  }
}
