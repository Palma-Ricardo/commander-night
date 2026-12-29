// The table drawn flat with Pixi's 2D objects, leaned back by projecting every corner
// through the camera (camera/camera.ts). Nothing here has a container transform: each
// object is placed in screen space, so `view` itself stays put.

import { Container, Graphics, PerspectiveMesh, Texture, type TextureSource } from 'pixi.js';
import {
  depthScaleAt, samePreset, screenToWorld, worldToScreen, type CameraPreset,
} from '../../camera/camera';
import { WORLD } from '../../layout/world';
import type { Point, Size } from '../../layout/types';
import type { FurnitureModel, FurnitureShape } from '../../scene/furniture';
import { FurnitureLabels } from '../../scene/FurnitureLabels';
import type { CardPose } from '../card-pose';
import { CardView2D } from '../CardView2D';
import { Effects } from '../Effects';
import { FREE_TREE } from '../free';
import type { WorldRenderer } from './WorldRenderer';

export class World2D implements WorldRenderer {
  readonly view = new Container();
  readonly effects = new Effects();
  // A baked felt texture mapped onto the table's four projected corners, so the whole
  // surface keystones (T4). The fine vertex grid keeps its gradients smooth.
  private readonly feltMesh = new PerspectiveMesh({ texture: Texture.WHITE, verticesX: 20, verticesY: 20 });
  private feltTex?: Texture;
  // Furniture keystones geometrically (§7): the footprint / nameplate / chip *shapes*
  // are drawn as projected quads into one Graphics, so they lean with the felt; their
  // text labels billboard upright at the projected anchor (the same pattern as a
  // card's P/T chrome) so they stay legible.
  private readonly furnitureShapes = new Graphics();
  private readonly furnitureLabels = new FurnitureLabels();
  private shapeSpecs: readonly FurnitureShape[] = [];
  private readonly worldActors = new Container();
  private readonly cards = new Map<string, CardView2D>();
  // The placards are furniture too, but in a layer of their own above the cards:
  // a diagonal attacker stands on the table center, and no card may hide a life total.
  private readonly placardLayer = new Container();
  private readonly placardShapes = new Graphics();
  private readonly placardLabels = new FurnitureLabels();
  private placardSpecs: readonly FurnitureShape[] = [];
  private preset: CameraPreset = { x: 0, y: 0, scale: 1, tilt: 0 };
  /** The felt and furniture are not drawn as they now stand. Clearing and re-filling a
   *  Graphics makes Pixi rebuild its draw list even when the shapes come out identical,
   *  so a still table must not be redrawn. */
  private stale = true;

  /** `bakeFelt` makes the felt texture, when the table is first laid; it is ours to free. */
  constructor(private readonly bakeFelt: () => Texture) {
    // No furniture eats pointer events: a tap on it still reaches the felt mesh, or
    // the card a placard lies over.
    this.furnitureShapes.eventMode = 'none';
    this.furnitureLabels.view.eventMode = 'none';
    this.placardLayer.eventMode = 'none';
    this.placardLayer.addChild(this.placardShapes, this.placardLabels.view);
    // Effects go above the placards, which pips and arrows end on.
    this.view.addChild(this.feltMesh, this.furnitureShapes, this.furnitureLabels.view,
      this.worldActors, this.placardLayer, this.effects.worldFx);
  }

  get felt(): Container { return this.feltMesh; }

  // ── cards ────────────────────────────────────────────────────────────────────

  putCard(key: string, pose: CardPose): void {
    let card = this.cards.get(key);
    if (card === undefined) {
      card = new CardView2D(pose.texture);
      this.adoptCard(key, card);
    }
    card.apply(pose, this);
  }

  removeCard(key: string): void {
    this.cards.get(key)?.destroy();
    this.cards.delete(key);
  }

  adoptCard(key: string, view: CardView2D): void {
    this.cards.set(key, view);
    this.worldActors.addChild(view.view);
  }

  releaseCard(key: string): void {
    this.cards.get(key)?.view.removeFromParent();
    this.cards.delete(key);
  }

  setCardOrder(keys: readonly string[]): void {
    for (const key of keys) {
      const card = this.cards.get(key);
      if (card !== undefined) this.worldActors.addChild(card.view);   // re-appending moves it to the top
    }
  }

  // ── the camera ───────────────────────────────────────────────────────────────

  setCamera(preset: CameraPreset, _viewport: Size): void {
    if (samePreset(preset, this.preset)) return;
    this.preset = preset;
    this.stale = true;
  }

  toScreen(p: Point): Point { return worldToScreen(this.preset, p); }
  scaleAt(p: Point): number { return this.preset.scale * depthScaleAt(this.preset, p); }
  toWorld(screen: Point): Point { return screenToWorld(this.preset, screen); }

  // ── the felt and the furniture ───────────────────────────────────────────────

  setFurniture(model: FurnitureModel): void {
    if (this.feltTex === undefined) {
      this.feltTex = this.bakeFelt();
      this.feltMesh.texture = this.feltTex;
    }
    this.shapeSpecs = model.shapes;
    this.placardSpecs = model.placardShapes;
    this.furnitureLabels.set(model.labels);
    this.placardLabels.set(model.placardLabels);
    this.stale = true;
  }

  frame(dtMs: number): void {
    this.effects.update(dtMs);
    if (this.stale) {
      this.stale = false;
      this.placeFelt();
      this.drawShapes(this.furnitureShapes, this.shapeSpecs);
      this.drawShapes(this.placardShapes, this.placardSpecs);
      this.furnitureLabels.project(this.preset);
      this.placardLabels.project(this.preset);
    }
    this.effects.render(this);
  }

  /** Map the felt texture onto the four projected world corners — the trapezoid
   *  that makes the table read as leaning back (T4). */
  private placeFelt(): void {
    const tl = this.toScreen({ x: 0, y: 0 });
    const tr = this.toScreen({ x: WORLD.w, y: 0 });
    const br = this.toScreen({ x: WORLD.w, y: WORLD.h });
    const bl = this.toScreen({ x: 0, y: WORLD.h });
    this.feltMesh.setCorners(tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y);
  }

  /** Redraw furniture shapes as projected quads, so they keystone with the felt. */
  private drawShapes(target: Graphics, shapes: readonly FurnitureShape[]): void {
    const g = target.clear();
    for (const s of shapes) {
      const { x, y, w, h } = s.rect;
      const a = this.toScreen({ x, y });
      const b = this.toScreen({ x: x + w, y });
      const c = this.toScreen({ x: x + w, y: y + h });
      const d = this.toScreen({ x, y: y + h });
      const poly = [a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y];
      if (s.fill !== undefined) g.poly(poly).fill(s.fill);
      if (s.stroke !== undefined) {
        g.poly(poly).stroke({ ...s.stroke, width: Math.max(1, s.stroke.width * this.preset.scale) });
      }
    }
  }

  // ── lifetime ─────────────────────────────────────────────────────────────────

  *texturesInUse(): Iterable<TextureSource> {
    yield* this.effects.sources();
    for (const card of this.cards.values()) yield card.texture.source;
  }

  destroy(): void {
    this.effects.clear();
    this.cards.clear();
    this.view.destroy(FREE_TREE);
    this.feltTex?.destroy(true);
  }
}
