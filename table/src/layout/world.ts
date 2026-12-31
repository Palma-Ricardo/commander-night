// layoutWorld — the pure, viewport-free, camera-free layout of everything that
// lives on the felt (design §6.2, §7.2): four seat quadrants, each a "place
// setting" of battlefield cards at their spots (spells toward the seam, lands
// behind, until someone moves them), piles at the outer elbow, an
// upright-billboarded opponent hand, plus the shared stack across the centre seam.
// It takes **no viewport and no camera** — the table is a
// fixed-size world, so a permanent's table coordinate never depends on window
// size or where the lens points. That makes it the most testable function in the
// client: same state and spots, same table coordinates, forever (design §6.2).
//
// Seats map to quadrants exactly as the §7.2 mockup: you are bottom-left and turn
// order runs clockwise — You(BL) → next(BR) → next(TR) → next(TL). Your seat is
// fixed regardless of lobby order, so the players array is rotated to put `me`
// first (`displaySeats`). Cards always billboard upright; seat identity is carried
// by the furniture (nameplate, lamplight, piles), never by rotating opponents'
// cards (§7.2). No animation here — T2's director drives motion from these targets.

import type {
  Card, CombatGroup, CommandObject, GameState, Id, Permanent, Player, Spot,
} from '@night/core';
import { GRID } from '@night/core/state/grid';
import { defaultSpot, spotToWorld } from './board-rect';
import { cardFacing } from './facing';
import type { ActorPlacement, PlacedActor, Point, Rect, TableSpot, Transform } from './types';

// ── sizes ────────────────────────────────────────────────────────────────────

const CARD_TEX = { w: 200, h: 280 } as const;   // native portrait px (hand/stack/piles/hover)
// Battlefield permanents render as a landscape "art box" — a name bar over the art
// with the rules text trimmed off (design T4). Its native aspect is wider and
// shorter than a full card, so the board cell has its own size; the piles, the
// stack, the opponent hand and the hover preview all stay full portrait cards.
const ARTBOX_TEX = { w: 200, h: 184 } as const;  // native battlefield art-box px
const BOARD_SCALE = 0.62;                        // permanents on the felt, lands too
const PILE_SCALE = 0.42;                         // piles read a touch smaller
// The nameplate and an opponent's held fan share the rail band, so they read as
// one strip when they are the same height: the average of what each used to be
// (plate 42, a 0.3-scaled back 84 → 63). 63/280 = 0.225 sizes the backs to match.
export const OPP_HAND_SCALE = 0.225;             // an opponent's held fan (backs) — 63px tall

// A tapped permanent turns ~30°, not a full 90° (design T4): a landscape art box
// tilted a little reads as "tapped" without sprawling sideways and wrecking the
// grid. The dim + tap glyph (CardActor) carry the rest of the signal.
export const TAP_ANGLE = 28 * Math.PI / 180;

export const CARD_W = ARTBOX_TEX.w * BOARD_SCALE; // 124 — a permanent's width
export const CARD_H = ARTBOX_TEX.h * BOARD_SCALE; // ~114 — a permanent's height
const PILE_H = CARD_TEX.h * PILE_SCALE;          // ~118
// A tapped card is rotated TAP_ANGLE, so its corners reach further than half its
// width and height from the center: this far up and down. The nameplate keeps clear
// of it (see PLATE_GAP), so a tapped land does not dip into the plate.
const TAPPED_HALF_H = (CARD_W / 2) * Math.sin(TAP_ANGLE) + (CARD_H / 2) * Math.cos(TAP_ANGLE);

// ── a mat's board ────────────────────────────────────────────────────────────
// A grid of cells, each a card and its gap, moved over in steps of a tile.

export const TILE_W = 28;
export const TILE_H = 32;
export const CELL_W = GRID.cellCols * TILE_W;    // 140 — a card's cell, the gap beside it included
export const CELL_H = GRID.cellRows * TILE_H;    // 128
export const BOARD_COLS = GRID.cols / GRID.cellCols;   // 16
export const BOARD_ROWS = GRID.rows / GRID.cellRows;   // 8: permanents from the gap, then lands at the rail
const BOARD = { w: BOARD_COLS * CELL_W, h: BOARD_ROWS * CELL_H } as const;
/** From the near boards to the far ones, across the table's horizontal center line. */
export const CENTER_GAP = 4 * CELL_H;

// An aura/equipment is not a permanent of its own on the felt: it is tucked under
// the thing it enchants, offset just enough for its name bar to show past the
// host's top edge (the art box's bar is 34/184 native ≈ 21 world px at
// BOARD_SCALE — so the peek clears it). The lateral step keeps a second and third
// attachment individually readable and clickable.
const ATTACH_PEEK = 24;          // per-attachment step past the host's top edge
const ATTACH_SIDE = 10;          // per-attachment lateral step

