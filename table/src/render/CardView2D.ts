// The 2D drawing of a CardPose: a PerspectiveMesh for the face, with the halo, the
// glow, the flash and the badges around it. The projector maps the card's four
// corners to the screen, so a world card keystones with the tilted felt while a
// screen-space card (an identity projector) stays an upright rectangle. The halo
// keystones with the face; the P/T, tap and counter chrome billboards upright at the
// projected center so it stays legible on a leaned card.

import { Container, Graphics, GraphicsPath, PerspectiveMesh, Text, TextStyle, type Texture } from 'pixi.js';
import { FREE_TREE } from './free';
import { richText } from './richtext';
import type { CardChrome, CardPose } from './card-pose';
import type { Point } from '../layout/types';
import type { Projector } from '../scene/interaction';

const FACE_VERTS = 8;          // mesh grid per axis — smooth keystone, cheap at card size

// The affordance highlight (§7), as a **glow** rather than a ring — Issues.txt #2,
// from the 2026-07-26 night: "all highlighter is too large … we seem to have two
// highlighter effects". There was only ever one spec, but it painted two things
// that read separately: a translucent fill over the pad band *and* a heavy stroke
// centered on the same rectangle, so a selected card wore a colored band with a
// hard bright outline sitting half on top of it. Folded cells made it worse —
// every member of a stack of Treasures drew its own outline three px apart, so a
// pile looked double-ruled.
//
// Now it is one graded halo: concentric bands hugging the card, each dimmer and
// wider than the last, so the edge dissolves into the felt instead of ending. The
// card is drawn *over* the halo (the highlight sits behind the face), so it can
// bloom inward past the card edge without touching the art. Bands are fractions
// of the card's own native size, so an art box, a hand card and a strip card all
// wear a proportionally identical glow.
//
// pad = how far the band's center line sits outside the face; width = how thick.
// Contiguous spans (pad ± width/2) make the falloff read as continuous.
const RING_BANDS: readonly { pad: number; width: number; alpha: number }[] = [
  { pad: 0.070, width: 0.060, alpha: 0.14 },   // outer haze
  { pad: 0.038, width: 0.044, alpha: 0.30 },   // body
  { pad: 0.016, width: 0.024, alpha: 0.68 },   // the bright core, tight to the edge
];

export class CardView2D {
  readonly view = new Container();
  private readonly glowG = new Graphics();          // color-identity glow, behind everything (§9 cast)
  private readonly highlight = new Graphics();      // affordance halo, behind the face
  private readonly face: PerspectiveMesh;           // the card, keystoned per frame
  private readonly flashG = new Graphics();         // white impact overlay, above the face (§9 damage)
  private readonly chromeC = new Container();       // P/T badge + tap glyph, above the face
  private chrome: CardChrome | undefined;           // what `chromeC` was built from

