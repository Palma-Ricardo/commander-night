// What a card looks like this frame, in table coordinates and in no renderer's
// terms: CardActor works it out (`pose()`), and a view draws it (CardView2D on the
// 2D canvas). Pixi-free but for the Texture type, so poses are tested in node.

import type { Texture } from 'pixi.js';
import type { Stance } from '../camera/stance';
import type { ActorPlacement } from '../layout/types';

/** The overlays a card wears. A new object whenever any of it (or the texture size
 *  it is laid out on) changes, so a view may rebuild on identity alone. The one gap:
 *  a color change that leaves everything else alone does not refresh `ptEdge`. */
export interface CardChrome {
  /** "power/toughness", on battlefield creatures. */
  pt?: string;
  /** The P/T plate's color-identity edge; set whenever `pt` is. */
  ptEdge?: number;
  /** Nothing sets this yet. */
  damaged?: boolean;
  /** One label per counter kind, already worded for the plate. */
  counters: readonly string[];
  /** Whether the tap glyph shows. A face-down permanent dims but has no glyph. */
  tapped: boolean;
  faceDown: boolean;
  /** The panel over a stack card's text box: what is actually resolving. */
  stackEffect?: ActorPlacement['stackEffect'];
}

/** The affordance halo as drawn. Not scene/interaction's spec of the same name,
 *  which says what the card offers; CardActor turns one into the other. */
export interface HighlightSpec {
  color: number;
  /** Multiplier on how far the halo reaches; 1 is the plain halo. */
  width: number;
  /** Multiplier on the halo's brightness: 1 offered, more when chosen, less when
   *  the card is shown but not on offer. */
  pulse: number;
  /** Opacity of the wash inside the halo; 0 for none. */
  fill: number;
}

/** What the card is part of, for what is drawn over what on the 3D table: 0 the table,
 *  1 the stack's pile, 2 the hand, 3 the pointer. Over 0 it is in the air: drawn over the
 *  placards, and pointed at in space. */
export type CardLayer = 0 | 1 | 2 | 3;

/** With the 3D table's `height`, `yaw` and `pitch`, which a sprite on the screen ignores. */
export interface CardPose extends Stance {
  /** Center in table coordinates (or screen, for a screen-space card), with every
   *  offset folded in except `lift`. */
  x: number; y: number;
  /** Tap, tilt and tip-over, radians. */
  rotation: number;
  /** 0 or Math.PI: which way the card faces, on top of `rotation`. A sprite faces me. */
  facing: number;
  /** Scale the face is drawn at, hover growth included. */
  scale: number;
  /** Scale without the hover growth. The halo and glow are sized from it. */
  restScale: number;
  /** A slide toward the far edge, in table units, that looks like a hop from above. No
   *  height: that is `height`. */
  lift: number;
  /** Squash on landing, on the card's own axes. */
  stretch: { x: number; y: number };
  layer: CardLayer;
  /** The layer it has just left for the table, until it lands: it is still drawn there, and
   *  over all that stayed. Pointed at, one from the pile is on the table already; one that
   *  was in the pointer's hold or the hand is still high in the air. */
  leaving?: CardLayer;
  texture: Texture;
  /** Drawn on the reverse on the 3D table. Without it nothing is seen from behind. */
  back?: Texture;
  tint: number;
  /** Opacity of the whole card, halo and all: seat dimming, a fan's faded ends. */
  alpha: number;
  /** Opacity of the face and its chrome only: exile, counter, queued tap. */
  fade: number;
  glow?: { color: number; amount: number };
  /** 0..1 white wash over the face. */
  flash: number;
  highlight?: HighlightSpec;
  chrome: CardChrome;
}

/** Whether two poses look the same. Every field counts; the textures and the chrome are
 *  compared by identity, which is what changes when they do. */
export function samePose(a: CardPose, b: CardPose): boolean {
  const { stretch: sa, glow: ga, highlight: ha, ...restA } = a;
  const { stretch: sb, glow: gb, highlight: hb, ...restB } = b;
  return sameFields(restA, restB) && sameFields(sa, sb) && sameFields(ga, gb) && sameFields(ha, hb);
}

function sameFields<T extends object>(a: T | undefined, b: T | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (Object.keys({ ...a, ...b }) as (keyof T)[]).every(k => a[k] === b[k]);
}