const INNER_CARDS_APART = 180;   // the innermost cards of a left and a right mat, across the vertical seam
const SIDE_MARGIN = INNER_CARDS_APART / 2 - (CELL_W - CARD_W) / 2;   // vertical seam → board
const EDGE_MARGIN = 30;          // outer felt edge → pile column / nameplate band
const INNER_GAP = 20;            // pile column → board rows
export const HAND_GAP = 20;      // nameplate → opponent hand fan
const PLATE_GAP = 10;            // a tapped land in the last row → the nameplate, at least
// EDGE_MARGIN → the nameplate, on its rail side. A strip of chips was here; the room is kept
// so that the table's height does not change without it.
const PLATE_RAIL_ROOM = 22;

// h matches the held-fan (see OPP_HAND_SCALE). The width carries the turn mark and
// the player over their commander; life is on the placard. A long commander name is
// cut to fit (`maxWidth`).
export const NAMEPLATE = { w: 200, h: 63 } as const;
/** A seat's life placard, in its quadrant's corner at the table center. The four fill the
 *  middle of the CENTER_GAP. */
export const PLACARD = { w: 400, h: 236 } as const;
export const PLACARD_GAP = 8;    // between placards, across each of the two seams
/** The most room the stack takes at the table center, sideways. The placards move apart
 *  by half of it to each side. */
export const STACK_SPAN_MAX = 4 * CARD_W;
export const MAT_INSET = 8;      // quadrant edge → the mat's outline
const PILE_W = CARD_TEX.w * PILE_SCALE;          // 84
const PILE_GAP = 16;             // vertical gap between piles in the column
const PILE_LABEL_GAP = 24;       // pile bottom → its count label baseline
// Per-card thickness step for a stacked pile. The vertical step is toward the far
// (top, small-y) edge — "away from the camera" — so in perspective
// the stack recedes into height. The lateral step points *outward*, toward the pile's
// own corner (its sign flips with the seat side), so each card peeks out on the
// away-and-outward side the way perspective leans it. A single fixed +x only lined up
// at the top-right corner and skewed the other three; pure -y killed the peek and
// read flat. Outward-per-corner gives every pile the top-right's convincing lean.
const PILE_STEP_AWAY = 2.2;      // world px per card toward the far edge (recession)
const PILE_STEP_OUT = 1.6;       // world px per card outward (the visible thickness peek)
const PILE_DEPTH_MAX = 7;        // cards past this share the top slot (label carries true size)

// ── the fixed world ──────────────────────────────────────────────────────────

/** From the side of a quadrant to its board, past the pile column. The first cell's gap is
 *  part of the room between the two. */
const PILE_SIDE = EDGE_MARGIN + PILE_W + INNER_GAP - (CELL_W - CARD_W) / 2;
/** From the rail to the board: the nameplate, beside which an opponent's hand
 *  is held, and room for the tapped lands that reach out of their cells toward it. */
const RAIL_BAND = EDGE_MARGIN + PLATE_RAIL_ROOM + NAMEPLATE.h + PLATE_GAP + Math.ceil(TAPPED_HALF_H - CELL_H / 2);

/** The cloth's extent, in table units: two by two quadrants, each half the gap, a board and
 *  what lies around it. A constant — never a function of the player count: short lobbies are
 *  AI-filled, so the world is always four seats. */
const FELT = {
  w: 2 * (PILE_SIDE + BOARD.w + SIDE_MARGIN),
  h: 2 * (CENTER_GAP / 2 + BOARD.h + RAIL_BAND),
} as const;
/** The wooden rail the felt is inlaid into (the scene bakes it at this width).
 *  A place setting lives on the *cloth*: quadrants tile the felt, not the table
 *  top, so a pile or a nameplate never rides up onto the wood
 *  (reviewed 2026-08-01 — the corner pile and the plate both overlapped it). */
export const RAIL = 58;
/** The whole table top, rail included — the extent the camera frames and the felt
 *  texture is baked at. */
export const WORLD = { w: FELT.w + 2 * RAIL, h: FELT.h + 2 * RAIL } as const;
/** The table's center. */
export const MIDDLE: Point = { x: WORLD.w / 2, y: WORLD.h / 2 };
/** How much wider the table is than the one the camera's distances and speeds were chosen
 *  at, by eye: they grow with it, so that it looks and handles the same. */
export const TABLE_GROWTH = WORLD.w / 2516;

/** The strip between the near boards and the far ones, the table's full width. */
export const gapRect = (): Rect => ({ x: 0, y: MIDDLE.y - CENTER_GAP / 2, w: WORLD.w, h: CENTER_GAP });

// ── piles and hands ──────────────────────────────────────────────────────────

export type PileZone = 'library' | 'graveyard' | 'exile' | 'command';
export const PILE_FOOTPRINT = { w: PILE_W, h: CARD_TEX.h * PILE_SCALE } as const;
export const PILE_LABEL: Record<PileZone, string> =
  { library: 'DECK', graveyard: 'GRAVE', exile: 'EXILE', command: 'CMD' };