  /** The face's four screen corners from the last `apply` (TL, TR, BR, BL). */
  corners: readonly Point[] = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];

  constructor(texture: Texture) {
    this.face = new PerspectiveMesh({ texture, verticesX: FACE_VERTS, verticesY: FACE_VERTS });
    // glow behind the halo; flash over the face but under the P/T/tap chrome.
    this.view.addChild(this.glowG, this.highlight, this.face, this.flashG, this.chromeC);
  }

  get texture(): Texture { return this.face.texture; }

  /** Swap the face right away rather than at the next `apply`: once the actor stops
   *  reporting the old texture as in use the cache may destroy it, and drawing a
   *  destroyed texture crashes. */
  setTexture(texture: Texture): void {
    this.face.texture = texture;   // same texture ⇒ no-op; else rebuilds geometry to its size
  }

  /** Project the card through `proj` and paint it. */
  apply(pose: CardPose, proj: Projector): void {
    this.setTexture(pose.texture);
    if (pose.chrome !== this.chrome) {
      this.chrome = pose.chrome;
      this.buildChrome(pose.chrome, pose.texture.width, pose.texture.height);
    }

    const texW = pose.texture.width;
    const texH = pose.texture.height;
    const hw = (texW * pose.scale * pose.stretch.x) / 2;
    const hh = (texH * pose.scale * pose.stretch.y) / 2;
    const center = { x: pose.x, y: pose.y - pose.lift };
    const cos = Math.cos(pose.rotation);
    const sin = Math.sin(pose.rotation);
    // a corner from unit signs (sx, sy) ∈ {−1, +1}, rotated, placed and projected
    const corner = (sx: number, sy: number, padX = 0, padY = 0): Point => {
      const lx = sx * (hw + padX);
      const ly = sy * (hh + padY);
      return proj.toScreen({ x: center.x + lx * cos - ly * sin, y: center.y + lx * sin + ly * cos });
    };
    // the projected quad `padFrac` of the resting card outside the face
    const rim = (padFrac: number): number[] => {
      const px = padFrac * texW * pose.restScale;
      const py = padFrac * texH * pose.restScale;
      return flatten([corner(-1, -1, px, py), corner(1, -1, px, py), corner(1, 1, px, py), corner(-1, 1, px, py)]);
    };

    const quad = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)] as const;
    const [tl, tr, br, bl] = quad;
    this.face.setCorners(tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y);
    this.corners = quad;

    this.view.alpha = pose.alpha;
    this.face.tint = pose.tint;
    this.face.alpha = pose.fade;
    this.chromeC.alpha = pose.fade;

    const screenScale = pose.scale * proj.scaleAt(center);

    // cast/color glow: a bloom just outside the face, behind everything. Two
    // feathered rims over a fill — the single faint rim of the first pass vanished
    // against the felt (T4 review: "no glow in cast").
    this.glowG.clear();
    if (pose.glow !== undefined) {
      const { color, amount } = pose.glow;
      const inner = rim(0.14);
      this.glowG.poly(rim(0.3)).stroke({ width: Math.max(8, 26 * screenScale), color, alpha: 0.3 * amount });
      this.glowG.poly(inner).fill({ color, alpha: 0.42 * amount });
      this.glowG.poly(inner).stroke({ width: Math.max(4, 14 * screenScale), color, alpha: 0.85 * amount });
    }

    // impact flash: a white wash over the face.
    this.flashG.clear();
    if (pose.flash > 0) {
      this.flashG.poly(flatten(quad)).fill({ color: 0xffffff, alpha: 0.7 * pose.flash });
    }

    // affordance glow: concentric keystoned quads just outside the face, fading
    // outward into the felt (#2). Behind the face, so none of it covers the art.
    this.highlight.clear();
    if (pose.highlight !== undefined) {
      const { color, width, pulse, fill } = pose.highlight;
      if (fill > 0) this.highlight.poly(rim(RING_BANDS[1]!.pad * width)).fill({ color, alpha: fill });
      for (const b of RING_BANDS) {
        this.highlight.poly(rim(b.pad * width)).stroke({
          width: Math.max(1, texW * b.width * width * screenScale),
          color,
          alpha: Math.min(1, b.alpha * pulse),
        });
      }
    }

    // chrome: billboard upright at the projected center, sized + turned with the card
    const c = proj.toScreen(center);
    this.chromeC.position.set(c.x, c.y);
    this.chromeC.rotation = pose.rotation;
    this.chromeC.scale.set(screenScale);
  }

  /** Lay the badges out on a `w`×`h` face (texture size, card center at 0,0). */
  private buildChrome(chrome: CardChrome, w: number, h: number): void {
    for (const c of this.chromeC.removeChildren()) c.destroy(FREE_TREE);
    const { stackEffect, pt, ptEdge = 0, counters, tapped } = chrome;
    if (stackEffect !== undefined) this.chromeC.addChild(stackEffectPanel(w, h, stackEffect.label, stackEffect.lines));
    if (pt !== undefined) this.chromeC.addChild(ptBadge(pt, w, h, ptEdge));
    if (counters.length > 0) this.chromeC.addChild(counterBadge(counters.join('  '), w, h));
    if (tapped) this.chromeC.addChild(tapGlyph(w, h));
  }

  destroy(): void {
    this.view.destroy(FREE_TREE);
  }
}

