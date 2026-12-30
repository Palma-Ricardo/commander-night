// The camera's presets (design §7.3): how each view frames the table. There are few: the
// whole table, plus one per seat. They answer "show me that player", interpolate
// predictably (T2) and unit-test trivially. All pure geometry here; the follow/override
// state machine is in controller.ts, and the free camera in pose.ts and stance.ts.
//
// Framing rules made concrete:
//  • The world is fitted into the viewport *above* the hand band, so every seat
//    lands clear of the hand at every window size (§13 exit criterion).
//  • A focused seat is framed against the middle of the table, not centred: its
//    outer (rail) corner is pinned to the safe-area corner, so the contested
//    centre and the neighbouring boards stay in shot (§7.3).
//  • The zoom stops short of filling the window, so neighbours bleed in at the
//    edges — that bleed is what proves it is one table (§7.3).
//
// Perspective (T4): the felt leans back like a real table. A preset says how far it leans
// and where the picture of it goes; pose.ts turns that into a camera, and is the only
// place that projects. The framing fits and pins the felt as it looks once leaned back, so
// the near (bottom) edge, which perspective makes wider, never overflows the hand band.

import type { Point, Rect, Size } from '../layout/types';
import { handBandHeight, isCompactViewport } from '../layout/screen';
import { WORLD } from '../layout/world';
import { poseOf, project, sameCamera, tableToWorld3d, type CameraShot } from './pose';

export type CameraView = { kind: 'table' } | { kind: 'seat'; seat: number };
export const TABLE_VIEW: CameraView = { kind: 'table' };
export const seatView = (seat: number): CameraView => ({ kind: 'seat', seat });

/** A view of the table (§7.3). `tilt` is the lean angle of the felt, easing flatter as
 *  the lens comes in (~15° whole-table, 10° on a far seat, 6° on a near one — you look
 *  more steeply down at your own board). `scale` is the screen px per table px along the
 *  line the felt leans about, its horizontal center line, and `x`, `y` are where the
 *  table's origin would be if it did not lean. `poseOf` makes a camera of it. */
export interface CameraPreset { x: number; y: number; scale: number; tilt: number }

/** Whether two presets project every point identically. */
export function samePreset(a: CameraPreset, b: CameraPreset): boolean {
  return a.x === b.x && a.y === b.y && a.scale === b.scale && a.tilt === b.tilt;
}

/** Whether two shots show the table identically. */
export function sameShot(a: CameraShot, b: CameraShot): boolean {
  if (!samePreset(a.preset, b.preset)) return false;
  return a.pose === undefined || b.pose === undefined ? a.pose === b.pose : sameCamera(a.pose, b.pose);
}

const SAFE_MARGIN = 16;          // inset from the window edges
// The top-right compass HUD sits over the felt (styles.css: 162px wide, 12px in),
// anchored *left of* the log rail (`right: var(--rail-w) + 12px`), so it always
// overhangs the log gutter by a fixed amount into the felt. It only *covers* a
// board, though, when a right-column seat is zoomed in — its pile column runs up
// the outer-right edge, straight under the compass. Reserve the overhang only for
// those views (see camera()); the whole-table view and the left seats keep the
// full felt width, where the compass merely clips an empty far corner.
export const HUD_RIGHT_OVERHANG = 180;  // compass width + its margin + a small gap
// In a small window the compass folds to one small button, so a right seat only has
// to clear that — reserving the full 180px of an 844px window threw away a fifth of
// the felt.
export const HUD_RIGHT_OVERHANG_COMPACT = 56;
const SAFE_MARGIN_COMPACT = 6;
const TABLE_FILL = 0.98;         // whole-table zoom leaves a thin rail
const SEAT_FILL = 0.98;
// How far a seat view reaches past the felt centre (world px). The framing is
// height-limited, so BLEED_Y sets the zoom: it must be small enough that a seat
// fills the frame — otherwise a re-frame barely changes the picture and follow
// reads as "nothing moved", with neighbouring seats indistinguishable (reviewed
// 2026-07-23). BLEED_X stays generous (it never limits the fit) so the contested
// centre and the horizontal neighbour still bleed in. Net seat zoom ≈ 1.7× the
// whole-table view, under the ~2× ceiling where the whole quadrant stops fitting.
const BLEED_X = 380;
const BLEED_Y = 120;
const TILT_TABLE = 15 * Math.PI / 180;
const TILT_SEAT_FAR = 10 * Math.PI / 180;   // the two far seats (top row)
const TILT_SEAT_NEAR = 6 * Math.PI / 180;   // your seat + its neighbour (bottom row)
/** The box on the screen around `rect` of the table, seen at `preset`. Its corners are its
 *  extremes there. A preset has the whole table well ahead of its eye. */