// The pile column top→bottom for a *near* (bottom) seat: the command zone at the
// top, then exile, the deck, and the graveyard. A far (top) seat mirrors it (point
// symmetry — two people across one table), so every zone sits at the same physical
// spot relative to whoever owns it.
const PILE_COLUMN_NEAR: PileZone[] = ['command', 'exile', 'library', 'graveyard'];
const LIBRARY_MAX_VISIBLE = 8;   // a library is a stack of backs, not 70 actors

// The opponent's held fan advances this far per card. A longer stride spreads the
// fan wider for the same vertical rise, so the arc reads flatter — the top seats'
// backs no longer bunch into a steep hump against the rail (reviewed 2026-07-23).
const OPP_HAND_ADVANCE = OPP_HAND_SCALE * CARD_TEX.w * 0.5;

/** Most backs an opponent's fan ever draws (Issues.txt #11). Past this the fan
 *  stops growing and its end cards dissolve instead: a Windfall or a Whispering
 *  Madness leaves someone holding twenty, and twenty backs march clean out of the
 *  quadrant and across their neighbour's board. Nobody counts a fan anyway — the
 *  number beside it is the public information, and past ten the fan's whole job is
 *  to say "a lot, and it is a hand". */
export const OPP_HAND_MAX = 10;
/** How many cards at each end of an elided fan dissolve, and how far. Index 0 is
 *  the outermost. */
const OPP_HAND_FADE = [0.28, 0.6, 0.85] as const;

/** How many backs an opponent's hand of `n` actually draws. */
export function opponentHandDrawn(n: number): number {
  return Math.min(Math.max(0, n), OPP_HAND_MAX);
}

/** Half the width a face-down opponent hand of `n` cards occupies, for placing the
 *  count glyph just past the fan (shared by layout + the furniture pass). Measured
 *  on the *drawn* fan, so an elided hand's glyph still sits against its edge. */
export function opponentHandHalfWidth(n: number): number {
  const drawn = opponentHandDrawn(n);
  if (drawn <= 0) return 0;
  return ((drawn - 1) / 2) * OPP_HAND_ADVANCE + (OPP_HAND_SCALE * CARD_TEX.w) / 2;
}

// ── seat → quadrant ──────────────────────────────────────────────────────────

export interface Corner { left: boolean; bottom: boolean }

// Display index (0 = you) → quadrant corner, per the §7.2 mockup.
// Design §7.2: "you are bottom-left, and turn order runs clockwise from there."
// On screen (y grows downward) clockwise from bottom-left is up the left side,
// across the top, then down the right — NOT along the bottom first. Shipped
// counter-clockwise until 2026-07-30 (Issues.txt #17): the seat after you sat to
// your right on screen while the log said they followed you, so the compass and
// the 1–4 keys ran against the direction play actually moved.
export const CORNER_BY_DISPLAY: readonly Corner[] = [
  { left: true, bottom: true },    // 0 you        — bottom-left
  { left: true, bottom: false },   // 1 next       — top-left
  { left: false, bottom: false },  // 2 across     — top-right
  { left: false, bottom: true },   // 3 last       — bottom-right
];

/** All the fixed geometry of one seat's place setting, shared by `layoutWorld`
 *  (to place cards) and the scene (to draw furniture). */
export interface SeatLayout {
  display: number;                 // 0 = you
  player: Player;
  corner: Corner;
  quadrant: Rect;
  mat: Rect;                       // the quadrant inset by MAT_INSET on every side
  placard: Rect;                   // the life placard, in the center corner
  out: 1 | -1;                     // sign from the seam toward the outer edge (y)
  board: Rect;                     // where permanents lie: BOARD_COLS × BOARD_ROWS cells
  bandY: number;                   // centre-y of the nameplate + pile band
  nameplate: Rect;
  piles: Record<PileZone, Point>;  // pile anchor centres
  handFan: Point;                  // centre of the opponent hand fan
}

/** Rotate the seat array so `me` is display seat 0 (bottom-left), and order the
 *  rest by turn order so display 1 is whoever plays next, laid out clockwise
 *  around the table (§7.2).
 *
 *  The walk runs **backwards** through `state.players` because 1.4.60 hands us
 *  that list in the opposite direction to play: turns advance by *decreasing*
 *  index, wrapping (measured on three live captures 2026-07-30 — tap 5KM63T with
 *  me at index 2 goes 2 → 1 → 0 → 3 → 2 …, and 77W9PG / 4BT27D agree). Walking it
 *  forward — which we did until then — seated the previous player where the next
 *  one belongs, so the camera's turn-follow crawled anticlockwise around a table
 *  whose seat keys and compass ran clockwise (Issues.txt #17, second half). */
export function displaySeats(state: GameState): Player[] {
  const players = state.players;
  const n = players.length;
  if (n === 0) return [];
  let meIndex = players.findIndex(p => p.id === state.me.playerId);
  if (meIndex < 0) meIndex = 0;
  const out: Player[] = [];
  for (let d = 0; d < n; d++) {
    const p = players[(((meIndex - d) % n) + n) % n];
    if (p !== undefined) out.push(p);
  }
  return out;
}