function flatten(points: readonly Point[]): number[] {
  return points.flatMap(p => [p.x, p.y]);
}

// ── battlefield art-box chrome (design T4) ────────────────────────────────────

// Corner radius of the embossed metal chrome (P/T / counter plates). A
// small radius reads as beveled brass, not a soft stadium pill (reviewed 2026-07-23).
const PLATE_RADIUS = 4;
// The stack-effect panel's text is built at the card's *logical* size (~200×280)
// but the stack's front card is projected ~2.5× larger (detail tier), so text
// rasterized at device resolution upscaled and blurred (play-test #5). Rasterize it
// this many× denser instead; the art tier already carries ~2.44× the pixels.
const STACK_TEXT_RES = 3;

/** A P/T badge pinned to the card's bottom-right corner — the same embossed cream
 *  plate as the name plate, with the color-identity edge. Text-driven so anthem/
 *  counter swings re-render from the live card (never baked into the texture). */
function ptBadge(pt: string, w: number, h: number, edge: number): Container {
  const c = new Container();
  const label = new Text({
    text: pt,
    style: new TextStyle({ fontFamily: 'Georgia, serif', fontSize: 20, fill: 0x24252c, fontWeight: '700' }),
  });
  label.anchor.set(0.5, 0.5);
  const bw = Math.max(label.width + 18, 38), bh = label.height + 6, r = PLATE_RADIUS;
  const g = new Graphics();
  g.roundRect(-bw / 2, -bh / 2, bw, bh, r).fill(0xe1d9c0);                    // cream face
  g.moveTo(-bw / 2 + r, -bh / 2 + 1.5).lineTo(bw / 2 - r, -bh / 2 + 1.5)
    .stroke({ width: 1.5, color: 0xffffff, alpha: 0.7 });                    // top highlight
  g.moveTo(-bw / 2 + r, bh / 2 - 1.5).lineTo(bw / 2 - r, bh / 2 - 1.5)
    .stroke({ width: 1.5, color: 0x8a7f63, alpha: 0.5 });                    // bottom shadow
  g.roundRect(-bw / 2 + 0.9, -bh / 2 + 0.9, bw - 1.8, bh - 1.8, r)
    .stroke({ width: 1.75, color: edge, alpha: 1 });                         // identity edge
  label.position.set(0, -1);
  c.addChild(g, label);
  c.position.set(w / 2 - bw / 2 - 6, h / 2 - bh / 2 - 6);                     // bottom-right inset
  return c;
}

/** A panel laid over a stack card's text-box region (design §9, T4): a gilt header
 *  ("ABILITY" / "MODE") over the effect that's actually on the stack — a triggered/
 *  activated ability's own rules, or a modal spell's chosen mode(s) — so it doesn't
 *  read as the source permanent's full box or all of a modal's modes. Keeps the
 *  card's name + art above it visible. Sized to the card texture, billboarded and
 *  scaled with the face by `render`. */
function stackEffectPanel(w: number, h: number, label: string, lines: string[]): Container {
  const c = new Container();
  const panelW = w * 0.88;
  // The printed text box sits below the type line (~55% down) and runs to the
  // bottom info bar; cover that band, leaving name + art above it in the clear.
  const top = h * 0.05;
  const bottom = h * 0.46;
  const panelH = bottom - top;
  const pad = w * 0.05;

  const g = new Graphics();
  g.roundRect(-panelW / 2, top, panelW, panelH, PLATE_RADIUS).fill({ color: 0x14100c, alpha: 0.9 });
  g.roundRect(-panelW / 2 + 1.2, top + 1.2, panelW - 2.4, panelH - 2.4, PLATE_RADIUS)
    .stroke({ width: 1.5, color: 0xc9a24a, alpha: 0.92 });                    // gilt edge
  c.addChild(g);

  const header = new Text({
    resolution: STACK_TEXT_RES,
    text: label,
    style: new TextStyle({
      fontFamily: 'Georgia, serif', fontSize: Math.round(h * 0.05), fontWeight: '800',
      fill: 0xf1d792, letterSpacing: Math.round(h * 0.01),
    }),
  });
  header.anchor.set(0.5, 0);
  header.position.set(0, top + pad * 0.5);
  c.addChild(header);

  if (lines.length > 0) {
    const bodyTop = top + pad * 0.6 + header.height;
    // Mana pips, decoded entities, the chosen X, and a font scaled to fit — the
    // panel used to show raw "{G}"/"&mdash;", a literal X, and run a wall of text
    // straight off the card (Issues.txt #28). `richText` handles all four.
    const bodyW = panelW - pad * 2;
    const body = richText(lines.join('\n'), {
      fontFamily: 'Georgia, serif',
      fontSize: Math.round(h * 0.043),
      minFontSize: Math.round(h * 0.03),
      fill: 0xe8e2cf,
      lineHeightMul: 1.33,
      maxW: bodyW,
      maxH: bottom - bodyTop - pad * 0.5,
      align: 'center',
      resolution: STACK_TEXT_RES,
    });
    body.position.set(-bodyW / 2, bodyTop);
    c.addChild(body);
  }
  return c;
}