function seenBounds(preset: CameraPreset, viewport: Size, { x, y, w, h }: Rect) {
  const pose = poseOf(preset, viewport);
  const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    .map(([px, py]) => project(pose, viewport, tableToWorld3d({ x: px!, y: py! }))!);
  const xs = corners.map(c => c.x), ys = corners.map(c => c.y);
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

/** Where the lean alone puts `rect`, before it is scaled and placed: in table px, the
 *  table's center staying where it is. The viewport cancels out, so any will do. */
function leanedBounds(rect: Rect, tilt: number): Rect {
  const { left, right, top, bottom } = seenBounds({ x: 0, y: 0, scale: 1, tilt }, { w: 1, h: 1 }, rect);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** The region the world is framed into: the viewport minus the hand band, a
 *  uniform margin, and `rightInset` — the width the log panel steals from the
 *  right when it is open (§8). Framing into the space *left of* the log is what
 *  keeps a right-seat's pile column out from under it (the mockup sits the felt
 *  and the log side by side); a collapsed log reports 0 and the felt spreads back. */
export function safeArea(viewport: Size, rightInset = 0): Rect {
  const band = handBandHeight(viewport);
  const m = isCompactViewport(viewport) ? SAFE_MARGIN_COMPACT : SAFE_MARGIN;
  return {
    x: m,
    y: m,
    w: Math.max(1, viewport.w - 2 * m - Math.max(0, rightInset)),
    h: Math.max(1, viewport.h - band - m),
  };
}

// Seat corner in world coords (mirrors CORNER_BY_DISPLAY in world.ts). Display 0
// is bottom-left; then clockwise on screen — 1 top-left, 2 top-right, 3 bottom-right.
function seatCorner(seat: number): { left: boolean; bottom: boolean } {
  switch (((seat % 4) + 4) % 4) {
    case 0: return { left: true, bottom: true };
    case 1: return { left: true, bottom: false };
    case 2: return { left: false, bottom: false };
    default: return { left: false, bottom: true };
  }
}

/** Whether a seat's view is framed against the window's left edge. */
export const isLeftSeat = (seat: number): boolean => seatCorner(seat).left;

/** The seat diagonally across the table: from its own side, a far seat lies on the screen
 *  where this near one does from mine. */
export const acrossSeat = (seat: number): number => (seat + 2) % 4;

/** A point's place for someone sitting on the opposite side of the table. */
export const acrossTable = (p: Point): Point => ({ x: WORLD.w - p.x, y: WORLD.h - p.y });

/** The lean angle for a seat view: the near (bottom) seats you look down at more
 *  steeply, so they tilt less than the far ones (matches the §7.2 mockup). */
function seatTilt(seat: number): number {
  return seatCorner(seat).bottom ? TILT_SEAT_NEAR : TILT_SEAT_FAR;
}

/** The world rectangle a seat view frames: from the seat's outer corner to a
 *  point past the felt centre, so the whole quadrant plus the contested middle
 *  and a strip of neighbours are inside it. */
export function seatFocusRect(seat: number): Rect {
  const c = seatCorner(seat);
  const outerX = c.left ? 0 : WORLD.w;
  const outerY = c.bottom ? WORLD.h : 0;
  const innerX = c.left ? WORLD.w / 2 + BLEED_X : WORLD.w / 2 - BLEED_X;
  const innerY = c.bottom ? WORLD.h / 2 - BLEED_Y : WORLD.h / 2 + BLEED_Y;
  return {
    x: Math.min(outerX, innerX),
    y: Math.min(outerY, innerY),
    w: Math.abs(innerX - outerX),
    h: Math.abs(innerY - outerY),
  };
}

/** The preset for a view at a viewport — the whole camera rig's core (design §7.3).
 *  `rightInset` reserves the open log's gutter so nothing frames under it (§8). The
 *  fit and the pin are on the *leaned* bounds, so the perspective bulge of the near
 *  edge stays inside the safe area (T4). */
export function camera(view: CameraView, viewport: Size, rightInset = 0): CameraPreset {
  // Reserve the compass overhang only for a right-column seat, whose pile column
  // runs under it; the whole-table view and left seats keep the full felt width.
  const clearCompass = view.kind === 'seat' && !seatCorner(view.seat).left;
  const overhang = isCompactViewport(viewport) ? HUD_RIGHT_OVERHANG_COMPACT : HUD_RIGHT_OVERHANG;
  const area = safeArea(viewport, rightInset + (clearCompass ? overhang : 0));
  if (view.kind === 'table') {
    // Whole world, leaned, centred in the safe area.
    const b = leanedBounds({ x: 0, y: 0, w: WORLD.w, h: WORLD.h }, TILT_TABLE);
    const scale = Math.min(area.w / b.w, area.h / b.h) * TABLE_FILL;
    return {
      scale,
      x: area.x + (area.w - b.w * scale) / 2 - b.x * scale,
      y: area.y + (area.h - b.h * scale) / 2 - b.y * scale,
      tilt: TILT_TABLE,
    };
  }

  const c = seatCorner(view.seat);
  const tilt = seatTilt(view.seat);
  const focus = seatFocusRect(view.seat);
  const b = leanedBounds(focus, tilt);
  const scale = Math.min(area.w / b.w, area.h / b.h) * SEAT_FILL;
  // Sit the leaned focus flush against the seat's outer side of the safe area, so
  // the seat hugs the window edge and the centre opens toward the middle (§7.3).
  // For a near (bottom) seat the outer corner *is* the leaned extreme, so this
  // reduces to pinning that corner exactly; for a far (top) seat the near edge
  // magnifies past the receded outer corner, so flushing the bounds (not the raw
  // corner) is what keeps that bulge inside the frame — the outer corner then sits
  // slightly inset, which is the correct perspective recession.
  return {
    scale,
    x: c.left ? area.x - b.x * scale : area.x + area.w - (b.x + b.w) * scale,
    y: c.bottom ? area.y + area.h - (b.y + b.h) * scale : area.y - b.y * scale,
    tilt,
  };
}

/** Linear blend of two presets — the director tweens camera moves through this
 *  (§7.3: camera moves are the director's, so they interpolate like any other).
 *  tilt eases along with the rest, so the felt flattens as a seat comes in. */
export function lerpPreset(a: CameraPreset, b: CameraPreset, t: number): CameraPreset {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    scale: a.scale + (b.scale - a.scale) * t,
    tilt: a.tilt + (b.tilt - a.tilt) * t,
  };
}

/** Does the whole world rect `r` project inside the viewport (and above the hand)?
 *  Used to assert framing and to decide the §14 pull-back when a prompt names an
 *  object the lens cannot see. */
export function rectVisible(preset: CameraPreset, r: Rect, viewport: Size, rightInset = 0): boolean {
  const { left, right, top, bottom } = seenBounds(preset, viewport, r);
  return left >= 0 && top >= 0 && right <= viewport.w - Math.max(0, rightInset)
    && bottom <= viewport.h - handBandHeight(viewport);
}