/** Display index of the seat holding `playerId`, or -1. Drives camera follow. */
export function seatOfPlayer(state: GameState, playerId: Id | undefined): number {
  if (playerId === undefined) return -1;
  return displaySeats(state).findIndex(p => p.id === playerId);
}

function quadrantRect(corner: Corner): Rect {
  const hw = FELT.w / 2;
  const hh = FELT.h / 2;
  return { x: RAIL + (corner.left ? 0 : hw), y: RAIL + (corner.bottom ? hh : 0), w: hw, h: hh };
}

/** The world rectangle a display seat occupies (0 = you, bottom-left). Exported
 *  so the camera framing assertions can check each quadrant lands in view. */
export function seatQuadrantRect(display: number): Rect {
  return quadrantRect(CORNER_BY_DISPLAY[((display % 4) + 4) % 4]!);
}

function seatGeometry(display: number, player: Player): SeatLayout {
  const corner = CORNER_BY_DISPLAY[display] ?? CORNER_BY_DISPLAY[0]!;
  const q = quadrantRect(corner);
  const out: 1 | -1 = corner.bottom ? 1 : -1;

  const outerEdge = corner.bottom ? q.y + q.h : q.y;       // rail side

  const mat: Rect = {
    x: q.x + MAT_INSET, y: q.y + MAT_INSET, w: q.w - 2 * MAT_INSET, h: q.h - 2 * MAT_INSET,
  };
  // The vertical seam is a left quadrant's right edge and a right one's left edge.
  const placard: Rect = {
    x: corner.left ? q.x + q.w - PLACARD_GAP / 2 - PLACARD.w : q.x + PLACARD_GAP / 2,
    y: corner.bottom ? q.y + PLACARD_GAP / 2 : q.y + q.h - PLACARD_GAP / 2 - PLACARD.h,
    w: PLACARD.w, h: PLACARD.h,
  };

  // Piles are a vertical column at the outer horizontal elbow (§7.2 ".zones"); the
  // board is inset past it so cards never collide with the stacks.
  const board: Rect = {
    x: corner.left ? q.x + PILE_SIDE : q.x + q.w - PILE_SIDE - BOARD.w,
    y: corner.bottom ? q.y + CENTER_GAP / 2 : q.y + q.h - CENTER_GAP / 2 - BOARD.h,
    ...BOARD,
  };

  // The pile column, anchored at the player's outer corner. Far seats mirror the
  // near order so a zone lands at the same spot relative to whoever sits there.
  const pileColX = corner.left
    ? q.x + EDGE_MARGIN + PILE_W / 2
    : q.x + q.w - EDGE_MARGIN - PILE_W / 2;
  const columnOrder = corner.bottom ? PILE_COLUMN_NEAR : [...PILE_COLUMN_NEAR].reverse();
  const pileStep = PILE_H + PILE_LABEL_GAP + PILE_GAP;
  // The graveyard is the rail end of the order (§7.2): pin it a fixed margin off
  // the outer corner — a discard pile in the elbow, not floating mid-quadrant —
  // and run the column back toward the seam from there. Centring it over the
  // (short) 4-pile column left the corner conspicuously empty (reviewed 2026-07-23).
  // A pile's count label sits *below* it (toward larger y); for a bottom seat the
  // corner pile is the lowest, so its label would spill past the felt — lift the
  // whole column by that label's height so the text clears the corner.
  const cornerLabelRoom = corner.bottom ? PILE_LABEL_GAP : 0;
  const cornerPileY = outerEdge - out * (EDGE_MARGIN + PILE_H / 2 + cornerLabelRoom);
  const colTopY = corner.bottom ? cornerPileY - (columnOrder.length - 1) * pileStep : cornerPileY;
  const piles = {} as Record<PileZone, Point>;
  columnOrder.forEach((zone, i) => {
    piles[zone] = { x: pileColX, y: colTopY + i * pileStep };
  });

  // Nameplate + the opponent's held fan share the band at the outer vertical edge,
  // inboard of the pile column (§7.2 ".plate"). It hugs the rail — a nameplate is
  // short, so inset it by its *own* half-height, not a pile's, or the rail carries
  // a dead band (reviewed 2026-07-23) — plus PLATE_RAIL_ROOM. The fan sits
  // beside the nameplate.
  const bandY = outerEdge - out * (EDGE_MARGIN + PLATE_RAIL_ROOM + NAMEPLATE.h / 2);
  // Its outer end is where the outermost cards of the board start.
  const cardInset = (CELL_W - CARD_W) / 2;
  const nameX = corner.left ? board.x + cardInset : board.x + board.w - cardInset - NAMEPLATE.w;
  const nameplate: Rect = { x: nameX, y: bandY - NAMEPLATE.h / 2, w: NAMEPLATE.w, h: NAMEPLATE.h };
  const handHalf = opponentHandHalfWidth(player.handSize);
  const handFan: Point = corner.left
    ? { x: nameX + NAMEPLATE.w + HAND_GAP + handHalf, y: bandY }
    : { x: nameX - HAND_GAP - handHalf, y: bandY };

  return {
    display, player, corner, quadrant: q, mat, placard, out,
    board, bandY, nameplate,
    piles, handFan,
  };
}

