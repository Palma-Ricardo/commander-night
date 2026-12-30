// The table's billboarded text labels (nameplates, pile tags, hand counts, seat
// chips), retained across furniture refreshes. A canvas `Text` is cheap to move and
// expensive to re-raster, and the furniture is re-derived on every state *and*
// every prompt change, so each label is keyed: an unchanged one is left alone, a
// changed one is updated in place, and one the refresh no longer names is destroyed.
//
// A refresh is `begin()`, one `put()` per label in draw order, then `end()`; `set()`
// does all three for a finished list.

import { CanvasTextMetrics, Container, Text, TextStyle } from 'pixi.js';
import type { TextStyleOptions } from 'pixi.js';
import { depthScaleAt, worldToScreen, type CameraPreset } from '../camera/camera';
import type { Point } from '../layout/types';

export type LabelStyle = TextStyleOptions;

/** A plate, whose shapes and labels stand up together about `pivot`, its middle on the
 *  table, when the 3D table is seen by the free camera. */
export interface PlateGroup { key: string; pivot: Point }

export interface LabelSpec {
  text: string;
  style: LabelStyle;
  /** The text's own origin, 0–1 on each axis. */
  ax: number;
  ay: number;
  /** Where that origin sits on the table, in world px. */
  anchor: Point;
  /** Squeeze the text into this many world px (see `fitPlateLine`). */
  maxWidth?: number;
  /** The plate it is on, if any (see `FurnitureShape.group`). */
  group?: PlateGroup;
  /** Kept, but not shown this refresh. */
  hidden?: boolean;
}

/** A label that names itself across refreshes, as `set` needs. */
export interface KeyedLabelSpec extends LabelSpec { key: string }

export interface FurnitureLabel {
  readonly node: Text;
  anchor: Point;
}

interface Entry extends FurnitureLabel {
  /** What the node was last rastered from. The *requested* text, not `node.text`,
   *  which may have been shortened to fit. */
  text: string;
  styleSig: string;
  maxWidth: number | undefined;
  pass: number;
}

export class FurnitureLabels {
  readonly view = new Container();
  private readonly entries = new Map<string, Entry>();
  private order: Entry[] = [];   // this pass's labels, in draw order
  private pass = 0;

  begin(): void {
    this.pass += 1;
    this.order = [];
  }

  /** A whole refresh: exactly these labels, in draw order. */
  set(specs: readonly KeyedLabelSpec[]): void {
    this.begin();
    for (const spec of specs) this.put(spec.key, spec);
    this.end();
  }

  /** Name a label for this refresh. `key` identifies it across refreshes; a key
   *  repeated within one refresh gets its own label rather than stealing the first. */
  put(key: string, spec: LabelSpec): FurnitureLabel {
    let id = key;
    for (let n = 2; this.entries.get(id)?.pass === this.pass; n++) id = `${key}#${n}`;

    const styleSig = JSON.stringify(spec.style);
    let e = this.entries.get(id);
    if (e === undefined) {
      const node = new Text({ text: spec.text, style: new TextStyle(spec.style) });
      if (spec.maxWidth !== undefined) fitPlateLine(node, spec.maxWidth);
      e = { node, anchor: spec.anchor, text: spec.text, styleSig, maxWidth: spec.maxWidth, pass: this.pass };
      this.entries.set(id, e);
      this.view.addChild(node);
    } else {
      const restyled = e.styleSig !== styleSig;
      if (restyled) {
        const old = e.node.style;
        e.node.style = new TextStyle(spec.style);
        old.destroy();
      }
      if (restyled || e.text !== spec.text || e.maxWidth !== spec.maxWidth) {
        e.node.text = spec.text;
        if (spec.maxWidth !== undefined) fitPlateLine(e.node, spec.maxWidth);
      }
      e.text = spec.text;
      e.styleSig = styleSig;
      e.maxWidth = spec.maxWidth;
      e.anchor = spec.anchor;
      e.pass = this.pass;
    }
    e.node.anchor.set(spec.ax, spec.ay);
    e.node.visible = spec.hidden !== true;
    this.order.push(e);
    return e;
  }

  /** Free every label this refresh did not name, and settle the draw order. */
  end(): void {
    for (const [id, e] of this.entries) {
      if (e.pass === this.pass) continue;
      // Each label owns its style: `Text.destroy` never unsubscribes from the style
      // it leaves behind, so a shared one would keep every freed label alive.
      e.node.destroy({ style: true });
      this.entries.delete(id);
    }
    this.order.forEach((e, i) => {
      if (this.view.children[i] !== e.node) this.view.setChildIndex(e.node, i);
    });
  }

  /** Stand each label upright at its projected anchor, depth-scaled so far seats
   *  read smaller. Runs every frame; moving a `Text` does not re-raster it. */
  project(preset: CameraPreset): void {
    for (const { node, anchor } of this.order) {
      const sp = worldToScreen(preset, anchor);
      node.position.set(sp.x, sp.y);
      node.scale.set(preset.scale * depthScaleAt(preset, anchor));
    }
  }
}

/** A label's width in world px. Not `node.width`, which carries the scale the last
 *  `project` left on a retained node. */
export function labelWidth(node: Text): number {
  return node.bounds.width;
}

// Pixi remembers what it measured per TextStyle instance, so each style keeps its one.
const measuring = new Map<string, TextStyle>();

/** The `labelWidth` a label of this text and style would have. */
export function measureLabel(text: string, style: LabelStyle): number {
  const sig = JSON.stringify(style);
  let kept = measuring.get(sig);
  if (kept === undefined) measuring.set(sig, kept = new TextStyle(style));
  return CanvasTextMetrics.measureText(text, kept).width;
}

/** Squeeze a plate line into the room the plate has for it. A commander is
 *  "Atraxa" long before it is "Atraxa, Praetors' Voice", so the epithet is what
 *  goes first; only then do we ellipsise. Measured, not counted — the plate holds
 *  proper names, and character counts lie about those. */
function fitPlateLine(node: Text, max: number): void {
  if (labelWidth(node) <= max) return;
  const comma = node.text.indexOf(',');
  if (comma > 0) {
    node.text = node.text.slice(0, comma);
    if (labelWidth(node) <= max) return;
  }
  const base = node.text;
  const keep = Math.max(1, Math.floor(base.length * (max / labelWidth(node))) - 1);
  node.text = `${base.slice(0, keep)}…`;
  while (labelWidth(node) > max && node.text.length > 2) node.text = `${node.text.slice(0, -2)}…`;
}
