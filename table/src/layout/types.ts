// Pure layout types, shared by the layout functions (layoutWorld / layoutScreen),
// the camera, and the render layer — with **no Pixi import**, so the whole layout
// tier is exercised headlessly in vitest's node env (design §6.2: "no side
// effects, no renderer types, no time in any of the three"). CardActor re-exports
// Transform/ActorPlacement from here for its own use.

import type { Card, Id, Spot, Zone } from '@night/core';
import type { Stance } from '../camera/stance';

export interface Size { w: number; h: number }

/** Axis-aligned rectangle, top-left origin, y-down (screen and world both). */
export interface Rect { x: number; y: number; w: number; h: number }

export interface Point { x: number; y: number }

export interface Transform { x: number; y: number; rotation: number; scale: number }

/** What the card is part of, for what is drawn over what on the 3D table: 0 the table,
 *  1 the stack's pile, 2 the hand, 3 the pointer. Over 0 it is in the air: drawn over the
 *  placards, and pointed at in space. */
export type CardLayer = 0 | 1 | 2 | 3;

/** Where a battlefield card is: its spot, not always on the grid, and how it is held there
 *  if it is not lying on the felt. */
export interface TableSpot extends Spot { stance?: Stance }

export interface ActorPlacement extends Transform {
  zone: Zone;
  ownerId?: Id;
  faceUp: boolean;
  /** A tapped battlefield permanent (design T4): the render layer dims the art and
   *  overlays a tap glyph; the ~30° turn rides on `rotation` from the layout. */
  tapped?: boolean;
  /** <1 ⇒ the layout wants this actor drawn partly transparent — currently only
   *  the ends of an elided opponent hand (Issues.txt #11), where the fade says
   *  "the fan goes on past here, the number is the truth". Multiplies with the
   *  §7.3 camera-focus dimming rather than replacing it. */
  alpha?: number;
  /** The effect a stack card actually puts on the stack, overlaid on the card's
   *  text-box region by the render layer (design §9, T4). A stack card renders as
   *  a full card face, but its printed box isn't always what's resolving: an
   *  **ability** renders as its *source* card, whose box lists every ability the
   *  permanent has, and a **modal** spell's box lists all its modes. So we cover
   *  the box with the one thing on the stack — the triggered ability's rules, or
   *  the chosen mode(s) — keeping the name and art above it visible. A plain spell
   *  has none: its printed box already is what resolves. `label` is the gilt header
   *  ("ABILITY" / "MODE"); `lines` the body (empty ⇒ header only). */
  stackEffect?: { label: string; lines: string[] };
  /** How the card is held on the 3D table; absent, it lies on the felt (`LYING`). */
  stance?: Stance;
  /** What the card is part of, for what is drawn over what there; absent, 0. */
  layer?: CardLayer;
}

/** Which coordinate space a placement lives in (design §7.1). World actors are
 *  transformed by the camera; screen actors (the hand) never move. */
export type ActorSpace = 'world' | 'screen';

export interface PlacedActor {
  key: string;
  card?: Card;         // undefined → face-down back (opponent hand, library)
  objectId?: Id;
  space: ActorSpace;
  placement: ActorPlacement;
}