/** Every seat's fixed furniture geometry, in display order (0 = you). */
export function seatLayouts(state: GameState): SeatLayout[] {
  return displaySeats(state).map((p, d) => seatGeometry(d, p));
}

// ── card placement ───────────────────────────────────────────────────────────

function place(
  out: PlacedActor[], key: string, card: Card | undefined, objectId: Id | undefined,
  p: ActorPlacement,
): void {
  out.push({ key, card, objectId, space: 'world', placement: p });
}

// ── attachments ──────────────────────────────────────────────────────────────
// Auras and equipment don't get grid slots of their own: they ride under the
// permanent they are attached to, exactly as they sit on a real table. The host
// may live in another seat's quadrant (a Pacifism you control on their creature)
// or out in the center gap (a sword on an attacker) — the attachment follows it
// wherever it ends up, which is why nesting is resolved across the whole table
// rather than per seat.

/** Who is attached to whom, table-wide. `nested` is every permanent that has been
 *  adopted by a host (so the board and combat withhold it). `onPlayer` is the
 *  permanents attached to a *player* (curses): they sit in front of the cursed
 *  player, like paper — not in their caster's grid (Issues.txt #26). */
interface AttachIndex {
  byHost: ReadonlyMap<Id, Permanent[]>;
  nested: ReadonlySet<Id>;
  onPlayer: ReadonlyMap<Id, Permanent[]>;
  /** Which way a permanent is drawn facing. */
  facingOf(id: Id): number;
}

/** Whether `p`'s host chain ends somewhere — corrupt state could hand us a cycle
 *  (A on B, B on A), which would nest forever, so those stay in the grid. */
function chainTerminates(p: Permanent, perms: ReadonlyMap<Id, Permanent>): boolean {
  const seen = new Set<Id>([p.id]);
  let cur = p;
  for (;;) {
    const nextId = cur.attachedTo;
    if (nextId === undefined) return true;
    const next = perms.get(nextId);
    if (next === undefined) return true;      // chain leaves the battlefield ⇒ a root
    if (seen.has(next.id)) return false;
    seen.add(next.id);
    cur = next;
  }
}

function attachIndex(state: GameState, facingOf: (id: Id) => number): AttachIndex {
  const perms = new Map<Id, Permanent>();
  for (const pl of state.players) for (const p of pl.battlefield) perms.set(p.id, p);
  const playerIds = new Set(state.players.map(p => p.id));
  const byHost = new Map<Id, Permanent[]>();
  const nested = new Set<Id>();
  const onPlayer = new Map<Id, Permanent[]>();
  for (const pl of state.players) {
    for (const p of pl.battlefield) {
      const hostId = p.attachedTo;
      if (hostId === undefined || hostId === p.id) continue;
      // Attached to a player (a curse): it moves to the cursed seat's grid.
      if (playerIds.has(hostId)) {
        const cursed = onPlayer.get(hostId);
        if (cursed === undefined) onPlayer.set(hostId, [p]); else cursed.push(p);
        nested.add(p.id);
        continue;
      }
      // `attachedTo` can otherwise be stale: anything we can't resolve to a
      // permanent on the felt keeps its own cell.
      if (!perms.has(hostId)) continue;
      if (!chainTerminates(p, perms)) continue;
      const kids = byHost.get(hostId);
      if (kids === undefined) byHost.set(hostId, [p]); else kids.push(p);
      nested.add(p.id);
    }
  }
  return { byHost, nested, onPlayer, facingOf };
}

/** Where a cluster is, and how it is held if it is not lying on the felt. */
type Held = Transform & Pick<ActorPlacement, 'stance'>;

/** Emit everything attached to `host` (recursively — an aura can enchant an aura),
 *  tucked under the transform the host itself will take. Each attachment steps one
 *  peek further past the host's top edge, in the host's own rotated frame, so a
 *  tapped host carries its kit along at the same angle. Emitted
 *  deepest-first and always *before* the host, so the host renders over them and
 *  every attachment shows exactly its name bar. `facing` is the turn the cluster is
 *  drawn with on top of `t`: its top edge is where that puts it. */
