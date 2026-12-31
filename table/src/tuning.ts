// Feel-tuning constants (prompts-on-the-table §9). Deliberately plain consts —
// adjusting one is a rebuild, not a settings surface (decided 2026-07-25).

import { TABLE_GROWTH } from './layout/world';

/** Drag-to-cast: the bottom fraction of the viewport that still means "hand".
 *  A card released above this line casts; at or below it, it goes back to the hand,
 *  in the slot it is over.
 *  0.33 is the accepted starting point; Ricardo expects to tune toward 0.25. */
export const CAST_THRESHOLD = 0.33;

/** How far past the top of the hand's band (px) the pointer takes a dragged hand card
 *  before it becomes a card of the 3D table, and how far back before it is a hand card on
 *  the screen again. */
export const SWAP_HYSTERESIS_PX = 12;

/** Pointer travel (px) before a press on a hand card becomes a drag rather
 *  than a click. Below this, the press stays an ordinary click-to-cast. */
export const DRAG_SLOP_PX = 6;

/** How long the pointer rests on a card before its preview opens (ms). A few frames: it
 *  reads as at once, and a pointer that only sweeps over a card opens nothing. */
export const HOVER_DWELL_MS = 60;

/** How long a not-cast card takes to slide back into the fan (ms). */
export const DRAG_HOME_MS = 180;

/** The farthest from the eye (table units) that the point the free camera turns about may be:
 *  where it is when the middle of the window shows the table's plane farther off, or not at all. */
export const ORBIT_REACH = 4000 * TABLE_GROWTH;

/** How long the picture of a view, which is slid clear of the hand and the panels, takes to
 *  slide back to the middle of the window once the free camera takes over (ms). */
export const FREE_CENTER_MS = 260;

/** How long the free camera takes from a standstill to its full speed over the ground (ms). */
export const PAN_RISE_MS = 90;

/** How long it takes to come to rest once the keys are up (ms), and how far past its resting
 *  point it goes on the way: a part of the distance from where the keys came up. */
export const PAN_SETTLE_MS = 260;
export const PAN_OVERSHOOT = 0.04;

/** How long the hand's fan on the 3D table takes to appear when I first have a hand (ms). */
export const FAN_FADE_MS = 150;

/** How long a carousel scroll, a hand-fan scroll, or the hand making room for a
 *  dragged card settles (ms). */
export const PAGE_TURN_MS = 160;

/** How long a battlefield card takes to slide to a new spot (ms). Short: another
 *  player's drag arrives as a stream of these. */
export const SPOT_MOVE_MS = 120;

/** How high above the felt a permanent is while a player moves it (table units). */
export const MOVE_LIFT = 60;

/** How long it takes to fall to the felt from there (ms). */
export const MOVE_FALL_MS = 140;

/** How long a card another player is moving stays up with no word of it (ms). Then it comes
 *  down where it is: its mover holds it still, or is gone. */
export const FLOAT_LINGER_MS = 1500;

/** The least time between two relayed positions of a card being dragged (ms). The
 *  protocol's limit (§10.2). */
export const LIVE_MOVE_GAP_MS = 50;

/** How long the arrow of a declared attacker takes to reach what it attacks (ms). */
export const ATTACK_ARROW_GROW_MS = 220;

/** How long a dropped card waits where it was dropped for the bridge to confirm the
 *  move (ms), before it goes back to where the table has it. */
export const DROP_CONFIRM_MS = 2000;

/** A ping's ripple: how long it runs (ms), and the radius it starts and ends at
 *  and the ring's width (table units; a permanent is about 124 wide). */
export const PING_MS = 900;
export const PING_RADIUS = { from: 16, to: 120 } as const;
export const PING_WIDTH = 7;

/** The least time between two ping sounds on this client (ms): four seats
 *  pinging at once should not become a drum roll. */
export const PING_SOUND_GAP_MS = 150;
