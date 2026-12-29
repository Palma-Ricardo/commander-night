// The 2D drawing of a CardPose: a PerspectiveMesh for the face, with the halo, the
// glow, the flash and the badges around it. The projector maps the card's four
// corners to the screen, so a world card keystones with the tilted felt while a
// screen-space card (an identity projector) stays an upright rectangle. The halo
// keystones with the face; the P/T, tap and counter chrome billboards upright at the
// projected center so it stays legible on a leaned card.

import { Container, Graphics, PerspectiveMesh, type Texture } from 'pixi.js';
import { badges, CAST_GLOW, RING_BANDS } from './card-chrome';
import { FREE_TREE } from './free';
import type { CardChrome, CardPose } from './card-pose';
import type { Point } from '../layout/types';
import type { Projector } from '../scene/interaction';
import { cardQuad, paddedQuad, type Quad } from './world/geometry';

const FACE_VERTS = 8;          // mesh grid per axis — smooth keystone, cheap at card size

export class CardView2D {
  readonly view = new Container();
  private readonly glowG = new Graphics();          // color-identity glow, behind everything (§9 cast)
  private readonly highlight = new Graphics();      // affordance halo, behind the face
  private readonly face: PerspectiveMesh;           // the card, keystoned per frame
  private readonly flashG = new Graphics();         // white impact overlay, above the face (§9 damage)
  private readonly chromeC = new Container();       // P/T badge + tap glyph, above the face
  private chrome: CardChrome | undefined;           // what `chromeC` was built from

  /** The face's four screen corners from the last `apply` (TL, TR, BR, BL). */
  corners: Quad = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];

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
    const size = { w: texW, h: texH };
    const center = { x: pose.x, y: pose.y - pose.lift };
    // the projected quad `padFrac` of the resting card outside the face
    const rim = (padFrac: number): number[] => flatten(
      paddedQuad(pose, size, proj, padFrac * texW * pose.restScale, padFrac * texH * pose.restScale));

    const quad = cardQuad(pose, size, proj);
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
      const { outer, inner } = CAST_GLOW;
      const edge = rim(inner.pad);
      this.glowG.poly(rim(outer.pad))
        .stroke({ width: Math.max(outer.min, outer.width * screenScale), color, alpha: outer.alpha * amount });
      this.glowG.poly(edge).fill({ color, alpha: inner.fill * amount });
      this.glowG.poly(edge)
        .stroke({ width: Math.max(inner.min, inner.width * screenScale), color, alpha: inner.alpha * amount });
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
    for (const badge of badges(chrome, w, h)) this.chromeC.addChild(badge.make());
  }

  destroy(): void {
    this.view.destroy(FREE_TREE);
  }
}

function flatten(points: readonly Point[]): number[] {
  return points.flatMap(p => [p.x, p.y]);
}