/** A counter plate pinned to the card's top-right — cream-on-ink, tinted green for growth (+1/+1) and red for shrink (−1/−1) so the sign
 *  reads at a glance. */
function counterBadge(label: string, w: number, h: number): Container {
  const c = new Container();
  const grow = label.startsWith('+');
  const shrink = label.startsWith('−');
  const ink = grow ? 0x9be8a8 : shrink ? 0xf0a89a : 0xe1d9c0;
  const text = new Text({
    text: label,
    style: new TextStyle({ fontFamily: 'Georgia, serif', fontSize: 18, fill: ink, fontWeight: '700' }),
  });
  text.anchor.set(0.5, 0.5);
  const bw = Math.max(text.width + 14, 30), bh = text.height + 5, r = PLATE_RADIUS;
  const g = new Graphics();
  g.roundRect(-bw / 2, -bh / 2, bw, bh, r).fill({ color: 0x24252c, alpha: 0.92 });   // ink face
  g.roundRect(-bw / 2 + 0.9, -bh / 2 + 0.9, bw - 1.8, bh - 1.8, r)
    .stroke({ width: 1.5, color: ink, alpha: 0.5 });                                 // tinted edge
  text.position.set(0, -1);
  c.addChild(g, text);
  c.position.set(w / 2 - bw / 2 - 6, -h / 2 + bh / 2 + 6);                           // top-right inset
  return c;
}

// The {T} tap mark, straight from render/assets/tap.svg (authored in a 600×600
// box). We draw only its glyph path — tinted to the felt ink and set on a dim disc
// so it reads over any card art — dropping the source's background circle. As a
// vector path it stays crisp and recolorable at any zoom.
const TAP_PATH = 'm512 353.5-216 0 79.1-56.3c-29.4-23.3-63.4-35-101.9-35-19.3 0-32.5 3.7-39.5 11-7.1 7.4-10.7 20.7-10.7 39.9 0 53.2 27.4 110 82.2 170.4l-62.3 63.1c-72.5-88.2-108.8-167.1-108.8-236.5 0-41.6 12.5-74.7 37.6-99.3 25.1-24.6 58.5-36.9 100-36.9 50.7 0 106 19.3 165.9 57.8l46.4-79.1 28.2 200.8';

/** The tap glyph: the T.svg arrow, centered on the art over a dim disc. */
function tapGlyph(w: number, h: number): Container {
  const c = new Container();
  const R = Math.min(w, h) * 0.28;
  c.addChild(new Graphics().circle(0, 0, R).fill({ color: 0x000000, alpha: 0.42 }));

  const arrow = new Graphics().path(new GraphicsPath(TAP_PATH)).fill({ color: 0xf4efe2, alpha: 0.98 });
  const b = arrow.getLocalBounds();
  arrow.pivot.set(b.x + b.width / 2, b.y + b.height / 2);   // center the glyph's bbox
  arrow.scale.set((R * 1.35) / Math.max(b.width, b.height));
  c.addChild(arrow);
  return c;
}