function placeAttachments(
  seat: SeatLayout, host: Permanent, t: Held, facing: number, att: AttachIndex, out: PlacedActor[],
): void {
  const kids = att.byHost.get(host.id);
  if (kids === undefined) return;
  const cos = Math.cos(t.rotation + facing);
  const sin = Math.sin(t.rotation + facing);
  for (let i = kids.length - 1; i >= 0; i--) {
    const kid = kids[i]!;
    const dx = ATTACH_SIDE * (i + 1);
    const dy = -ATTACH_PEEK * (i + 1);
    const kt: Held = {
      ...t,
      x: t.x + dx * cos - dy * sin,
      y: t.y + dx * sin + dy * cos,
      // the cluster turns as one — the host's tap owns the angle — and rises as one
    };
    placeAttachments(seat, kid, kt, facing, att, out);
    place(out, kid.id, kid, kid.id, {
      ...kt,
      zone: 'battlefield',
      // The seat whose quadrant the cluster sits in, not the attachment's own
      // controller: an aura on an opponent's creature is over *there*, and must
      // dim and brighten with the board it is lying on (§7.3 camera focus).
      ownerId: seat.player.id,
      faceUp: !(kid.faceDown ?? false),
      // Its own tap state still reads (dim + glyph) even though the angle is the
      // host's — a tapped Equipment must not silently look untapped.
      tapped: kid.tapped,
    });
  }
}

/** One permanent at `t`, over whatever is attached to it. */
function placePermanent(
  seat: SeatLayout, perm: Permanent, t: Held, att: AttachIndex, out: PlacedActor[],
): void {
  placeAttachments(seat, perm, t, att.facingOf(perm.id), att, out);
  place(out, perm.id, perm, perm.id, {
    ...t,
    zone: 'battlefield',
    ownerId: seat.player.id,
    faceUp: !(perm.faceDown ?? false),
    tapped: perm.tapped,
  });
}

/** Which row a permanent belongs to. A land that is *currently* a creature — an
 *  animated Dryad Arbor, a Nissa'd Forest, anything a continuous effect turned
 *  into a body — sits with the creatures, not in the mana row: it blocks, it
 *  attacks, and it has to march to the center gap from somewhere that reads as the
 *  front line. `types` is the permanent's live type line (XMage's PermanentView
 *  reports post-effect types), so this flips both ways on its own. It decides the
 *  default row of a card that has no spot. */
function inLandRow(p: Permanent): boolean {
  return p.types.includes('LAND') && !p.types.includes('CREATURE');
}

/** Every permanent of a seat at its spot. One without a spot takes the first free
 *  default cell: a curse, which lies in front of the player it enchants,
 *  like paper (#26), or any card of a table no bridge laid out (fixtures, the demo).
 *  Permanents fighting in the gap (layoutCombat) keep their place but are not drawn
 *  at it; attachments ride under their host, wherever the host is placed. */
function layoutBoard(
  seats: readonly SeatLayout[], seat: SeatLayout, spots: Readonly<Record<Id, TableSpot>>,
  inCombat: ReadonlySet<Id>, att: AttachIndex, out: PlacedActor[],
): void {
  const bf = seat.player.battlefield.filter(p => !att.nested.has(p.id));
  const cursed = att.onPlayer.get(seat.player.id) ?? [];
  const spotOf = (p: Permanent): TableSpot | undefined => {
    const spot = att.nested.has(p.id) ? undefined : spots[p.id];
    return spot !== undefined && seats.some(s => s.player.id === spot.seat) ? spot : undefined;
  };
  const taken = bf.flatMap(p => spotOf(p) ?? []).filter(s => s.seat === seat.player.id);
  for (const { lands, perms } of [
    { lands: false, perms: [...bf.filter(p => !inLandRow(p)), ...cursed] },
    { lands: true, perms: bf.filter(inLandRow) },
  ]) {
    let down = perms.filter(p => spotOf(p) !== undefined).length;
    for (const perm of perms) {
      let spot = spotOf(perm);
      if (spot === undefined) {
        spot = { seat: seat.player.id, ...defaultSpot(lands, down++, taken) };
        taken.push(spot);
      }
      if (inCombat.has(perm.id)) continue;
      const at = spotToWorld(seats, spot)!;
      const { stance } = spot;
      placePermanent(seat, perm, {
        ...at, rotation: perm.tapped ? TAP_ANGLE : 0, scale: BOARD_SCALE, ...(stance !== undefined && { stance }),
      }, att, out);
    }
  }
}

// ── combat: across the center gap ────────────────────────────────────────────
// Attackers step out into the gap between the near and far boards, each into its own
// controller's half of it, in one row from the center outward. Blockers do the same on
// their side: opposite the attacker, or at its mirror image when it comes from the other
// side of the table. So nobody crosses either center line, whoever attacks whom; the
// arrows (TableScene.drawCombatArrows) say that. All pure layout: the director tweens
// cards into and out of these places like any other transition, which *is* the §9
// attack/block motion (the damage-step lunge is scene juice on top).

const BLOCK_FAN = CARD_W * 0.72;  // between the blockers of one attacker
/** How long the arrow is that always stands at an attacker, from the middle of its card's
 *  front edge: it does not reach the card beside it. */
export const ATTACK_POINTER = CARD_W / 2;

/** Where a seat's attackers and blockers stand: its half of the gap, from the outer edge of
 *  the placards to the outer end of its board. It begins past where the placards are when
 *  they have made room for the widest stack, so they never cover a fighter. */
export function combatStrip({ corner, board }: SeatLayout): Rect {
  const inner = PLACARD_GAP / 2 + PLACARD.w + STACK_SPAN_MAX / 2 + PLACARD_GAP / 2;
  const w = (corner.left ? MIDDLE.x - board.x : board.x + board.w - MIDDLE.x) - inner;
  return {
    x: corner.left ? board.x : MIDDLE.x + inner,
    y: corner.bottom ? MIDDLE.y : MIDDLE.y - CENTER_GAP / 2,
    w, h: CENTER_GAP / 2,
  };
}

/** The step between neighbors in a row of `n`: `natural`, or less when that many would run
 *  past the `run` that their centers have. */
function rowStep(natural: number, run: number, n: number): number {
  return n > 1 ? Math.min(natural, run / (n - 1)) : natural;
}

/** The seat a combat group attacks: the defending player's — or, for a
 *  planeswalker/battle defender, the seat whose battlefield holds it. */
function defenderSeat(defenderId: Id, seats: readonly SeatLayout[]): SeatLayout | undefined {
  for (const s of seats) {
    if (s.player.id === defenderId) return s;
    if (s.player.battlefield.some(p => p.id === defenderId)) return s;
  }
  return undefined;
}

/** Place every combatant of `state.combat` in the gap (see the block comment above) and
 *  return their ids so the board withholds them. Emitted *after* the boards so combatants
 *  render above the rows they stepped out of. Deterministic: places follow combat-group
 *  order, which the wire fixes. */
function layoutCombat(
  state: GameState, seats: readonly SeatLayout[], att: AttachIndex, out: PlacedActor[],
): Set<Id> {
  const ids = new Set<Id>();
  const combat: readonly CombatGroup[] = state.combat ?? [];
  if (combat.length === 0) return ids;

  const permOf = new Map<Id, { perm: Permanent; seat: SeatLayout }>();
  for (const seat of seats) {
    for (const perm of seat.player.battlefield) permOf.set(perm.id, { perm, seat });
  }

  // An attached permanent is already placed under its host (it can't legally fight
  // anyway), and one that was placed keeps its first place: here too would be twice.
  const placeCombatant = (perm: Permanent, seat: SeatLayout, x: number): void => {
    if (ids.has(perm.id) || att.nested.has(perm.id)) return;
    ids.add(perm.id);
    const { y, h } = combatStrip(seat);
    placePermanent(seat, perm, { x, y: y + h / 2, rotation: 0, scale: BOARD_SCALE }, att, out);
  };

  // Every attacker, by seat. A stale id, or a defender who is unknown or in the same
  // quadrant, is skipped here, so the card stays at its ordinary spot, never vanished.
  const rows = new Map<SeatLayout, { perm: Permanent; g: CombatGroup }[]>();
  for (const g of combat) {
    const defender = defenderSeat(g.defenderId, seats);
    for (const aid of g.attackerIds) {
      const hit = permOf.get(aid);
      if (hit === undefined || defender === undefined || defender === hit.seat || att.nested.has(aid)) continue;
      const row = rows.get(hit.seat);
      if (row === undefined) rows.set(hit.seat, [{ perm: hit.perm, g }]); else row.push({ perm: hit.perm, g });
    }
  }

  for (const [seat, row] of rows) {
    const strip = combatStrip(seat);
    const step = rowStep(CELL_W, strip.w - CELL_W, row.length);   // a big attack closes up (#25)
    row.forEach(({ perm, g }, i) => {
      const fromCenter = CELL_W / 2 + i * step;
      const x = seat.corner.left ? strip.x + strip.w - fromCenter : strip.x + fromCenter;
      placeCombatant(perm, seat, x);
      // Its blockers face it from their own strips. Several fan out sideways, and the fan
      // stays in the strip.
      const run = strip.w - CARD_W;
      const fan = rowStep(BLOCK_FAN, run, g.blockerIds.length);
      const half = fan * (g.blockerIds.length - 1) / 2;
      g.blockerIds.forEach((bid, j) => {
        const hit = permOf.get(bid);
        if (hit === undefined) return;
        const facing = hit.seat.corner.left === seat.corner.left ? x : 2 * MIDDLE.x - x;
        const from = combatStrip(hit.seat).x + CARD_W / 2;
        const middle = Math.min(Math.max(facing, from + half), from + run - half);
        placeCombatant(hit.perm, hit.seat, middle - half + j * fan);
      });
    });
  }
  return ids;
}

function layoutPile(
  seat: SeatLayout, zone: PileZone, cards: readonly Card[], out: PlacedActor[],
): void {
  const anchor = seat.piles[zone];
  const outward = seat.corner.left ? -1 : 1;   // toward this pile's own outer corner
  // Newest last renders on top (added later); each card steps away from the camera
  // (toward the far edge) and outward toward its corner, so perspective reads the stack
  // as height and each card peeks out on the away-and-outward side. The step caps so
  // a deep pile can't climb into the zone above (the label carries true size).
  cards.forEach((card, i) => {
    const d = Math.min(i, PILE_DEPTH_MAX);
    place(out, card.id, card, card.id, {
      x: anchor.x + outward * d * PILE_STEP_OUT,
      y: anchor.y - d * PILE_STEP_AWAY,
      rotation: 0,
      scale: PILE_SCALE,
      zone: zone === 'command' ? 'command' : zone,
      ownerId: seat.player.id,
      faceUp: !(card.faceDown ?? false),
    });
  });
}

function layoutLibrary(seat: SeatLayout, out: PlacedActor[]): void {
  // A stack of face-down backs conveying depth — not one actor per card. Synthetic
  // keys (library cards carry no id on the wire); T2 draws from the top.
  const anchor = seat.piles.library;
  const outward = seat.corner.left ? -1 : 1;   // toward this pile's own outer corner
  const n = Math.min(seat.player.librarySize, LIBRARY_MAX_VISIBLE);
  const top = seat.player.topCard;   // revealed while a Future Sight-class effect holds (§6)
  const backs = top !== undefined ? n - 1 : n;
  for (let i = 0; i < backs; i++) {
    place(out, `${seat.player.id}:library:${i}`, undefined, undefined, {
      x: anchor.x + outward * i * PILE_STEP_OUT,
      y: anchor.y - i * PILE_STEP_AWAY,
      rotation: 0, scale: PILE_SCALE, zone: 'library', ownerId: seat.player.id, faceUp: false,
    });
  }
  if (top !== undefined && seat.player.librarySize > 0) {
    // The real card, face-up, under its real id: hover previews it, a prompt can
    // ring it, and drawing it tweens library → hand as an ordinary actor move.
    place(out, top.id, top, top.id, {
      x: anchor.x + outward * backs * PILE_STEP_OUT,
      y: anchor.y - backs * PILE_STEP_AWAY,
      rotation: 0, scale: PILE_SCALE, zone: 'library', ownerId: seat.player.id, faceUp: true,
    });
  }
}

function layoutOpponentHand(seat: SeatLayout, out: PlacedActor[]): void {
  const n = opponentHandDrawn(seat.player.handSize);
  const elided = seat.player.handSize > n;
  const mid = (n - 1) / 2;
  for (let i = 0; i < n; i++) {
    const t = i - mid;
    // Past the cap the fan is a sample, so its ends dissolve rather than stopping:
    // a hard edge on a capped fan is a lie about the size, a fade is an ellipsis
    // (#11). The count glyph beside it carries the real number.
    const fromEnd = Math.min(i, n - 1 - i);
    const alpha = elided ? OPP_HAND_FADE[fromEnd] : undefined;
    place(out, `${seat.player.id}:hand:${i}`, undefined, undefined, {
      // A tight fan of backs beside the nameplate — the count is public, the faces
      // are not (§7.2). The middle rides highest (smaller y) so the arc's interior
      // is on the bottom, like a hand held from below — the same for every seat.
      x: seat.handFan.x + t * OPP_HAND_ADVANCE,
      y: seat.handFan.y + Math.abs(t) * 3,
      rotation: t * 0.045,
      scale: OPP_HAND_SCALE, zone: 'hand', ownerId: seat.player.id, faceUp: false,
      ...(alpha !== undefined ? { alpha } : {}),
    });
  }
}

/** The whole felt as placed actors — pure, viewport-independent (design §6.2).
 *  `spots` is where the battlefield cards lie (protocol §10.2), or are held.
 *  The stack is *not* here: it moved to the screen-space layer (`layoutScreen`, a
 *  right-edge pile) so it never hides behind the felt's perspective and shares a
 *  layer with the hand for the cast animation (T4).
 *  The cards are drawn facing their controllers (layout/facing.ts). Placements carry no
 *  facing; it only moves the attachments. */
export function layoutWorld(state: GameState, spots: Readonly<Record<Id, TableSpot>>): PlacedActor[] {
  const out: PlacedActor[] = [];
  const me = state.me.playerId;
  const seats = seatLayouts(state);

  // Combat is computed first (the board must withhold the fighters) but appended
  // last, so combatants render above the rows they stepped out of.
  const att = attachIndex(state, id => cardFacing(state, seats, id));
  const combatants: PlacedActor[] = [];
  const inCombat = layoutCombat(state, seats, att, combatants);

  for (const seat of seats) {
    layoutBoard(seats, seat, spots, inCombat, att, out);
    layoutLibrary(seat, out);
    layoutPile(seat, 'graveyard', seat.player.graveyard, out);
    layoutPile(seat, 'exile', seat.player.exile, out);
    layoutPile(seat, 'command', seat.player.commandZone as CommandObject[], out);
    if (seat.player.id !== me) layoutOpponentHand(seat, out);
  }

  out.push(...combatants);
  return out;
}
