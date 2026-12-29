// TableScene — owns the single Pixi Application, the flat scene of CardActors
// (design §6.1), the camera rig (§7.3), and the director (§6.3). T2 makes the
// table move: instead of snapping actors to a fresh layout, the scene hands each
// (state, events) step to the director, which drives it as a timed transition and
// only then advances `presented`. The scene is the director's `DirectorSink` — it
// turns a transition into actor tweens (survivors ease between layouts, new
// actors fly in from the zone their `move` event names, cards crossing the
// world↔screen seam are re-projected so they stay glued), and it runs the Pixi
// ticker that advances every tween + the interpolated camera each frame.
//
// Actors live in one flat layer, never inside a zone container, so a card is one
// persistent actor across hand ↔ battlefield ↔ graveyard ↔ exile (§3, §6.1): the
// same stable key appears in the before/after layouts, so the director tweens it
// rather than destroying and recreating it. The stack's ephemeral id is adopted
// onto that stable key via `stackLink` (scene/keys.ts), unifying cast → resolve.

import {
  Application, Container, FillGradient, Graphics, PerspectiveMesh, Rectangle, Texture,
} from 'pixi.js';
import type { FederatedPointerEvent, TextureSource } from 'pixi.js';
import type {
  Card, GameEvent, GameState, Id, NightScene, Phase, Ping, PingTarget, Player, SceneActor, ScryfallResolver,
  Spot, Step, Verb, Zone,
} from '@night/core';
import { moveInOrder, orderHand } from '@night/core/state/hand-order';
import { quickTapSources } from '@night/core/state/quicktap';
import { affordanceFor, commanderDamageRows, commanderNames, me as myPlayer } from '@night/core/state/selectors';
import { seatColor, seatColorNumber } from '@night/core/state/seat-colors';
import type { PromptStoreState } from '@night/core/stores/prompt';
import { CardActor, LUNGE_IMPACT_AT } from '../render/CardActor';
import { CardTextures, identityColor, type Tier } from '../render/textures';
import { loadManaPips } from '../render/manaPips';
import { Effects } from '../render/Effects';
import {
  layoutWorld, NAMEPLATE, OPP_HAND_MAX, OPP_HAND_SCALE, PILE_FOOTPRINT, PILE_LABEL, PLACARD, RAIL,
  opponentHandHalfWidth, seatLayouts, WORLD, type PileZone, type SeatLayout,
} from '../layout/world';
import { worldToSpot } from '../layout/board-rect';
import { seatPointToWorld, worldToSeatPoint } from '../layout/seat-point';
import type {
  ActorPlacement, ActorSpace, PlacedActor, Point, Rect, Size, Transform,
} from '../layout/types';
import {
  camera, samePreset, worldToScreen, screenToWorld, depthScaleAt, type CameraPreset, type CameraView,
} from '../camera/camera';
import { Director, type DirectorSink } from './Director';
import { FurnitureLabels, labelWidth, type FurnitureLabel } from './FurnitureLabels';
import { classifyPress, isTouchPointer, type PressVerdict } from './gesture';
import { layoutKeyed, type StackLinks } from './keys';
import { canMoveCards, createMoveThrottle, isFighting, isMovable } from './move-drag';
import { CAST_THRESHOLD, DRAG_HOME_MS, DRAG_SLOP_PX, DROP_CONFIRM_MS, HOVER_DWELL_MS, PAGE_TURN_MS } from '../tuning';
import { handFanAlphaAt, handSlotAt, handSlotX, layoutHandFan, layoutScreen, stackAnchor, type HandFan } from '../layout/screen';
import {
  carouselContent, layoutCarouselStrip, stripAlphaAt,
  type BrowseZone, type CarouselContent, type CarouselEntry, type CarouselStrip,
} from '../layout/carousel';
import {
  carouselStore, offsetFor, scrollCarousel, setHandOffset, setOffset,
} from './carousel-store';
import { promptObjectIds, promptSpreadsStack, promptWantsStack, stackTargetIds } from './prompt-objects';
import {
  highlightForAffordance, HL_COMBAT, HL_SOURCE, HL_TARGET, isClickable, rectContains,
  type Projector, type ScreenAnchor,
} from './interaction';

/** Zones whose cards every seat can see, so a ping may name one by id (§10.1). */
const PUBLIC_ZONES: ReadonlySet<Zone> = new Set(['battlefield', 'stack', 'graveyard', 'exile', 'command']);

// ── the palette (design §7.2, Issues.txt #3) ─────────────────────────────────
// Lifted from the mockup's `:root` (table-mockup-reference) rather than eyeballed.
// What shipped through the first night was a flat mid-green slab with no rail, no
// gradient and four hard-edged discs of "lamplight": legible, but it read as a
// diagram of a table rather than a table. The named tokens below are the mockup's;
// where our renderer can't do a CSS thing directly (gradients on keystoned quads)
// the comment says what we do instead.
const ROOM = 0x060907;         // --void: the dark beyond the table
const ROOM_MID = 0x101713;     // the room's radial-gradient centre, behind the table
const WOOD = 0x241a11;         // --wood: the rail the felt is inlaid into
const WOOD_HI = 0x3a2a19;      // --wood-hi
const WOOD_LO = 0x150f09;
// The felt is a radial pool, not a colour: bright where the lamp falls, sinking to
// near-black in the corners. These are the mockup's four stops.
const FELT_STOPS = [0x2a3a30, 0x1e2b23, 0x17211b, 0x121a16] as const;
const FELT = FELT_STOPS[1];    // the representative mid-tone, for anything flat
const LAMP = 0xe8c07a;         // the hanging lamp's warm core
const BRASS = 0xc99a46;        // --brass
const BRASS_HI = 0xf2c86c;     // --brass-hi: life totals, your own plate's edge
const BRASS_DIM = 0x7e6330;    // --brass-dim: an opponent's plate edge
const BRASS_FILL = 0x2a2317;   // plate face (top of the mockup's plate gradient)
const BRASS_FILL_LO = 0x1a1610;// ...and its bottom
const OWN_FILL = 0x3a2e17;     // your own plate sits a stop brighter
const OWN_FILL_LO = 0x221b10;
const INK = 0xeae5d8;          // --ink
const INK_2 = 0xa6b0a9;        // --ink-2
const INK_3 = 0x6c7871;        // --ink-3
const DIM_ALPHA = 0.72;
// Danger chips: incoming damage, poison, and a commander whose owner is unknown.
const DANGER = 0xd2452f;       // --danger
const DMG_INK = 0xffd9d2;
const DMG_FILL = 0x7a2318;
const DMG_EDGE = DANGER;
const HIT_FILL = 0x3b1a12;     // a nameplate taking unblocked damage
const HIT_FILL_LO = 0x23100b;
const PALE_CHIP_INK = 0x1a1a1a;   // on a yellow or white seat's commander-damage chip
const PLATE_CMDR_INK = 0xa98f5e;  // the mockup's `.cm` — brass gone quiet, under the name
const PLATE_PAD = 13;             // plate edge → its first mark
const PLATE_MARK_GUTTER = 17;     // …and the slot the active-player bead sits in, lit or not

const PLACARD_PAD = 8;            // placard edge → life, and → the last chip
const PLACARD_LIFE_GAP = 8;       // life → the first chip
const PLACARD_CHIP_GAP = 4;
const PLACARD_CHIP_H = 24;
// How heavy the edge of a plate gets while its player can be picked, is, or is hit.
const PLATE_ALERT = { target: 2.5, picked: 4, danger: 2 };
const PLACARD_ALERT = { target: 4, picked: 5, danger: 3.5 };

// Table geometry, in world px. The felt is *inlaid* into a wooden rail (the
// mockup's `--rail: 40px` against its 1664-wide world; ours is 2400 wide, so this
// is the same fraction) — an edge you can see the table end at. `RAIL` itself is
// the layout's (seat quadrants tile the cloth inside it).
const TABLE_RADIUS = 38;
const FELT_RADIUS = 18;
const WEAVE_PITCH = 7;         // spacing of the cloth's diagonal hairlines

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

// Player-counter chips (#26): the common counters get a glyph; anything else
// shows its own name. Poison is on the placard.
const COUNTER_ICON: Record<string, string> = {
  energy: '⚡ energy', experience: '✦ xp',
};
interface SeatChip { key: string; label: string }
interface PlacardChip {
  key: string;
  label: string;
  short?: string;    // the label without its name, for a crowded placard
  urgency: number;   // the lowest is dropped first
  fill: number; edge?: number; ink: number;
}
const HAND_RECENTRE_MS = 200;   // the fan slides (not snaps) when the log opens/closes
const HOVER_GRACE_MS = 140;     // let the pointer cross the gap from a card to its preview
// Wheel zoom on the raised hand card (Alt+wheel, #13). The ceiling is a hover
// *amount*, not a scale: amount 1 already grows the card 1.6× (HOVER_GROW), so the
// card ends up ~1.6× this number. 2.5 was set to sit near the preview panel's 2.2×
// cap; the two deliberately part company now (asked for 2026-07-30) because they
// are not the same thing — the panel is a fresh high-res face rendered beside the
// card, while the hand has only the card itself to grow, and reading it wants more
// travel. 4 lands a hand card at roughly the panel's on-screen size.
// The no-flicker invariant holds at any amount (see test/hover-lift.test.ts), so
// this ceiling is a taste call, not a safety one.
const HAND_ZOOM_MAX = 4;
const HAND_ZOOM_STEP = 0.2;
// Below this alpha a strip card is in the dissolve, not the reading window, and
// stops taking clicks (#8 amendment) — you cannot read what you would be picking.
const CAROUSEL_LIVE_ALPHA = 0.5;
// Most ephemeral backs one anonymous draw fires (#16). A Windfall refills four
// hands at once and every card of it is the same information — "they drew" — so
// past a few the flock only costs frames and reading time.
const HIDDEN_FLYERS_MAX = 3;
const HIDDEN_FLYER_MIN_MS = 260;
const TETHER_TARGET = 0xff5647;  // a stack item points at its target (aggressive red)
const TETHER_SOURCE = 0xbfd0ff;  // fallback source-arrow tint when identity is unknown

// Zones a newly-created actor can fly *in from* — the owner's pile/fan anchor, in
// world space. A draw comes from the library, an opponent's cast from their hand.
const ORIGIN_PILE: Record<string, PileZone> = {
  library: 'library', graveyard: 'graveyard', exile: 'exile', command: 'command',
};

// Scryfall fetch priority by zone (§9): what you're looking at closest first.
const IMG_PRIORITY: Partial<Record<Zone, 0 | 1 | 2>> = {
  hand: 0, command: 0, battlefield: 1, stack: 1,
};
function imgPriority(zone: Zone): 0 | 1 | 2 { return IMG_PRIORITY[zone] ?? 2; }

// Battlefield permanents render as the T4 landscape art box; the stack's front
// card is drawn very large so it takes full-res `detail` art (like the hover
// preview); the hand and piles stay small table-tier portraits.
function imgTier(zone: Zone): Tier {
  if (zone === 'battlefield') return 'artbox';
  if (zone === 'stack') return 'detail';
  return 'table';
}

// A furniture shape in world coords, drawn each frame as a projected quad so it
// keystones with the felt (T4): the pile footprints, nameplate plates, chip boxes.
interface FurnitureShape {
  rect: Rect;
  fill?: { color: number; alpha: number };
  stroke?: { width: number; color: number; alpha: number };
}

/** A battlefield card in hand (the 'move' drag). */
interface CardLift {
  home: Spot;          // where it lay before the drag
  grab: Point;         // from the pointer to its center, table units
  relayed: boolean;    // the other seats have seen it move
  relay: ReturnType<typeof createMoveThrottle>;
}

/** The inputs `paint` reads that are cheap to compare, as of its last run. */
interface PaintedInputs {
  preset: CameraPreset;
  presented: GameState | undefined;
  handFan: HandFan | undefined;
  carouselStrip: CarouselStrip | undefined;
  dragKey: string | undefined;
}

export class TableScene implements DirectorSink {
  private app!: Application;   // assigned only once init() resolves: Pixi cannot destroy an app before that
  private destroyed = false;
  private textures!: CardTextures;
  private director!: Director;
  private unsubResolver?: () => void;
  private readonly worldLayer = new Container();   // identity: children are placed in screen space
  private feltMesh!: PerspectiveMesh;               // the felt surface, keystoned per frame (T4)
  private feltTex?: Texture;                        // baked felt base (rail + cloth + lamp), baked once
  // Furniture keystones geometrically (§7): the footprint / nameplate / chip
  // *shapes* are drawn as projected quads into one Graphics every frame, so they
  // lean with the felt; their text labels billboard upright at the projected anchor
  // (the same pattern as a card's P/T chrome) so they stay legible. Both are
  // re-derived on a state or prompt change; the projection runs each frame.
  private readonly furnitureShapes = new Graphics();
  private readonly furnitureLabels = new FurnitureLabels();
  private shapeSpecs: FurnitureShape[] = [];
  // The placards are furniture too, but in a layer of their own above the cards:
  // a diagonal attacker stands on the table center, and no card may hide a life total.
  private readonly placardLayer = new Container();
  private readonly placardShapes = new Graphics();
  private readonly placardLabels = new FurnitureLabels();
  private placardSpecs: FurnitureShape[] = [];
  // Who each seat's commander is, accumulated over the game (§7.2 ".cm"). The
  // wire shows a commander in the command zone or flagged on the battlefield
  // (§6 `commander`) but nowhere else, so a memo is what carries the plate's
  // identity line through the turns the commander spends in a graveyard. Keyed
  // by game so a rematch does not inherit the last one's seats.
  private readonly commanderMemo = new Map<Id, string[]>();
  private commanderMemoGame?: Id;
  // Whose commander each card is, from the command zones seen this game, and how
  // many each player has: what colors and names the commander-damage chips.
  private readonly commanderOwners = new Map<Id, Id>();
  private readonly commanderCounts = new Map<Id, number>();
  /** What each placard shows, as of the last furniture refresh. */
  private placards: NightScene['placards'] = [];
  private readonly worldActors = new Container();
  private readonly screenActors = new Container();  // fixed (the hand + the stack pile)
  private readonly actors = new Map<string, CardActor>();
  // The carousel browser (prompts-on-the-table §4.4): a screen-space fan above
  // the hand, its own actor map — its cards are not part of the keyframe layout
  // (a library look's cards exist nowhere else), so the director's diff never
  // touches them. Synced from prompt/state/store changes by syncCarousel.
  private readonly carouselLayer = new Container();
  // …clipped to the run the strip actually owns (#8). A scrolling strip keeps
  // actors just past both ends so they slide in and out instead of popping, and
  // without a mask that slack drew *into the log gutter*, under the panel. The
  // mask is the strip's viewport; the slack lives outside it.
  private readonly carouselMask = new Graphics();
  // The newest authoritative state, ahead of the director's presented one. The
  // carousel is a prompt surface, and prompt surfaces render against
  // authoritative state (design §6.4) — deriving from `presented` opened a
  // phantom placeholder fan whenever an ask's candidates were still animating
  // in (Windfall: draw seven, "select a card to discard" beats the draws;
  // live-caught at the 2026-07-26 night, Issues.txt #1). The DOM bar and the
  // shortcuts already read the store's state; this keeps the scene agreeing.
  private latestState: GameState | undefined;
  // The state the last transition laid the table out for: the one the actors rest
  // at, or are still easing into. The director's `presented` trails it until the
  // ease settles, and settling re-lays nothing, so anything redrawn mid-ease from
  // `presented` would stay one state behind (an attack's incoming-damage chip did).
  private shownState: GameState | undefined;
  private readonly carouselActors = new Map<string, CardActor>();
  private carouselKey: string | undefined;          // last content identity, for open/turn juice
  /** The last laid-out strip, kept so `paint` can dissolve each card against the
   *  reading window from its *live* x every frame (#8 amendment). */
  private carouselStrip: CarouselStrip | undefined;
  /** The last laid-out hand fan, kept so `paint` can dissolve each hand card
   *  against the run's ends from its *live* x every frame (Issues.txt #8). */
  private handFan: HandFan | undefined;
  private unsubCarousel?: () => void;
  private lastHandOffset = -1;
  // Stack tethers (T4 §9): the source + target arrows of the top-of-stack item.
  // A screen-space overlay under the cards, redrawn every frame so the arrows
  // track the camera as their felt endpoints keystone across the seam. The links
  // (ephemeral stackId → source objectId) and the top item's actor key are cached
  // from the last transition so the per-frame redraw stays cheap.
  private readonly stackTethers = new Graphics();
  private stackLinks: StackLinks = new Map();
  private topStackKey: string | undefined;
  // The live pointer-to-target chalk line (prompts-on-the-table §4.2): redrawn
  // every frame while a point-mode drag is moved, from the subject's projected
  // centre to the pointer. Same screen-space overlay slot as the stack tethers.
  private readonly dragLine = new Graphics();
  // §9 transient effects (dust, damage, arrows, ribbons, ghosts, vignette, shake).
  private readonly effects = new Effects();
  // Delayed one-shots (landing squash/dust fire on arrival, not takeoff): advanced
  // in the frame loop, re-resolving actors by id so a replaced actor is a no-op.
  private timers: { left: number; fn: () => void }[] = [];
  private reducedMotion = false;
  /** What the last `paint` drew from, so `frame` can skip a still table. */
  private painted: PaintedInputs | undefined;
  /** Raised by a change `needsPaint` can't see by comparing (furniture, dimming). */
  private repaint = true;

  // ── interaction (T3) ─────────────────────────────────────────────────────────
  /** The pending prompt + selection scratch, so the scene can derive board
   *  affordances (§7) exactly as the DOM CardView does. */
  private currentPrompt: PromptStoreState | undefined;
  private lastPromptId: number | undefined;
  private lastViewKey = '';
  /** Hover is two independent lifecycles, both driven by the live pointer so the
   *  scene — not Pixi's movement-only pointerout, and not a DOM timer — is the sole
   *  authority (that split is what let the preview get stuck):
   *   • `hoveredKey`: the HAND card currently raised in place to read it (no panel).
   *   • `previewActorKey` + `previewGrace`: the corner preview shown for any OTHER
   *     face-up card. It persists only while the pointer is over that card or over
   *     the preview panel's own rect (`getPreviewRect`), with a short grace to cross
   *     the gap between them; otherwise the grace runs out and it hides. */
  private hoveredKey: string | undefined;
  /** Wheel zoom on the raised hand card (#13), 1 = the natural §9 lift. */
  private handZoom = 1;
  private previewActorKey: string | undefined;
  private previewGrace = 0;
  /** The non-hand card the pointer is over, whether or not the preview is up: the
   *  one a rest of HOVER_DWELL_MS opens, or Alt at once. */
  private pointerOverKey: string | undefined;
  /** How long the pointer has rested on `pointerOverKey`. -Infinity once that rest is
   *  spent: it opens nothing until the pointer is on another card, or back on this one. */
  private dwellMs = 0;
  /** The open preview has been rested for, so it needs no Alt to stay. */
  private previewEarned = false;
  /** Where the pointer was when its card slid away from under it. Pixi reports
   *  nothing until the pointer moves, so till then the scene looks for the next. */
  private lostCardAt: Point | undefined;
  private altHeld = false;
  /** Any mouse button is down, or a finger. */
  private buttonHeld = false;
  private pointer: Point | undefined;
  private detachPointer?: () => void;
  /** The armed drag, four modes (prompts-on-the-table §9 / §4.2, protocol §10.2):
   *   • 'cast' — a press on a castable hand card; past DRAG_SLOP_PX the card
   *     lifts and follows the pointer, and the release side of CAST_THRESHOLD
   *     decides cast vs back to the hand.
   *   • 'sort' — any other hand card, lifted the same way but never cast.
   *   • 'point' — pointer-to-target: the subject stays put, a chalk line (in
   *     `color`) follows the pointer, and the release resolves a drop target
   *     for pointTarget / the §4.3 intent buffer.
   *   • 'move' — one of my battlefield cards goes to a new spot, relayed as it
   *     goes. `lift` is set once it moves.
   *  A hand card held over another slot of the hand ('cast' or 'sort') has the
   *  order it would make in `handOrder`, and the hand shows it. `fanOffset` is how
   *  far the hand was scrolled at the press. */
  private drag?: {
    mode: 'cast' | 'point' | 'move' | 'sort'; color: number;
    key: string; objectId: Id; startX: number; startY: number; moved: boolean; fanOffset: number;
    lift?: CardLift;
    handOrder?: Id[];
    attacking?: boolean;   // a 'point' drag from a creature I am declaring as an attacker
  };
  /** Pixi still fires `pointertap` after a moved drag (the card follows the
   *  pointer, so down and up land on the same object) — the release handler
   *  raises this so handleActorTap ignores exactly that one tap. */
  private dragSwallowsTap = false;
  /** Quick Tap selection (Q held): the ids picked so far. While it is set, the
   *  canvas only collects; no press acts on a prompt, a drag or the camera. */
  private quickTapPicked: Set<Id> | undefined;
  /** Queued mana taps, shown as tapped before the state confirms them. */
  private pendingTaps: ReadonlySet<Id> = new Set();
  /** The live press on a card, for the touch gestures (gesture.ts): long-press
   *  to inspect, a sideways swipe to push the hand fan / carousel strip. Tracked
   *  for every press; only a touch press ever leaves `pending` without dragging. */
  private press?: {
    key: string; objectId: Id; carousel: boolean; touch: boolean; scrollable: boolean;
    startX: number; startY: number; t0: number; lastX: number; rowStart: number;
    verdict: PressVerdict;
  };
  /** True while the pending prompt targets a stack item (counter/copy/redirect):
   *  the pile un-fans into a clickable row so buried candidates are reachable (§7 T4). */
  private spreadStack = false;
  /** The player tucked the pile away (settings.stackHidden). */
  private stackHidden = false;
  /** Whether the pile is on screen: not hidden, or a prompt asks for a choice on
   *  it. Hidden, its cards still exist, laid out past the right edge. */
  private stackShown = true;
  /** Where the battlefield cards lie (protocol §10.2); every layout reads it. */
  private spots: Readonly<Record<Id, Spot>> = {};
  /** Where cards I moved lie, ahead of `spots`: the one being dragged, and any
   *  dropped one until the bridge confirms it. */
  private readonly held = new Map<Id, Spot>();
  /** The order I keep my hand in, by id (core state/hand-order.ts). */
  private handOrder: readonly Id[] = [];
  /** px the open log sidebar steals from the right (§8): the world is framed clear
   *  of it by the camera's own inset, and the hand fan re-centres in the felt that
   *  is left. Kept here so every layout (transition + recentre) uses one value. */
  private rightInset = 0;
  /** Raised on a semantic click / hover; the chrome (TableCanvas) wires these to
   *  the shared @night/core click router and the hover store, so the scene stays
   *  free of any React-chrome import. */
  onObjectClick?: (objectId: Id) => void;
  /** A point-mode drag released on `objectId` (§4.2/§4.3) — the chrome wires
   *  this to actions.pointTarget: an immediate target click when the matching
   *  chooseTargets is already pending, else the buffered intent. */
  onPointTarget?: (objectId: Id) => void;
  /** Relay where I moved a card (protocol §10.2); `final` is the drop. Undefined
   *  when it could not be sent, and rejects when the bridge refuses it. */
  onMoveCard?: (objectId: Id, u: number, v: number, final: boolean) => Promise<void> | undefined;
  /** I dragged a hand card to another slot; `order` is the whole hand as it now lies. */
  onReorderHand?: (order: Id[]) => void;
  onObjectHover?: (objectId: Id | undefined, anchor?: ScreenAnchor) => void;
  /** Open the inspect sheet on a card (mobile plan §3): a touch tap on a card
   *  whose tap would otherwise do nothing (or deliberately does nothing — a
   *  playable hand card), a long-press on any card, or a desktop right-click. */
  onInspect?: (objectId: Id, card?: Card) => void;
  /** A click on a graveyard/exile pile (its top card or its footprint) that no
   *  prompt affordance consumed — the chrome wires this to the §4.4 browse fan. */
  onPileOpen?: (playerId: Id, zone: BrowseZone) => void;
  /** Reads the hover preview panel's current on-screen rect (chrome-owned), so the
   *  scene can hold the preview open while the pointer is over the panel itself. */
  getPreviewRect?: () => ScreenAnchor | undefined;
  /** Wheel-zoom the open hover preview (#13); returns whether it consumed the
   *  gesture (false = no preview open, so the wheel falls through to the carousel
   *  pager). Chrome-owned like the rest of the preview. */
  onZoomPreview?: (delta: number) => boolean;
  /** Raised when the felt (an empty quadrant / a nameplate) is clicked — a manual
   *  camera focus (§7.3). */
  onFocusSeat?: (display: number) => void;
  /** Raised when the camera view or its follow-state changes, so the chrome's
   *  compass minimap + override badge (camera-store) can mirror where the lens
   *  points (§7.3). Fired from the frame loop, deduped on an actual change. */
  onCameraView?: (view: CameraView, following: boolean) => void;
  private lastCamSig = '';

  async mount(parent: HTMLElement, resolver: ScryfallResolver): Promise<void> {
    const app = new Application();
    await app.init({
      background: ROOM, antialias: true, resizeTo: parent,
      // Capped at 2×: phones report 3×, which nearly doubles the fill cost of an
      // already-heavy perspective scene for a difference no one sees at arm's length.
      resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: true,
    });
    // Closed while the renderer was starting: destroy() had no app to release yet.
    if (this.destroyed) { app.destroy(true, { children: true }); return; }
    this.app = app;
    parent.appendChild(this.app.canvas);
    this.textures = new CardTextures(this.app.renderer, resolver);
    // A card's art resolves (store) then decodes (onArtReady), both after first
    // paint — swap it onto the live actors when either fires (§10 image fallback).
    this.textures.onArtReady = () => this.refreshAllTextures();
    this.textures.inUse = () => this.texturesInUse();
    this.unsubResolver = resolver.store.subscribe(() => this.refreshAllTextures());
    // Face-down cards (the library stack, opponents' hand fans, morphs) show the
    // real card back (§7.2): preload it so `faceDown()` returns the art from first
    // paint rather than the procedural back that would pop a frame later.
    await this.textures.loadCardBack();
    if (this.destroyed) return;   // destroy() already released everything above
    // Mana pips on the felt (stack/ability panels, card faces) draw from the same
    // bundled SVGs as the DOM chrome — rasterize them once before first paint so
    // "{G}"/"{W/U}"/"{T}" read as real symbols, not the procedural fallback discs.
    await loadManaPips();
    if (this.destroyed) return;

    // The felt is a PerspectiveMesh: a baked felt texture mapped onto the four
    // projected world corners each frame, so the whole surface keystones (T4). A
    // fine vertex grid keeps the felt's gradients smooth under the projection.
    this.feltMesh = new PerspectiveMesh({ texture: Texture.WHITE, verticesX: 20, verticesY: 20 });
    this.stackTethers.eventMode = 'none';   // arrows never eat a click
    this.dragLine.eventMode = 'none';
    this.stackWorldLayer();
    // Tethers sit above the felt/world actors (so an arrowhead lands visibly on a
    // target permanent) but below the screen cards (so the pile stays readable and
    // the arrow reads as emerging from beneath the top card).
    // The carousel fan reads above the hand/stack (it is the active surface when
    // open) but below the fixed screen effects (vignette, ribbon).
    this.app.stage.addChild(this.worldLayer, this.stackTethers, this.dragLine, this.screenActors,
      this.carouselLayer, this.carouselMask, this.effects.screenFx);
    this.carouselMask.eventMode = 'none';
    this.carouselLayer.mask = this.carouselMask;
    this.updateCarouselMask();

    // Empty felt is clickable → manual camera focus on that quadrant (§7.3). The
    // felt sits under the actors in z-order, so a card tap is picked first; only a
    // tap on bare cloth (or a nameplate, which falls through) reaches here.
    this.feltMesh.eventMode = 'static';
    this.feltMesh.on('pointerdown', () => { this.dragSwallowsTap = this.quickTapPicked !== undefined; });
    this.feltMesh.on('pointertap', (e: FederatedPointerEvent) => this.handleFeltTap(e));

    const reducedMotion = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    this.reducedMotion = reducedMotion;
    this.director = new Director(this, { viewport: this.size, reducedMotion });
    this.app.ticker.add(t => this.director.tick(t.deltaMS));

    // Track the pointer in the renderer's own (screen) coords — the space actor
    // bounds() report in — so the per-frame hover backstop can hit-test against it.
    // Leaving the canvas dismisses any hover; the DOM preview holds itself open if
    // the pointer crossed onto it (hover.ts grace).
    const canvas = this.app.canvas;
    const onMove = (e: PointerEvent): void => {
      const r = canvas.getBoundingClientRect();
      this.pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
      this.buttonHeld = e.buttons !== 0;   // also catches a release that got lost
    };
    const onDown = (): void => this.handlePointerDown();
    // Pointer left the canvas entirely (to the log panel, off-window). Clearing the
    // tracked position makes the next verifyHover drop both the lift and the preview.
    const onLeave = (): void => { this.pointer = undefined; };
    // The drag release listens on window, not the canvas — a card dragged past
    // the viewport edge must still cast or come home, never strand mid-air.
    // A lifted finger has no position: forget it, so the per-frame hover authority
    // can never hold a lift or preview over the spot it left.
    const onUp = (e: PointerEvent): void => {
      this.buttonHeld = false;
      this.endDrag(e);
      this.press = undefined;
      if (isTouchPointer(e.pointerType)) this.pointer = undefined;
    };
    const onCancel = (): void => { this.buttonHeld = false; this.interrupt(); };
    // The canvas never shows the browser's context menu: right-click inspects a
    // card (rightclick on the actor), and a touch long-press is ours too.
    const onContextMenu = (e: Event): void => e.preventDefault();
    // Wheel scrolls the open carousel, else the hand fan (§4.4, #8); Alt+wheel
    // zooms. Carousel closed and a hand that fits ⇒ the wheel does nothing.
    const onWheel = (e: WheelEvent): void => this.handleWheel(e);
    // Alt is the magnifier (#13, amended): it opens the preview panel without the
    // HOVER_DWELL_MS wait and owns the zoom wheel. Tracked on window rather than read
    // off each event, because pressing or releasing Alt must open/close the preview for
    // the card already under the pointer — no mouse movement required. `blur` matters:
    // alt-tabbing away never delivers the keyup, which would otherwise leave the scene
    // believing Alt is still down for as long as the tab stays open. A pointerup can go
    // missing the same way, so blur ends the drag too.
    const onKeyDown = (e: KeyboardEvent): void => { if (e.altKey) this.setAltHeld(true); };
    const onKeyUp = (e: KeyboardEvent): void => { if (!e.altKey) this.setAltHeld(false); };
    const onBlur = (): void => { this.buttonHeld = false; this.setAltHeld(false); this.interrupt(); };
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    this.detachPointer = () => {
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };

    // The fan re-syncs on any UI-store change (browse open/close, filter, scroll);
    // a hand-scroll re-lays the screen layer like a log-inset move (§4.4), easing
    // the fan to the new offset (#8 — the hand scrolls, it no longer pages).
    this.unsubCarousel = carouselStore.subscribe(s => {
      if (s.handOffset !== this.lastHandOffset) {
        this.lastHandOffset = s.handOffset;
        this.relayScreen(PAGE_TURN_MS);
      }
      this.syncCarousel();
    });

    setActiveScene(this);
  }

  private get size(): Size {
    return { w: this.app.screen.width, h: this.app.screen.height };
  }

  /** Feed a fresh authoritative state + its advisory events to the director; it
   *  decides animate-vs-snap and drives the transition on the ticker (§6.3). */
  present(state: GameState, events: readonly GameEvent[] = []): void {
    this.latestState = state;
    this.director.present(state, events);
  }

  /** Where the battlefield cards lie now. Each card this gives a new resting place
   *  goes there over `durationMs` (0 = at once), redirected if it was in flight;
   *  every other card is left alone, and so is one I am dragging. `own` marks a move
   *  of mine coming back. Only the drop I am waiting on settles a dropped card, not a
   *  live move or an earlier drop; anyone else's word on it does. */
  setSpots(spots: Readonly<Record<Id, Spot>>, durationMs: number, own?: 'live' | 'final'): void {
    const dragged = this.drag?.lift !== undefined ? this.drag.objectId : undefined;
    for (const [id, { u, v }] of this.held) {
      const now = spots[id];
      if (id === dragged || own === 'live' || now === this.spots[id]) continue;
      if (own === 'final' && (now?.u !== u || now.v !== v)) continue;
      this.held.delete(id);
    }
    this.spots = spots;
    this.relayBoard(durationMs);
  }

  /** The spots to lay the table out by. */
  private tableSpots(): Readonly<Record<Id, Spot>> {
    return this.held.size === 0 ? this.spots : { ...this.spots, ...Object.fromEntries(this.held) };
  }

  private relayBoard(durationMs: number): void {
    if (this.shownState === undefined) return;
    for (const { key, placement: p } of layoutWorld(this.shownState, this.tableSpots())) {
      const actor = this.actors.get(key);
      if (actor === undefined || p.zone !== 'battlefield') continue;
      if (actor.placement.x === p.x && actor.placement.y === p.y) continue;
      actor.animateTo(p, this.reducedMotion ? 0 : durationMs);
    }
  }

  // ── DirectorSink: one timed transition into `to` (§6.3) ──────────────────────

  applyTransition(
    to: GameState,
    _from: GameState | undefined,
    events: readonly GameEvent[],
    duration: number,
    links: StackLinks,
  ): void {
    this.shownState = to;
    this.updateStackPile();   // before the layout and the camera preset, which read it
    const size = this.size;
    this.handFan = layoutHandFan(to.me.hand.length, this.handOffsetNow(), size, this.rightInset);
    const placed = layoutKeyed(to, this.tableSpots(), size, links, this.rightInset, this.spreadStack,
      this.handFan.offset, this.shownHandOrder(), this.stackShown);
    const preset = this.director.cameraPreset();          // §6.2: camera at start
    const moveByObj = new Map<Id, Extract<GameEvent, { k: 'move' }>>();
    for (const e of events) if (e.k === 'move') moveByObj.set(e.objectId, e);
    // An opponent's draw is hidden information: no object id exists on our side, so
    // it rides the count-only §7.1 `hidden` event and the only thing that changes in
    // the layout is one more anonymous back in their fan. Index the events by the
    // arriving player + zone so a freshly-created back can take its origin (their
    // deck) and its verb from them, exactly as an identified card takes them from a
    // `move` (Issues.txt #16 — an enemy draw used to pop into the fan with no
    // motion at all, which is why nobody at the table could see who had drawn).
    const hiddenIn = new Map<string, Extract<GameEvent, { k: 'hidden' }>>();
    for (const e of events) if (e.k === 'hidden') hiddenIn.set(`${e.playerId}:${e.to}`, e);
    const flewIn = new Set<string>();   // hidden arrivals that DID create an actor

    // Cache what the per-frame tether redraw needs: the stackLink bindings and the
    // actor key of the top-of-stack item (matched by its card view id, which is the
    // one field adoption leaves untouched on the placed stack actor).
    this.stackLinks = links;
    this.topStackKey = undefined;
    const topItem = to.stack[to.stack.length - 1];
    if (topItem !== undefined) {
      for (const [key, pp] of placed) {
        if (pp.placement.zone === 'stack' && pp.objectId === topItem.card?.id) { this.topStackKey = key; break; }
      }
    }

    const focusedId = this.focusedPlayerId(to);
    const live = new Set<string>();
    const shownTaps = new Set<Id>();   // confirmed here, but already drawn as tapped

    for (const [key, p] of placed) {
      live.add(key);
      const mv = p.objectId !== undefined ? moveByObj.get(p.objectId) : undefined;
      let entry: { from: Zone; to: Zone; verb: Verb } | undefined =
        mv !== undefined ? { from: mv.from, to: mv.to, verb: mv.verb } : undefined;
      let actor = this.actors.get(key);
      if (actor === undefined) {
        // A new actor with no move of its own is an anonymous arrival — the one
        // that exists is an opponent's hand back, whose motion the `hidden` event
        // describes (#16). Only *new* actors read it: the rest of the fan is
        // re-laying, not arriving, and must not all arc off the deck.
        const anonKey = `${p.placement.ownerId ?? ''}:${p.placement.zone}`;
        const hid = entry === undefined ? hiddenIn.get(anonKey) : undefined;
        if (hid !== undefined) {
          entry = { from: hid.from, to: hid.to, verb: hid.verb };
          flewIn.add(anonKey);
        }
        actor = this.createActor(key, p);
        this.actors.set(key, actor);
        this.layerFor(p.space).addChild(actor.view);
        actor.space = p.space;
        // Fly in from the zone the move names, else appear at the target.
        const origin = duration > 0 ? this.entryOrigin(p, entry?.from, to, preset) : undefined;
        actor.seedCurrent(origin ?? this.transformOf(p));
      } else {
        this.refreshTexture(actor, p);
        if (actor.space !== p.space) {
          if (duration > 0) this.reproject(actor, p.space, preset);   // keep it glued across the seam
          this.layerFor(p.space).addChild(actor.view);
          actor.space = p.space;
        } else {
          this.layerFor(p.space).addChild(actor.view);   // re-append keeps z in layout order
        }
      }
      if (p.placement.tapped === true && actor.confirmPendingTap() && p.objectId !== undefined) {
        shownTaps.add(p.objectId);
      }
      if (duration > 0) {
        actor.animateTo(p.placement, duration, arcForMove(entry?.verb, p.space, entry?.to));
      } else {
        actor.snapTo(p.placement);
      }
      actor.view.alpha = this.dimAlpha(p.space, p.placement, focusedId);
    }

    for (const [key, actor] of this.actors) {
      if (!live.has(key)) { actor.destroy(); this.actors.delete(key); }
    }

    // Keep a hovered hand card raised to the front through the transition — the
    // placement loop just re-appended every actor in natural fan order.
    if (this.hoveredKey !== undefined) {
      const hv = this.actors.get(this.hoveredKey);
      if (hv !== undefined && hv.space === 'screen') this.screenActors.addChild(hv.view);
    }
    if (this.drag?.lift !== undefined) this.raiseOnFelt(this.drag.key);   // likewise the card being moved
    const heldCard = this.drag?.moved === true ? this.actors.get(this.drag.key) : undefined;
    if (heldCard !== undefined && isHandCard(heldCard)) this.screenActors.addChild(heldCard.view);

    this.rebuildFelt();
    this.drawFurniture(to);
    this.syncPendingTaps();
    this.refreshAffordances();   // newly-created actors need their §7 highlights
    this.syncCarousel();         // browse contents live-update; prompt fans re-lay
    this.syncCameraFocus(to);    // §14: widen for a cross-board stack target, no prompt needed
    this.announcePhase(events);  // outside the juice gate on purpose — see below
    if (duration > 0 && !this.reducedMotion) {
      this.playHiddenArrivals(hiddenIn, flewIn, to, duration);
      this.playJuice(to, events.filter(e => e.k !== 'tap' || !shownTaps.has(e.objectId)), duration, preset);
    }
    this.paint(preset);          // project felt + furniture + actors now, so nothing flashes unplaced
  }

  frame(dtMs: number, preset: CameraPreset): void {
    for (const a of this.actors.values()) a.update(dtMs);
    for (const a of this.carouselActors.values()) a.update(dtMs);
    this.updatePress();  // touch long-press / swipe verdicts, before the drag pin can claim the move
    this.updateDrag();   // the drag pin wins over any tween this frame (§9 drag-to-cast)
    this.advanceTimers(dtMs);
    this.effects.update(dtMs);
    const shake = this.effects.shakeOffset();
    this.app.stage.position.set(shake.x, shake.y);
    if (this.needsPaint(preset)) this.paint(preset);
    this.verifyHover(dtMs);   // the scene's hover authority — never let a preview stick (§10)
    // Re-dim only when the focused seat actually changed (a manual camera move
    // has no state transition to re-apply §7.3 dimming, so do it here).
    const key = this.cameraViewKey();
    if (key !== this.lastViewKey) { this.lastViewKey = key; this.redim(); }
    this.emitCameraView(key);
  }

  /** Whether `paint` would draw anything different from last time. Clearing and
   *  re-filling a Graphics makes Pixi rebuild its draw list even when the shapes
   *  come out identical, so a still table must not reach `paint` at all. Anything
   *  new that `paint` reads has to be accounted for here. */
  private needsPaint(preset: CameraPreset): boolean {
    const last = this.painted;
    if (this.repaint || last === undefined || !samePreset(last.preset, preset)) return true;
    if (last.presented !== this.director.presented) return true;          // the stack tethers
    if (last.handFan !== this.handFan || last.carouselStrip !== this.carouselStrip) return true;
    if (last.dragKey !== this.drag?.key || this.drag?.moved === true) return true;
    if (this.effects.active) return true;
    for (const a of this.actors.values()) if (a.needsRender) return true;
    for (const a of this.carouselActors.values()) if (a.needsRender) return true;
    return false;
  }

  /** Project everything to the screen for `preset` (T4): the felt mesh, the
   *  furniture (shapes as projected quads + text billboards), and every actor. The
   *  world has no container transform now — the perspective warp lives in the
   *  projection, so each object is re-placed here (worldLayer stays identity). */
  private paint(preset: CameraPreset): void {
    this.repaint = false;
    this.painted = {
      preset, presented: this.director.presented, handFan: this.handFan,
      carouselStrip: this.carouselStrip, dragKey: this.drag?.key,
    };
    const world: Projector = {
      toScreen: p => worldToScreen(preset, p),
      scaleAt: p => preset.scale * depthScaleAt(preset, p),
    };
    const screen: Projector = { toScreen: p => p, scaleAt: () => 1 };
    this.updateFeltMesh(preset);
    this.projectFurniture(preset);
    for (const a of this.actors.values()) a.render(a.space === 'screen' ? screen : world);
    this.paintHandFade();
    this.paintCarousel(screen);
    this.drawStackTethers(preset);   // arrows read the actors' fresh projected bounds
    this.drawDragLine();             // the §4.2 chalk line tracks the same fresh bounds
    this.effects.render(world);   // effects live in world space (they self-project)
  }

  /** Dissolve the hand fan's ends (#8), the same treatment the carousel strip's
   *  ends get. The alpha comes from each card's *live* x, not its placement, so a
   *  card scrolling in from beyond the run fades up as it travels rather than
   *  arriving already lit. A card faded past legibility also stops taking clicks and
   *  drags — it is outside the reading window. The card being dragged is exempt: it
   *  is pinned under the pointer, wherever that is, and must stay solid. */
  private paintHandFade(): void {
    const fan = this.handFan;
    if (fan === undefined) return;
    const dragKey = this.drag?.key;
    for (const a of this.actors.values()) {
      if (a.space !== 'screen' || a.placement.zone !== 'hand') continue;
      if (a.key === dragKey) { a.view.alpha = 1; a.view.eventMode = 'static'; continue; }
      const alpha = handFanAlphaAt(fan, a.pos.x);
      a.view.alpha = alpha;
      const mode = alpha > CAROUSEL_LIVE_ALPHA ? 'static' : 'none';
      if (a.view.eventMode !== mode) a.view.eventMode = mode;
    }
  }

  /** Paint the strip and dissolve its ends (#8 amendment). The alpha comes from
   *  each card's *live* x, not its placement, so a card sliding in from beyond the
   *  window fades up as it travels rather than arriving already lit. A card faded
   *  past legibility also stops taking clicks — it is outside the reading window,
   *  and a ghost that answers a prompt is worse than one you can't see. */
  private paintCarousel(screen: Projector): void {
    const strip = this.carouselStrip;
    for (const a of this.carouselActors.values()) {
      a.render(screen);
      if (strip === undefined) continue;
      const alpha = stripAlphaAt(strip, a.pos.x);
      a.view.alpha = alpha;
      const mode = alpha > CAROUSEL_LIVE_ALPHA ? 'static' : 'none';
      if (a.view.eventMode !== mode) a.view.eventMode = mode;
    }
  }

  /** Everything on the felt, bottom to top. */
  private stackWorldLayer(): void {
    // No furniture eats pointer events: a tap on it still reaches the felt mesh, or
    // the card a placard lies over.
    this.furnitureShapes.eventMode = 'none';
    this.furnitureLabels.view.eventMode = 'none';
    this.placardLayer.eventMode = 'none';
    this.placardLayer.addChild(this.placardShapes, this.placardLabels.view);
    // Effects: worldFx keystones above the actors (it self-projects) and above the
    // placards, which pips and arrows end on; screenFx is a fixed overlay on top of
    // everything (vignette, phase ribbon).
    this.worldLayer.addChild(this.feltMesh, this.furnitureShapes, this.furnitureLabels.view,
      this.worldActors, this.placardLayer, this.effects.worldFx);
  }

  /** Map the felt texture onto the four projected world corners — the trapezoid
   *  that makes the table read as leaning back (T4). */
  private updateFeltMesh(preset: CameraPreset): void {
    const tl = worldToScreen(preset, { x: 0, y: 0 });
    const tr = worldToScreen(preset, { x: WORLD.w, y: 0 });
    const br = worldToScreen(preset, { x: WORLD.w, y: WORLD.h });
    const bl = worldToScreen(preset, { x: 0, y: WORLD.h });
    this.feltMesh.setCorners(tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y);
  }

  /** Redraw every furniture shape as a projected quad (so it keystones with the
   *  felt) and billboard each text label upright at its projected anchor, depth-
   *  scaled so far seats read smaller. Runs on every paint. */
  private projectFurniture(preset: CameraPreset): void {
    projectShapes(this.furnitureShapes, this.shapeSpecs, preset);
    projectShapes(this.placardShapes, this.placardSpecs, preset);
    this.furnitureLabels.project(preset);
    this.placardLabels.project(preset);
  }

  private cameraViewKey(): string {
    const v = this.director.cameraView();
    return v.kind === 'table' ? 'table' : `seat:${v.seat}`;
  }

  /** Push the live camera view + follow-state to the chrome when either changes
   *  (deduped on a combined signature — the frame loop runs every tick). */
  private emitCameraView(viewKey: string): void {
    const following = this.director.isFollowing();
    const sig = `${viewKey}|${following}`;
    if (sig === this.lastCamSig) return;
    this.lastCamSig = sig;
    this.onCameraView?.(this.director.cameraView(), following);
  }

  // ── §9 animation catalogue: events → juice ───────────────────────────────────

  /** Raise the phase ribbon for this transition (design §9 `step`).
   *
   *  Deliberately *not* part of `playJuice`: juice only plays for an animated step,
   *  but the director snaps at duration 0 whenever it catches up on a backlog
   *  (§6.3) or flushes for a fresh prompt (§6.4) — and getting priority in your
   *  precombat main is exactly a flush, so that banner was the one most reliably
   *  swallowed. The ribbon is an announcement, not motion, so it survives the cut.
   *  Effects coalesces, so a burst of phases in one tick shows only the newest. */
  private announcePhase(events: readonly GameEvent[]): void {
    if (this.reducedMotion) return;
    for (const e of events) {
      if (e.k === 'step' && e.phase !== undefined) {
        this.effects.phaseRibbon(phaseLabel(e.phase, e.step), this.size, this.rightInset);
      }
    }
  }

  /** The other half of #16: an opponent's fan is capped at ten backs (#11), and a
   *  player holding ten or more gains no new actor when they draw — the one thing
   *  that changes is a number. Their draws are the ones that matter most, so fly an
   *  ephemeral back from their deck to the fan and let it dissolve into it. Only for
   *  arrivals no real actor covered (`flewIn`), so a draw never animates twice, and
   *  only into `hand`: it is the one anonymous destination the table draws as a
   *  place a card can land. */
  private playHiddenArrivals(
    hidden: Map<string, Extract<GameEvent, { k: 'hidden' }>>,
    flewIn: ReadonlySet<string>, to: GameState, duration: number,
  ): void {
    for (const [key, e] of hidden) {
      if (e.to !== 'hand' || flewIn.has(key)) continue;
      const seat = seatLayouts(to).find(s => s.player.id === e.playerId);
      const from = this.zoneAnchorWorld(e.from, e.playerId, to);
      if (seat === undefined || from === undefined) continue;
      // Floored, unlike the actor tween it stands in for: a burst-compressed step
      // (§6.3) can be a few dozen ms, and this is the *only* thing that says the
      // draw happened — an ephemeral nobody sees is the bug being fixed.
      const flight = Math.max(HIDDEN_FLYER_MIN_MS, duration);
      for (let i = 0; i < Math.min(e.count, HIDDEN_FLYERS_MAX); i++) {
        this.after(i * 90, () =>
          this.effects.flyIn(this.textures.faceDown(), from, seat.handFan, OPP_HAND_SCALE, flight));
      }
    }
  }

  /** Turn the advisory §7.1 events for this transition into motion + particles
   *  (design §9). Only called for an animated step (duration > 0, motion enabled) —
   *  a snap/first-paint/reduced-motion cut plays no juice, matching the director's
   *  "dropping animation is always legal". Card-attached juice (glow/flash/tip)
   *  rides the actor so it follows the card mid-flight; landing effects are delayed
   *  to arrival; particles are spawned into the effects layer at world anchors. */
  private playJuice(to: GameState, events: readonly GameEvent[], duration: number, preset: CameraPreset): void {
    const me = to.me?.playerId;
    // The stack now lives at the right edge in screen space; unproject its anchor so
    // a world-space trigger ghost/ribbon still flies to where the pile actually is.
    const stack = screenToWorld(preset, stackAnchor(this.size, this.rightInset, this.stackShown));
    let untapIdx = 0;
    for (const e of events) {
      switch (e.k) {
        case 'move': this.moveJuice(e, duration, preset); break;
        case 'tap': {
          const actor = this.actorByObject(e.objectId);
          actor?.overshoot(0.14);
          if (e.forMana === true) {
            const from = this.worldPointOf(e.objectId);
            const pool = this.seatPoint(actor?.placement.ownerId, to);
            if (from !== undefined && pool !== undefined) {
              this.effects.manaPip(from, pool, actor?.card !== undefined ? identityColor(actor.card) : 0xffe6ad);
            }
          }
          break;
        }
        case 'untap': {
          const id = e.objectId;
          this.after(untapIdx++ * 45, () => this.actorByObject(id)?.overshoot(-0.14));   // ripple (§9)
          break;
        }
        case 'attack': {
          const target = this.seatPoint(e.defenderId, to) ?? this.worldPointOf(e.defenderId);
          for (const aid of e.attackerIds) {
            const from = this.worldPointOf(aid);
            if (from !== undefined && target !== undefined) this.effects.attackArrow(from, target);
          }
          break;
        }
        case 'block': {
          // The pair rims to a common colour (§9) while the layout slides the
          // blocker out to interpose and nudges the attacker back.
          this.actorByObject(e.attackerId, 'battlefield')?.sparkGlow(HL_COMBAT, duration + 300);
          for (const bid of e.blockerIds) {
            this.actorByObject(bid, 'battlefield')?.sparkGlow(HL_COMBAT, duration + 300);
          }
          break;
        }
        case 'damage': {
          const p = this.worldPointOf(e.targetId) ?? this.seatPoint(e.targetId, to);
          // Combat damage is delivered by a lunge (§9): whoever is punching the
          // target strikes there-and-back, and the flash/number/shake land at the
          // moment of the hit, not at takeoff. 0 ⇒ nobody lunged, fire at once.
          const hitDelay = e.combat ? this.lungeAt(e.targetId, to) : 0;
          this.after(hitDelay, () => {
            if (p !== undefined) {
              this.effects.damageNumber(p, e.amount, e.combat);
              this.effects.impactFlash(p);
            }
            this.actorByObject(e.targetId)?.sparkFlash();
            if (e.combat) this.effects.addShake(Math.min(18, 3 + e.amount * 1.4));
          });
          break;
        }
        case 'life': {
          const p = this.seatPoint(e.playerId, to);
          const delta = e.to - e.from;
          if (p !== undefined && delta !== 0) {
            this.effects.pip(p, `${delta > 0 ? '+' : ''}${delta}`, delta >= 0 ? 0x7bd88f : 0xff8a6a);
          }
          if (e.playerId === me && delta <= -5) this.effects.vignette(this.size, Math.min(1, -delta / 15));
          break;
        }
        case 'counters': {
          const p = this.worldPointOf(e.objectId);
          const d = e.to - e.from;
          if (p !== undefined && d !== 0) this.effects.pip(p, `${d > 0 ? '+' : ''}${d}`, 0xd9c98a);
          break;
        }
        case 'trigger': {
          const src = this.actorByObject(e.sourceId);
          const from = this.worldPointOf(e.sourceId);
          if (src !== undefined && from !== undefined) {
            const col = src.card !== undefined ? identityColor(src.card) : 0xffe6ad;
            src.sparkGlow(col);
            this.effects.triggerRibbon(from, stack, col);
            if (src.card !== undefined) {
              this.effects.ghost(this.textures.face(src.card, 'table', 1), from, stack, src.placement.scale * 0.9);
            }
          }
          break;
        }
        default: break;   // step (see announcePhase) / hidden / stackLink / reveal /
                          // shuffle / scry / search: no §9 motion
      }
    }
  }

  /** The per-verb read of a zone move (design §9 catalogue rows). Runs after the
   *  placement loop, so the actor already targets its destination (`e.to`) while
   *  its *current* position is still where the move starts. */
  private moveJuice(e: Extract<GameEvent, { k: 'move' }>, duration: number, preset: CameraPreset): void {
    const actor = this.actorByObject(e.objectId, e.to);
    const card = actor?.card;
    const land = this.worldPointOf(e.objectId);
    switch (e.verb) {
      case 'cast':
        // Glow by colour identity for the whole flight plus a beat on the stack —
        // a decay that starts at takeoff is spent before anyone sees it.
        if (actor !== undefined && card !== undefined) {
          actor.sparkGlow(identityColor(card), duration + 400);
        }
        break;
      case 'resolve':
        if (land !== undefined) this.after(duration, () => {
          this.actorByObject(e.objectId, e.to)?.land(1);
          this.effects.dustRing(land, 1);
        });
        break;
      case 'play':
        if (land !== undefined) this.after(duration, () => {
          this.actorByObject(e.objectId, e.to)?.land(0.6);
          this.effects.dustRing(land, 0.7);
        });
        break;
      case 'token':
        if (land !== undefined) this.after(duration, () => {
          this.actorByObject(e.objectId, e.to)?.land(0.5);
          this.effects.dustRing(land, 0.6);
        });
        break;
      case 'destroy':
        actor?.die();
        this.reviveAfter(e.objectId, duration);
        break;
      case 'sacrifice': {
        // A different read from destroy (§9): a brief self-consuming implosion at
        // the spot it stood, no attacker involved.
        actor?.die();
        actor?.sparkFlash();
        if (actor !== undefined) this.effects.implosion(this.startPointOf(actor, preset));
        this.reviveAfter(e.objectId, duration);
        break;
      }
      case 'counter': {
        // The stack card shatters instead of resolving (§9): the face hides, its
        // shards burst where it sat, and the card reappears only as the pile top.
        if (actor !== undefined) {
          this.effects.shatter(actor.faceTexture, this.startPointOf(actor, preset), actor.scaleNow);
          actor.vanish();
          this.after(duration + 60, () => this.actorByObject(e.objectId)?.unvanish());
        }
        break;
      }
      default:
        break;
    }
    // Exile is a destination read, not a verb read: the bridge only says `exile`
    // for battlefield→exile — an exiled hand/graveyard/library card arrives as
    // `put` — but the §8/§9 cold rise-and-fade belongs to every flight off-table.
    if (e.to === 'exile') actor?.chill(duration + 300);
  }

  /** End a death read once the fall has landed and settled (§9) — without this,
   *  the pile's top card sits permanently grey and tipped. */
  private reviveAfter(objectId: Id, duration: number): void {
    this.after(duration + 650, () => this.actorByObject(objectId)?.revive());
  }

  /** Where an actor's current move *starts*, in world coordinates — its live
   *  (pre-tween) position, unprojected if the actor still sits in screen space. */
  private startPointOf(actor: CardActor, preset: CameraPreset): Point {
    return actor.space === 'screen' ? screenToWorld(preset, actor.pos) : actor.pos;
  }

  private after(ms: number, fn: () => void): void {
    this.timers.push({ left: ms, fn });
  }

  private advanceTimers(dtMs: number): void {
    if (this.timers.length === 0) return;
    const due: (() => void)[] = [];
    this.timers = this.timers.filter(t => {
      t.left -= dtMs;
      if (t.left <= 0) { due.push(t.fn); return false; }
      return true;
    });
    for (const fn of due) fn();
  }

  /** The live actor carrying object `id` (juice targets objects, not layout keys).
   *  An ability's stack card shares its source permanent's objectId (§3), so a
   *  bare id can be ambiguous: `zone` pins the lookup to the actor actually in
   *  that zone; without one, the non-stack actor (the real card) wins. */
  private actorByObject(id: Id | undefined, zone?: Zone): CardActor | undefined {
    if (id === undefined) return undefined;
    let fallback: CardActor | undefined;
    for (const a of this.actors.values()) {
      if (a.objectId !== id) continue;
      if (zone !== undefined ? a.placement.zone === zone : a.placement.zone !== 'stack') return a;
      fallback ??= a;
    }
    return fallback;
  }

  /** An object's world anchor (its target placement), or undefined for a hand card
   *  in screen space / an unknown id — juice on those has no felt point. */
  private worldPointOf(id: Id | undefined): Point | undefined {
    const a = this.actorByObject(id);
    if (a === undefined || a.space === 'screen') return undefined;
    return { x: a.placement.x, y: a.placement.y };
  }

  /** A seat's world anchor (its placard's centre) — the target for life/damage
   *  numbers, mana pips, and combat arrows aimed at a player. */
  private seatPoint(playerId: Id | undefined, state: GameState): Point | undefined {
    if (playerId === undefined) return undefined;
    const seat = seatLayouts(state).find(s => s.player.id === playerId);
    if (seat === undefined) return undefined;
    return { x: seat.placard.x + PLACARD.w / 2, y: seat.placard.y + PLACARD.h / 2 };
  }

  /** §9 combat damage: everyone punching `targetId` lunges at it — an attacker
   *  hits the defending player's placard, or falls just short into the blocker
   *  that stopped it; a blocker punches back at its attacker (the pair clash
   *  head-on when they trade). The lunge is a render-only there-and-back on the
   *  actor. Returns the time until the strike lands, so the caller can put the
   *  flash/number/shake on the hit; 0 ⇒ nobody lunged. */
  private lungeAt(targetId: Id, state: GameState): number {
    const target = this.worldPointOf(targetId) ?? this.seatPoint(targetId, state);
    if (target === undefined) return 0;
    const isPlayer = state.players.some(pl => pl.id === targetId);
    const punchers: Id[] = [];
    for (const g of state.combat ?? []) {
      if (g.defenderId === targetId && !g.blocked) punchers.push(...g.attackerIds);
      else if (g.blockerIds.includes(targetId)) punchers.push(...g.attackerIds);
      else if (g.attackerIds.includes(targetId)) punchers.push(...g.blockerIds);
    }
    // Fall short of a card so the faces meet edge-on; a placard is flat, so the
    // punch stops at its rim and reads as rapping the plate itself.
    const stopShort = isPlayer ? PLACARD.h / 2 + 14 : 58;
    let impact = 0;
    for (const id of punchers) {
      const actor = this.actorByObject(id, 'battlefield');
      if (actor === undefined || actor.space === 'screen') continue;
      const from = actor.pos;   // live position — settled in its lane by damage time
      const dx = target.x - from.x;
      const dy = target.y - from.y;
      const len = Math.hypot(dx, dy);
      const reach = len - stopShort;
      if (reach < 8) continue;
      const dur = Math.min(460, 220 + reach * 0.3);
      actor.lunge((dx / len) * reach, (dy / len) * reach, dur);
      impact = Math.max(impact, dur * LUNGE_IMPACT_AT);
    }
    return impact;
  }

  // ── stack tethers (design §9, T4): what's on the stack and where it points ─────

  /** Redraw the top-of-stack item's source + target arrows for the current camera.
   *  Screen-space overlay: the pile end comes from the stack actor's projected
   *  bounds, and each felt end (source permanent, target permanent/player) is
   *  projected here, so the whole arrow keystones with the table every frame.
   *  Only the top item is tethered — it is what was just added and what resolves
   *  next, so "arrows show when it lands / re-show as it resolves" falls out. */
  private drawStackTethers(preset: CameraPreset): void {
    const g = this.stackTethers.clear();
    const state = this.director.presented;
    if (!this.stackShown || state === undefined || this.topStackKey === undefined) return;
    const stackActor = this.actors.get(this.topStackKey);
    const top = state.stack[state.stack.length - 1];
    if (stackActor === undefined || top === undefined) return;
    const pile = centreOf(stackActor.bounds());

    // Source arrow (triggered/activated abilities): the source permanent → the
    // pile. The stackLink binds the ability's ephemeral id to its source; a spell's
    // link points at the stack actor itself (zone 'stack'), which we skip.
    //
    // The head belongs on the *pile*: the ability came off the permanent and went
    // onto the stack, so the arrow reads in the direction the thing travelled.
    // It shipped with the head on the source until 2026-07-30 (Issues.txt #21) —
    // the comment already said "head at the pile" while the flag said otherwise —
    // which read as the stack reaching back to grab the permanent.
    const srcActor = this.actorByObject(this.stackLinks.get(top.id));
    if (srcActor !== undefined && srcActor.placement.zone !== 'stack') {
      const col = srcActor.card !== undefined ? identityColor(srcActor.card) : TETHER_SOURCE;
      this.tether(g, centreOf(srcActor.bounds()), pile, col, true);   // head at the pile
    }

    // Target arrows: the pile → each chosen target (permanent, player, or — for a
    // counterspell — another stack item), head on the thing being pointed at.
    for (const tid of top.targets ?? []) {
      const to = this.targetAnchor(tid, state, preset);
      if (to !== undefined) this.tether(g, pile, to, TETHER_TARGET, true);
    }
  }

  /** The on-screen point of a stack item's target: a live actor's projected centre
   *  (permanent or another stack card), else a player's projected placard. */
  private targetAnchor(id: Id, state: GameState, preset: CameraPreset): Point | undefined {
    const actor = this.actorByObject(id);
    if (actor !== undefined) return centreOf(actor.bounds());
    const seat = this.seatPoint(id, state);
    return seat !== undefined ? worldToScreen(preset, seat) : undefined;
  }

  /** One tether: a gently bowed line with an arrowhead at the pointed-at end. Drawn
   *  in screen space (both endpoints are already projected). */
  private tether(g: Graphics, from: Point, to: Point, color: number, arrowAtTo: boolean): void {
    const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
    const dx = to.x - from.x, dy = to.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    // bow the curve perpendicular to the run, a fixed fraction of its length
    const bow = Math.min(60, len * 0.16);
    const cx = mx - (dy / len) * bow, cy = my + (dx / len) * bow;
    g.moveTo(from.x, from.y).quadraticCurveTo(cx, cy, to.x, to.y)
      .stroke({ width: 3, color, alpha: 0.9, cap: 'round' });
    // arrowhead: aim along the tangent at the pointed-at end (from the control pt)
    const head = arrowAtTo ? to : from;
    const ctrl = { x: cx, y: cy };
    const ang = Math.atan2(head.y - ctrl.y, head.x - ctrl.x);
    const h = 13;
    for (const d of [2.5, -2.5]) {
      g.moveTo(head.x, head.y)
        .lineTo(head.x + Math.cos(ang + d) * h, head.y + Math.sin(ang + d) * h)
        .stroke({ width: 3, color, alpha: 0.9, cap: 'round' });
    }
    g.circle(arrowAtTo ? from.x : to.x, arrowAtTo ? from.y : to.y, 4).fill({ color, alpha: 0.9 });
  }

  // ── actor helpers ────────────────────────────────────────────────────────────

  private createActor(key: string, p: PlacedActor): CardActor {
    const actor = new CardActor(key, p.objectId, this.textureFor(p));
    actor.card = p.card;
    // Every actor is hit-testable (§10: Pixi owns the table). Clicks route through
    // the pending prompt's affordance; hover previews any face-up card.
    actor.view.eventMode = 'static';
    actor.view.on('pointerdown', (e: FederatedPointerEvent) => this.handleActorDown(actor, e, false));
    actor.view.on('pointertap', (e: FederatedPointerEvent) => this.handleActorTap(actor, e));
    actor.view.on('pointerover', (e: FederatedPointerEvent) => this.handleActorOver(actor, e));
    actor.view.on('pointerout', () => this.handleActorOut(actor));
    actor.view.on('rightclick', () => this.inspectActor(actor));
    return actor;
  }

  /** Re-point a surviving actor at whatever object now holds its key: identity,
   *  card and face. All three travel together — a key that changes hands changes
   *  all of them at once — so nothing here may be split off as an optimisation
   *  (the id used to be the one field left behind; see CardActor.objectId). */
  private refreshTexture(actor: CardActor, p: PlacedActor): void {
    actor.objectId = p.objectId;
    actor.card = p.card;
    actor.setTexture(this.textureFor(p));
  }

  /** The texture for a placement: resolved art (or its text-frame placeholder) for
   *  a visible card, else the shared back. Honours `faceUp` so a face-down card
   *  never leaks its front, and requests art at the zone's priority (§9). */
  private textureFor(p: PlacedActor): Texture {
    if (p.card !== undefined && p.placement.faceUp) {
      const zone = p.placement.zone;
      return this.textures.face(p.card, imgTier(zone), imgPriority(zone));
    }
    return this.textures.faceDown();
  }

  /** Re-texture every live actor — the swap path for art that resolves/decodes
   *  after first paint (resolver store change or onArtReady). Idempotent: face()
   *  returns the same cached texture until the art is ready. */
  private refreshAllTextures(): void {
    for (const a of [...this.actors.values(), ...this.carouselActors.values()]) {
      if (a.card !== undefined && a.placement.faceUp) {
        const zone = a.placement.zone;
        a.setTexture(this.textures.face(a.card, imgTier(zone), imgPriority(zone)));
      }
    }
  }

  /** Every texture source an actor or a live effect is drawing, so the caches
   *  never evict one out from under the renderer. */
  private texturesInUse(): Set<TextureSource> {
    const used = new Set<TextureSource>(this.effects.sources());
    for (const a of this.actors.values()) used.add(a.faceTexture.source);
    for (const a of this.carouselActors.values()) used.add(a.faceTexture.source);
    return used;
  }

  private layerFor(space: ActorSpace): Container {
    return space === 'screen' ? this.screenActors : this.worldActors;
  }

  private transformOf(p: PlacedActor): Transform {
    return { x: p.placement.x, y: p.placement.y, rotation: p.placement.rotation, scale: p.placement.scale };
  }

  /** Convert an actor's live transform into the space it is moving to, so a card
   *  crossing the world↔screen seam (a cast lifting off the hand, a draw sliding
   *  into it) stays visually continuous through the reparent (design §6.2). */
  private reproject(actor: CardActor, to: ActorSpace, preset: CameraPreset): void {
    const p = actor.pos;
    if (to === 'world') {
      const w = screenToWorld(preset, p);
      const f = preset.scale * depthScaleAt(preset, w);   // screen px per world unit here
      actor.seedCurrent({ x: w.x, y: w.y, rotation: 0, scale: actor.scaleNow / f });
    } else {
      const s = worldToScreen(preset, p);
      const f = preset.scale * depthScaleAt(preset, p);
      actor.seedCurrent({ x: s.x, y: s.y, rotation: 0, scale: actor.scaleNow * f });
    }
  }

  /** Where a new actor should spawn: the owner's anchor for the zone it came from
   *  (named by its `move`, or by the `hidden` count-only event for an anonymous
   *  arrival), in the actor's destination space. Undefined ⇒ appear at target. */
  private entryOrigin(
    p: PlacedActor, from: Zone | undefined, to: GameState, preset: CameraPreset,
  ): Transform | undefined {
    if (from === undefined) return undefined;
    const world = this.zoneAnchorWorld(from, p.placement.ownerId, to);
    if (world === undefined) return undefined;
    if (p.space === 'screen') {
      const s = worldToScreen(preset, world);
      return { x: s.x, y: s.y, rotation: 0, scale: p.placement.scale };
    }
    return { x: world.x, y: world.y, rotation: 0, scale: p.placement.scale };
  }

  private zoneAnchorWorld(zone: string, ownerId: Id | undefined, state: GameState): Point | undefined {
    if (ownerId === undefined) return undefined;
    const seat = seatLayouts(state).find(s => s.player.id === ownerId);
    if (seat === undefined) return undefined;
    const pile = ORIGIN_PILE[zone];
    if (pile !== undefined) return seat.piles[pile];
    if (zone === 'hand') return seat.handFan;
    if (zone === 'stack') return { x: WORLD.w / 2, y: WORLD.h / 2 };
    return undefined;
  }

  /** The player id the camera is focused on, or undefined at the whole table. */
  private focusedPlayerId(state: GameState): Id | undefined {
    const view = this.director.cameraView();
    if (view.kind !== 'seat') return undefined;
    return seatLayouts(state)[view.seat]?.player.id;
  }

  /** Unfocused seats dim (design §7.3); the contested stack and your hand never do. */
  private dimAlpha(space: ActorSpace, p: ActorPlacement, focusedId: Id | undefined): number {
    // The layout's own fade (an elided hand's ends, #11) multiplies with the §7.3
    // focus dimming — a faded card in an unfocused quadrant is both.
    const own = p.alpha ?? 1;
    if (focusedId === undefined || space === 'screen') return own;
    if (p.zone === 'stack') return own;
    return own * (p.ownerId === focusedId ? 1 : DIM_ALPHA);
  }

  /** Re-apply §7.3 dimming to every actor for the current camera focus. Called on
   *  a camera-view change (which carries no state transition to re-dim through). */
  private redim(): void {
    const state = this.director.presented;
    if (state === undefined) return;
    this.repaint = true;   // the hand's end-fade shares view.alpha; `paint` restores it
    const focusedId = this.focusedPlayerId(state);
    for (const a of this.actors.values()) {
      a.view.alpha = this.dimAlpha(a.space, a.placement, focusedId);
    }
  }

  // ── interaction (T3): affordances, hit-testing, hover, prompt-driven camera ────

  /** Feed the pending prompt (+ selection scratch) so the board can highlight
   *  candidates and route clicks (§7). On a *new* prompt for this seat, catch the
   *  board up under the §6.4 budget so affordances are actionable, then run the
   *  §14 pull-back if a named object is off-screen under a manual pin. */
  setPrompt(prompt: PromptStoreState | undefined): void {
    const newId = prompt?.pending?.promptId;
    const changed = newId !== this.lastPromptId;
    this.currentPrompt = prompt;
    this.refreshAffordances();
    this.syncCarousel();              // §4.4 prompt mode opens/closes with its ask
    this.relayStackPile();            // un-fan (and show) the pile when a prompt targets a stack item
    // Nameplates carry prompt state now (§5.2 candidate ring), so the furniture
    // model re-derives on prompt-store changes too. It is cheap: unchanged labels
    // are kept, and the projection was per-frame all along.
    if (this.shownState !== undefined) this.drawFurniture(this.shownState);
    // A combat declaration frames the whole table while it is open (#7) — the board
    // has nothing declared yet, so only the ask itself can say combat is happening.
    const pendingAsk = prompt?.pending;
    this.director.setDeclaringCombat(
      pendingAsk?.kind === 'priority' && pendingAsk.combat !== undefined);
    if (changed) {
      if (prompt?.pending !== undefined) this.director.flush();   // §6.4: input never waits on animation
      this.syncCameraFocus(this.director.presented);   // §14: pull back for off-screen refs, restore when clear
    }
    this.lastPromptId = newId;
  }

  /** Paint each actor's affordance ring and set its cursor (§7). Pure over the
   *  stored prompt + the live actors, so it is safe to call on every prompt or
   *  transition change. */
  private refreshAffordances(): void {
    const prompt = this.currentPrompt;
    const picked = this.quickTapPicked;
    const tappable = new Set(this.quickTapOffer());
    for (const a of [...this.actors.values(), ...this.carouselActors.values()]) {
      if (picked !== undefined) {
        const on = a.objectId !== undefined && tappable.has(a.objectId);
        a.setHighlight(on ? { color: HL_SOURCE, selected: picked.has(a.objectId!) } : undefined);
        a.view.cursor = on ? 'pointer' : 'default';
        continue;
      }
      const aff = prompt !== undefined && a.objectId !== undefined
        ? affordanceFor(prompt, a.objectId) : undefined;
      a.setHighlight(highlightForAffordance(aff));
      a.view.cursor = isClickable(aff) ? 'pointer' : 'default';
    }
  }

  // ── Quick Tap (Q held) ───────────────────────────────────────────────────────

  /** Clicks and drags over my permanents collect ids instead of acting, until
   *  endQuickTapSelect. */
  beginQuickTapSelect(): void {
    if (this.quickTapPicked !== undefined) return;
    this.cancelDrag();
    if (this.press !== undefined) { this.press = undefined; this.dragSwallowsTap = true; }
    this.quickTapPicked = new Set();
    this.refreshAffordances();
  }

  /** Returns the collected ids in the order picked, and clears the selection. */
  endQuickTapSelect(): Id[] {
    const picked = [...(this.quickTapPicked ?? [])];
    this.quickTapPicked = undefined;
    this.refreshAffordances();
    return picked;
  }

  private quickTapPick(actor: CardActor): void {
    const id = actor.objectId;
    const mine = this.latestState !== undefined ? myPlayer(this.latestState)?.battlefield : undefined;
    if (id === undefined || mine?.some(p => p.id === id) !== true) return;
    this.quickTapPicked?.add(id);
    this.refreshAffordances();
  }

  /** My mana sources the pending ask would let Quick Tap tap; none when it is off. */
  private quickTapOffer(): Id[] {
    const pending = this.currentPrompt?.pending;
    if (this.quickTapPicked === undefined || pending === undefined || this.latestState === undefined) return [];
    return quickTapSources(pending, (myPlayer(this.latestState)?.battlefield ?? []).map(p => p.id));
  }

  /** The queued mana taps to show as tapped already. */
  setPendingTaps(ids: readonly Id[]): void {
    this.pendingTaps = new Set(ids);
    this.syncPendingTaps();
  }

  private syncPendingTaps(): void {
    // A confirmed tap leaves the queue a moment before the table animates into the
    // state that confirms it. Keep its look until then, or it would turn back first.
    const mine = this.latestState !== undefined ? myPlayer(this.latestState)?.battlefield ?? [] : [];
    const confirmed = new Set(mine.filter(p => p.tapped).map(p => p.id));
    for (const a of this.actors.values()) {
      const id = a.objectId;
      a.setTapPending(id !== undefined
        && a.placement.zone === 'battlefield' && a.placement.tapped !== true
        && (this.pendingTaps.has(id) || (a.tapPending && confirmed.has(id))));
    }
  }

  private handleActorTap(actor: CardActor, e: FederatedPointerEvent): void {
    if (this.dragSwallowsTap) { this.dragSwallowsTap = false; return; }
    if (this.quickTapPicked !== undefined) return;
    if (e.button === 2) return;   // Pixi taps for the right button too; `rightclick` inspects
    // A placard lies over the cards on the felt, so its player is what was clicked.
    const player = actor.space === 'world' && this.currentPrompt?.inflight !== true
      ? this.placardTargetAt(e.global) : undefined;
    if (player !== undefined) {
      // After a drag the release answers (endDrag, which runs next), so not twice.
      if (this.drag?.moved !== true) this.onObjectClick?.(player);
      return;
    }
    if (actor.objectId === undefined) return;
    const touch = isTouchPointer(e.pointerType);
    const zone = actor.placement.zone;
    const aff = this.currentPrompt !== undefined
      ? affordanceFor(this.currentPrompt, actor.objectId) : undefined;
    // A graveyard/exile pile top opens the §4.4 browse fan rather than acting on
    // the top card in place — *including* when that top card is itself playable
    // (a "play from your graveyard/exile" permission lists it in `playable`, so
    // it wears a play `action`). Casting it then happens deliberately from inside
    // the fan, where the same action ring shows on the card; a bare tap on the
    // pile can no longer fire it, so you can always look before you leap. Only a
    // `target`/`source`/combat affordance (the top card is a pick, not a play)
    // keeps its click meaning and falls through. Cards buried in the pile are
    // unaffected — they only ever render inside the fan.
    if (actor.space === 'world' && (zone === 'graveyard' || zone === 'exile')
      && actor.placement.ownerId !== undefined
      && (aff === undefined || aff.kind === 'action')) {
      this.onPileOpen?.(actor.placement.ownerId, zone);
      return;
    }
    // A bare tap on a playable hand *or* command-zone card never casts (Issues.txt
    // #10, amends the T7 "click-without-drag keeps working" decision): with
    // auto-mana paying the instant the ask lands, a stray click was a finished
    // cast — no cancel window ever existed. Casting is the deliberate gesture (drag
    // onto the board past CAST_THRESHOLD, §9 — the same drag now lifts the
    // commander out of the command zone). A tap still answers everything else the
    // card can be — a discard pick's target, a payMana source.
    //
    // On touch there is no drag-free way to read a card first, so that same tap
    // opens the inspect sheet instead: the card, big, with an explicit Cast button
    // — still two deliberate steps, so #10's stray-cast guarantee holds (mobile
    // plan §3). A touch tap on a card with no click meaning inspects it too.
    if (aff?.kind === 'action'
      && ((zone === 'hand' && actor.space === 'screen')
        || (zone === 'command' && actor.space === 'world'))) {
      if (touch) this.inspectActor(actor);
      return;
    }
    if (touch && !isClickable(aff)) { this.inspectActor(actor); return; }
    this.onObjectClick?.(actor.objectId);
  }

  // ── the carousel browser (prompts-on-the-table §4.4) ─────────────────────────

  /** The stored hand-fan scroll offset (px). The layout re-clamps it to the fan's
   *  maxOffset, so a stale over-scroll renders clamped and self-corrects on the
   *  next `scrollHandBy`; no need to clamp here. */
  private handOffsetNow(): number {
    return carouselStore.getState().handOffset;
  }

  /** Scroll the hand fan by one card, in `dir`'s direction — the wheel (carousel
   *  closed) and the ←/→ arrows share this, so they and the layout agree on the
   *  clamp (#8). Returns false when the whole hand already fits, so the caller can
   *  let the gesture fall through. */
  scrollHandBy(dir: number): boolean {
    const n = this.director?.presented?.me.hand.length ?? 0;
    const fan = layoutHandFan(n, this.handOffsetNow(), this.size, this.rightInset);
    if (fan.maxOffset === 0) return false;   // the whole hand is already in view
    const next = Math.min(Math.max(0, fan.offset + Math.sign(dir) * fan.step), fan.maxOffset);
    setHandOffset(next);
    return true;
  }

  /** Reconcile the fan with what should be showing: derive the content
   *  (prompt mode wins over browse), lay out the current page, and diff the
   *  carousel actors against it. Safe to call from any trigger — prompt change,
   *  state transition, UI-store change, resize — it is pure over those inputs. */
  private syncCarousel(): void {
    if (this.director === undefined) return;
    // Authoritative, not presented (§6.4): whether a candidate is reachable is
    // a question about the true state — the flush snaps the board to it within
    // its budget, and the DOM bar derives from the same source.
    const state = this.latestState ?? this.director.presented;
    const ui = carouselStore.getState();
    const content = carouselContent(this.currentPrompt, state, ui.browse, ui.filter, ui.viewKey);
    const entries = content?.entries ?? [];
    const strip = layoutCarouselStrip(
      entries.length, offsetFor(content?.key), this.size, this.rightInset);
    this.carouselStrip = content === undefined ? undefined : strip;
    // Opening (or swapping to different content) is a different motion from
    // scrolling the same strip: the first rises through the table edge, the
    // second slides in from whichever end it entered by.
    const opening = content?.key !== this.carouselKey;
    this.carouselKey = content?.key;
    // Publish the clamped offset + measured track length: the DOM slider sizes
    // itself from these, and an over-scroll (a filter that shortened the strip,
    // a resize) corrects itself here rather than stranding the thumb past its end.
    if (content !== undefined) setOffset(content.key, strip.offset, strip.maxOffset);
    const runMid = strip.run.left + strip.run.width / 2;

    const live = new Set<string>();
    for (const [index, placement] of strip.placements) {
      const e = entries[index]!;
      const key = `car:${e.id}`;
      live.add(key);
      let actor = this.carouselActors.get(key);
      if (actor === undefined) {
        actor = this.createCarouselActor(key, e);
        this.carouselActors.set(key, actor);
        this.carouselLayer.addChild(actor.view);
        if (this.reducedMotion) {
          actor.snapTo(placement);
        } else if (opening) {
          // rise in from just below the bottom edge — an open reads as the strip
          // sliding up through the table's edge
          actor.seedCurrent({ x: placement.x, y: this.size.h + 180, rotation: 0, scale: placement.scale });
          actor.animateTo(placement, PAGE_TURN_MS);
        } else {
          // a scroll: enter from the end it came in by, at strip height, and let
          // the dissolve do the rest (#8). Rising here read as cards popping up
          // out of the table one at a time while you pushed the row sideways.
          const from = placement.x > runMid
            ? strip.run.left + strip.run.width + strip.step
            : strip.run.left - strip.step;
          actor.seedCurrent({ x: from, y: placement.y, rotation: 0, scale: placement.scale });
          actor.animateTo(placement, PAGE_TURN_MS);
        }
      } else {
        actor.animateTo(placement, PAGE_TURN_MS);
      }
      // prompt-mode candidates ring exactly like their board twins (§7)
      const aff = this.currentPrompt !== undefined ? affordanceFor(this.currentPrompt, e.id) : undefined;
      actor.setHighlight(highlightForAffordance(aff));
      actor.view.cursor = isClickable(aff) ? 'pointer' : 'default';
    }
    for (const [key, actor] of this.carouselActors) {
      if (!live.has(key)) { actor.destroy(); this.carouselActors.delete(key); }
    }
  }

  private createCarouselActor(key: string, e: CarouselEntry): CardActor {
    const card = carouselCard(e);
    const actor = new CardActor(key, e.id, this.textures.face(card, 'table', 0));
    actor.card = card;
    actor.space = 'screen';
    // A carousel card can never arm a drag (it answers by click; §4.2 point drags
    // belong to the felt) — its press is tracked only for the touch gestures
    // (long-press to inspect, swipe to push the strip).
    actor.view.eventMode = 'static';
    actor.view.on('pointerdown', (e: FederatedPointerEvent) => this.handleActorDown(actor, e, true));
    actor.view.on('pointertap', (e: FederatedPointerEvent) => this.handleActorTap(actor, e));
    actor.view.on('pointerover', (e: FederatedPointerEvent) => this.handleActorOver(actor, e));
    actor.view.on('pointerout', () => this.handleActorOut(actor));
    actor.view.on('rightclick', () => this.inspectActor(actor));
    return actor;
  }

  /** Scroll the open carousel by one card, in `dir`'s direction. The keyboard
   *  arrows come through here so they and the wheel share the clamp (§4.4). */
  scrollCarouselBy(dir: number): boolean {
    const content = this.carouselContentNow();
    if (content === undefined) return false;
    const strip = layoutCarouselStrip(
      content.entries.length, offsetFor(content.key), this.size, this.rightInset);
    if (strip.maxOffset === 0) return false;      // the whole strip is already in view
    scrollCarousel(content.key, Math.sign(dir) * strip.step, strip.maxOffset);
    return true;
  }

  private carouselContentNow(): CarouselContent | undefined {
    const state = this.latestState ?? this.director?.presented;
    const ui = carouselStore.getState();
    return carouselContent(this.currentPrompt, state, ui.browse, ui.filter, ui.viewKey);
  }

  /** Wheel over the canvas scrolls the open carousel, else the hand fan (§4.4,
   *  #8); **Alt**+wheel zooms whatever the pointer is on (#13).
   *
   *  The bare wheel used to zoom and only paged the carousel as a fallback, which
   *  worked while the carousel turned in discrete pages. A continuous strip (#8)
   *  wants the wheel outright — scrolling a strip *is* the wheel gesture, and its
   *  cards pop previews constantly, so a zoom-first rule left the strip barely
   *  scrollable. Now the hand scrolls the same way, so the wheel drives whichever
   *  row is on screen. Magnification moved to a held modifier rather than keep
   *  fighting the scroll for one gesture. Alt applies everywhere, so the rule needs
   *  no thought about what happens to be under the pointer:
   *  **wheel scrolls, Alt+wheel zooms.** */
  private handleWheel(e: WheelEvent): void {
    this.dwellMs = Math.min(this.dwellMs, 0);   // a spent rest stays spent
    const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
    if (e.altKey) {
      // A raised hand card zooms in place — the hand reads by lift, never by
      // panel (§9), so the lift *is* its preview. Otherwise any open preview
      // zooms: battlefield, piles, the stack and the carousel strip alike.
      if (this.hoveredKey !== undefined) {
        this.zoomHand(delta);
        e.preventDefault();
        return;
      }
      if (this.previewActorKey !== undefined && this.onZoomPreview?.(delta) === true) {
        e.preventDefault();
      }
      return;
    }
    // Bare wheel: scroll the open carousel, else scroll the hand fan (#8). Both are
    // the same push-the-row gesture; only one is ever open at a time.
    if (this.carouselKey !== undefined) {
      if (this.scrollCarouselBy(delta)) e.preventDefault();
      return;
    }
    if (this.scrollHandBy(delta)) e.preventDefault();
  }

  // ── touch gestures (mobile plan §1–§2) ───────────────────────────────────────

  /** A press on any card. Records the pointer from the press itself — a finger
   *  delivers no pointermove before pointerdown, so the canvas-move tracker alone
   *  left `pointer` unset and no drag could ever arm on touch — then tracks the
   *  press for the touch gestures and arms the board drags (felt actors only). */
  private handleActorDown(actor: CardActor, e: FederatedPointerEvent, carousel: boolean): void {
    // A press while something is still being dragged means its release got lost. That
    // press only ends the drag.
    const stale = this.drag?.moved === true;
    this.interrupt();
    this.dragSwallowsTap = stale;   // a fresh press always clears a stale swallow
    this.pointer = { x: e.global.x, y: e.global.y };
    if (stale) return;
    if (this.quickTapPicked !== undefined) {
      this.dragSwallowsTap = true;   // Q may be released before the button is
      if (e.button === 0) this.quickTapPick(actor);
      return;
    }
    if (e.button !== 0 || actor.objectId === undefined) return;   // right button: rightclick inspects
    const touch = isTouchPointer(e.pointerType);
    const inHand = actor.space === 'screen' && actor.placement.zone === 'hand';
    this.press = {
      key: actor.key, objectId: actor.objectId, carousel, touch,
      scrollable: carousel || inHand,
      startX: e.global.x, startY: e.global.y, t0: performance.now(), lastX: e.global.x,
      rowStart: this.handOffsetNow(), verdict: 'pending',
    };
    if (!carousel) this.maybeBeginDrag(actor);
  }

  /** Per-frame press verdict (gesture.ts), run before updateDrag so a sideways
   *  swipe on the hand is claimed as a scroll before the cast lift can take it. */
  private updatePress(): void {
    const pr = this.press;
    const p = this.pointer;
    if (pr === undefined || p === undefined) return;
    if (pr.verdict === 'hScroll') { this.scrollRow(pr, p.x); return; }
    if (pr.verdict !== 'pending') return;
    pr.verdict = classifyPress({
      dx: p.x - pr.startX, dy: p.y - pr.startY, elapsedMs: performance.now() - pr.t0,
      touch: pr.touch, scrollable: pr.scrollable, slop: DRAG_SLOP_PX,
    });
    if (pr.verdict === 'longPress' || pr.verdict === 'hScroll') {
      // Either way the press is no longer a tap and no longer a drag candidate.
      if (this.drag !== undefined && !this.drag.moved) this.drag = undefined;
      this.dragSwallowsTap = true;
    }
    if (pr.verdict === 'longPress') {
      const actor = this.actors.get(pr.key) ?? this.carouselActors.get(pr.key);
      if (actor !== undefined) this.inspectActor(actor);
    } else if (pr.verdict === 'hScroll') {
      this.scrollRow(pr, p.x);
    }
  }

  /** Push the hand fan / carousel strip with the finger: the row follows the
   *  pointer's x travel, clamped exactly as the wheel's scroll is. */
  private scrollRow(pr: NonNullable<TableScene['press']>, x: number): void {
    if (pr.carousel) {
      const content = this.carouselContentNow();
      if (content !== undefined) {
        const strip = layoutCarouselStrip(
          content.entries.length, offsetFor(content.key), this.size, this.rightInset);
        scrollCarousel(content.key, pr.lastX - x, strip.maxOffset);
      }
    } else {
      const n = this.director?.presented?.me.hand.length ?? 0;
      const fan = layoutHandFan(n, this.handOffsetNow(), this.size, this.rightInset);
      setHandOffset(Math.min(Math.max(0, pr.rowStart + (pr.startX - x)), fan.maxOffset));
    }
    pr.lastX = x;
  }

  /** Open the inspect sheet on a face-up card (long-press, touch tap, right-click). */
  private inspectActor(actor: CardActor): void {
    if (actor.objectId === undefined || !actor.placement.faceUp) return;
    this.hidePreview();
    this.dwellMs = -Infinity;   // the sheet shows it now: this rest opens nothing more
    this.lowerHand();
    this.onInspect?.(actor.objectId, actor.card);
  }

  // ── drag-to-cast (prompts-on-the-table §9) ───────────────────────────────────

  /** A press arms a drag when the subject supports one. Arming is not dragging:
   *  the press stays an ordinary click until the pointer travels DRAG_SLOP_PX.
   *
   *  Five subjects, in precedence order:
   *   • one of my permanents while nothing is asked of me but plain priority
   *     (canMove) — a drag moves it. Mouse only: a finger's tap wanders past the
   *     slop, and must stay a tap.
   *   • a hand card the ask gives no meaning to (canSort) — a drag reorders the
   *     hand. Mouse only too: a finger's sideways drag scrolls it.
   *   • a combat candidate (§5.1) — the toggle-in `{object}` sends on the press
   *     itself (the wire is one toggle per round trip); the same hold becomes
   *     the attack/block pointer, and the release records the §4.3 intent for
   *     the follow-up ask. Release-without-drag is just the toggle.
   *   • the asking spell during chooseTargets (§5.2) — the stack-top card is
   *     the press subject; the release lands on a candidate. No press click.
   *   • a castable hand card (§9) — drag-to-cast. manaOnly never lifts (§7 —
   *     never a click target either), and target/source affordances on hand
   *     cards keep their click-select meaning. */
  private maybeBeginDrag(actor: CardActor): void {
    if (actor.placement.zone === 'battlefield' && !actor.travelling
      && this.press?.touch === false && this.canMove(actor.objectId!)) {
      this.armDrag('move', 0, actor);
      return;
    }
    const prompt = this.currentPrompt;
    if (this.canSort(actor) && !this.canCast(actor)) { this.armDrag('sort', 0, actor); return; }
    if (this.pointer === undefined || prompt === undefined || prompt.inflight) return;
    if (actor.objectId === undefined) return;
    const aff = affordanceFor(prompt, actor.objectId);
    if (aff?.kind === 'combatCandidate') {
      this.dragSwallowsTap = true;   // the press already acted — the release tap must not re-toggle
      this.onObjectClick?.(actor.objectId);
      this.armDrag('point', HL_COMBAT, actor, aff.role === 'attackers');
      return;
    }
    // `aff === undefined` matters: when the ask targets stack items (a
    // counterspell pick), the top card is a *candidate* and the press must stay
    // the plain candidate click, not become a source drag. Any non-candidate
    // world actor can be the source — the asking spell on the stack top (§5.2),
    // or a declared attacker whose "Select defender" follow-up arrived with no
    // drag in flight (the All Attack path, §5.1). Legality stays with
    // pointTarget: an off-candidate release records an intent that expires.
    if (prompt.pending?.kind === 'chooseTargets' && actor.space === 'world' && aff === undefined) {
      this.armDrag('point', HL_TARGET, actor);
      return;
    }
    // Drag-to-cast, from two homes: a castable hand card (screen space, §9) and the
    // commander in the command zone (world space). A play `action` is the gate for
    // both — manaOnly never lifts (§7), and target/source affordances keep their
    // click-select meaning. updateDrag pins each in its own space (a hand card at
    // the pointer, the commander unprojected onto the felt), and the release side
    // of CAST_THRESHOLD decides; a tap alone never casts either (handleActorTap).
    const castable = aff?.kind === 'action'
      && ((actor.space === 'screen' && actor.placement.zone === 'hand')
        || (actor.space === 'world' && actor.placement.zone === 'command'));
    if (!castable) return;
    this.armDrag('cast', 0, actor);   // cast mode draws no line — color unused
  }

  private armDrag(
    mode: 'cast' | 'point' | 'move' | 'sort', color: number, actor: CardActor, attacking = false,
  ): void {
    this.drag = {
      mode, color, key: actor.key, objectId: actor.objectId!,
      startX: this.pointer!.x, startY: this.pointer!.y, moved: false,
      fanOffset: this.handFan?.offset ?? 0, attacking,
    };
  }

  /** Per-frame drag pin, after the tweens and before paint: the dragged card
   *  sits under the pointer whatever the layout is doing. A mid-drag transition
   *  can retarget the actor's tween freely — the pin wins each frame, and the
   *  release hands a clean current-position back to the tween system. */
  private updateDrag(): void {
    const d = this.drag;
    if (d === undefined) return;
    const actor = this.actors.get(d.key);
    if (d.mode === 'move' && (actor === undefined || !this.canMove(d.objectId))) { this.cancelDrag(); return; }
    if (actor === undefined) { this.drag = undefined; this.dragLine.clear(); return; }   // re-keyed away mid-drag
    if (d.mode === 'sort' && !isHandCard(actor)) { this.cancelDrag(); return; }          // discarded mid-drag
    const p = this.pointer;
    if (p === undefined) return;                                  // off-canvas: hold the last pin
    if (!d.moved) {
      if (Math.hypot(p.x - d.startX, p.y - d.startY) < DRAG_SLOP_PX) return;
      if (d.mode === 'move' && actor.travelling) { this.drag = undefined; return; }   // sent off since the press
      d.moved = true;
      this.hidePreview();
      // Pixi's tap comes before our own pointerup. A finger's still counts: it wanders
      // past the slop, and its tap on a castable card inspects it.
      if (d.mode !== 'point' && this.press?.touch === false) this.dragSwallowsTap = true;
      if (d.mode === 'cast' || d.mode === 'sort') {
        if (actor.space === 'screen') {
          this.lowerHand();
          this.screenActors.addChild(actor.view);   // reads above the fan while dragged
        } else {
          this.worldActors.addChild(actor.view);     // a lifted commander reads above the felt
        }
      } else if (d.mode === 'move') {
        d.lift = this.liftCard(d.objectId, actor, { x: d.startX, y: d.startY });
        this.raiseOnFelt(d.key);
      }
    }
    // Only a lifted card is pinned to the pointer; a point drag leaves the
    // subject where it stands and speaks through the chalk line (§4.2). A hand card
    // lives in screen space and pins at the pointer directly; a command-zone
    // commander lives on the felt, so the pointer is unprojected into world space
    // first — it stays glued under the finger while keystoning with the felt.
    if (d.mode === 'cast' || d.mode === 'sort') {
      const order = this.reorderedHand(d, actor, p);
      if (order?.join() !== d.handOrder?.join()) {
        d.handOrder = order;
        this.relayHand(PAGE_TURN_MS);
      }
      const at = actor.space === 'screen' ? p : screenToWorld(this.director.cameraPreset(), p);
      actor.seedCurrent({ x: at.x, y: at.y, rotation: 0, scale: actor.placement.scale });
    } else if (d.lift !== undefined) {
      const spot = this.spotAt(p, d.lift);
      const was = this.held.get(d.objectId);
      if (was?.u !== spot.u || was.v !== spot.v) {
        this.held.set(d.objectId, spot);
        this.relayBoard(0);
      }
      d.lift.relay.update(spot.u, spot.v);
    }
  }

  // ── reordering my hand ───────────────────────────────────────────────────────

  private canCast(actor: CardActor): boolean {
    const prompt = this.currentPrompt;
    return prompt !== undefined && !prompt.inflight && affordanceFor(prompt, actor.objectId!)?.kind === 'action';
  }

  /** Whether this mouse press on a hand card may reorder the hand: always, unless the
   *  ask gives a press on the card a meaning of its own (a discard, a payment). */
  private canSort(actor: CardActor): boolean {
    if (!isHandCard(actor) || this.press?.touch !== false) return false;
    const aff = this.currentPrompt !== undefined ? affordanceFor(this.currentPrompt, actor.objectId!) : undefined;
    return aff === undefined || aff.kind === 'manaOnly' || aff.kind === 'action';
  }

  private shownHandOrder(): readonly Id[] {
    return this.drag?.handOrder ?? this.handOrder;
  }

  /** The hand's order if this card were let go at `p`. Undefined when that would
   *  leave the hand as it is. Measured by how far the card was dragged, and the hand
   *  scrolled under it, from its own slot: a card grabbed near its edge and put back
   *  must stay. */
  private reorderedHand(d: NonNullable<TableScene['drag']>, actor: CardActor, p: Point): Id[] | undefined {
    const hand = this.director.presented?.me.hand;
    const fan = this.handFan;
    if (hand === undefined || fan === undefined || !this.canSort(actor) || this.overCastLine(p)) return undefined;
    const ids = orderHand(hand, this.handOrder).map(c => c.id);
    const from = ids.indexOf(actor.objectId!);
    const travel = p.x - d.startX + fan.offset - d.fanOffset;
    const to = handSlotAt(fan, ids.length, handSlotX(fan, ids.length, from) + travel);
    return from === -1 || to === from ? undefined : moveInOrder(ids, actor.objectId!, to);
  }

  private overCastLine(p: Point): boolean {
    return p.y < this.size.h * (1 - CAST_THRESHOLD);
  }

  setHandOrder(order: readonly Id[]): void {
    this.handOrder = order;
    this.relayHand(DRAG_HOME_MS);
    this.restackHand();
  }

  /** Slide the hand cards whose slot changed to their new one. */
  private relayHand(durationMs: number): void {
    const state = this.director?.presented;
    if (state === undefined) return;
    const placed = layoutScreen(state, this.size, this.rightInset, this.spreadStack, this.handOffsetNow(),
      this.shownHandOrder());
    for (const { key, placement: p } of placed) {
      const actor = this.actors.get(key);
      if (p.zone !== 'hand' || actor === undefined || !isHandCard(actor) || actor.placement.x === p.x) continue;
      actor.animateTo(p, this.reducedMotion ? 0 : durationMs);
    }
  }

  /** Restore the hand's overlap order, keeping a raised card in front. */
  private restackHand(): void {
    this.restackScreen();
    const raised = this.hoveredKey !== undefined ? this.actors.get(this.hoveredKey) : undefined;
    if (raised?.space === 'screen') this.screenActors.addChild(raised.view);
  }

  // ── moving my battlefield cards (protocol §10.2) ─────────────────────────────
  // A held card is laid out at its `held` spot like any other, so its attachments
  // come along and what is on screen is what is sent.

  /** Whether a drag may move the card now. The table on screen can trail the real
   *  one, so both have to allow it. */
  private canMove(id: Id): boolean {
    const { currentPrompt: prompt, latestState, shownState } = this;
    return prompt !== undefined && latestState !== undefined && shownState !== undefined
      && canMoveCards(prompt, latestState)
      && [latestState, shownState].every(s => isMovable(s, s.me.playerId, id) && !isFighting(s, id));
  }

  private liftCard(id: Id, actor: CardActor, press: Point): CardLift {
    const state = this.shownState!;
    const me = state.me.playerId;
    const from = screenToWorld(this.director.cameraPreset(), press);
    const lift: CardLift = {
      home: this.tableSpots()[id] ?? { seat: me, ...worldToSpot(seatLayouts(state), me, actor.pos) },
      grab: { x: actor.pos.x - from.x, y: actor.pos.y - from.y },
      relayed: false,
      relay: createMoveThrottle((u, v) => {
        const sent = this.onMoveCard?.(id, u, v, false);
        if (sent === undefined) return;
        lift.relayed = true;
        sent.catch(() => {});   // the drop settles where the card goes
      }, () => performance.now()),
    };
    return lift;
  }

  /** My spot for a lifted card with the pointer at `p`, kept on my board. */
  private spotAt(p: Point, { grab }: CardLift): Spot {
    const state = this.shownState!;
    const me = state.me.playerId;
    const at = screenToWorld(this.director.cameraPreset(), p);
    return { seat: me, ...worldToSpot(seatLayouts(state), me, { x: at.x + grab.x, y: at.y + grab.y }) };
  }

  /** Put a card down and tell the table. It waits there for the bridge's word, or
   *  goes back to where the table has it. False if it could not be sent. */
  private putDown(id: Id, spot: Spot, durationMs: number): boolean {
    this.held.set(id, spot);
    this.relayBoard(durationMs);
    const sent = this.onMoveCard?.(id, spot.u, spot.v, true);
    if (sent === undefined) return false;
    const giveUp = (): void => { if (this.held.get(id) === spot) this.letGo(id); };
    sent.catch(giveUp);
    this.after(DROP_CONFIRM_MS, giveUp);
    return true;
  }

  /** Back to where the table has the card. */
  private letGo(id: Id): void {
    if (this.held.delete(id)) this.relayBoard(DRAG_HOME_MS);
  }

  /** A cancelled move goes back to where it started, for every seat: the others
   *  have followed the card, so they are told. Offline, the layout that comes with
   *  the reconnect settles it. */
  private undoMove(id: Id, lift: CardLift): void {
    const state = this.latestState;
    if (lift.relayed && state !== undefined && isMovable(state, state.me.playerId, id)) {
      this.putDown(id, lift.home, DRAG_HOME_MS);
    } else {
      this.letGo(id);
    }
  }

  /** Esc: undo the card move in progress. False when there is none. */
  cancelCardMove(): boolean {
    if (this.drag?.lift === undefined) return false;
    this.cancelDrag();
    return true;
  }

  private raiseOnFelt(key: string): void {
    const actor = this.actors.get(key);
    if (actor !== undefined) this.worldActors.addChild(actor.view);
  }

  /** The §4.2 chalk line, redrawn each frame of a moved point drag: subject's
   *  projected centre → pointer, arrowhead at the pointer. Cleared otherwise. */
  private drawDragLine(): void {
    const g = this.dragLine.clear();
    const d = this.drag;
    if (d === undefined || !d.moved || d.mode !== 'point' || this.pointer === undefined) return;
    const actor = this.actors.get(d.key);
    if (actor === undefined) return;
    this.tether(g, centreOf(actor.bounds()), this.pointer, d.color, true);
  }

  /** Release. Cast mode: above the cast line → the same {object} answer a click
   *  sends; at or below it → the hand slot it was dragged to (reorderedHand).
   *  Sort mode: the same without the cast. Either way the card slides home: on a
   *  successful cast the next transition retargets the tween mid-flight from
   *  wherever the card is (§6.3), so the slide never fights the fly-to-stack,
   *  and on a rejected answer the card is simply back in the fan.
   *  Point mode: resolve what the release landed on and hand it to
   *  onPointTarget; landing on nothing means the line just evaporates (§4.2).
   *  The felt never sees this release (the press began on a card, so no felt
   *  tap can fire).
   *  Move mode: the card stays where it was dropped (putDown). */
  private endDrag(e: PointerEvent): void {
    const d = this.drag;
    if (d === undefined) return;
    // A prompt can land between the last frame and the release.
    if (d.lift !== undefined && !this.canMove(d.objectId)) { this.cancelDrag(); return; }
    this.drag = undefined;
    this.dragLine.clear();
    if (!d.moved) return;                        // plain click — pointertap handles it
    this.dragSwallowsTap = true;
    const r = this.app.canvas.getBoundingClientRect();
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    if (d.mode === 'point') {
      const target = this.dropTargetAt(p, d.objectId, d.attacking);
      if (target !== undefined) this.onPointTarget?.(target);
      return;
    }
    if (d.lift !== undefined) {
      if (!this.putDown(d.objectId, this.spotAt(p, d.lift), 0)) this.letGo(d.objectId);
      return;
    }
    const actor = this.actors.get(d.key);
    if (actor === undefined) return;
    if (this.overCastLine(p)) {
      // Only under the ask it was picked up for: a discard asked since would take the click.
      if (d.mode === 'cast' && this.canCast(actor)) this.onObjectClick?.(d.objectId);
    } else {
      const order = this.reorderedHand(d, actor, p);
      if (order !== undefined) this.onReorderHand?.(order);
    }
    this.sendHome(actor);
  }

  /** The press in progress is over, with no release to act on. */
  private interrupt(): void {
    this.cancelDrag();
    this.press = undefined;
  }

  /** pointercancel (tab switch, pen lift-off): never cast, never target — the
   *  card just comes home / the line evaporates. Also how a card move is undone. */
  private cancelDrag(): void {
    const d = this.drag;
    if (d === undefined) return;
    this.drag = undefined;
    this.dragLine.clear();
    if (!d.moved) return;
    this.dragSwallowsTap = true;
    const actor = this.actors.get(d.key);
    if ((d.mode === 'cast' || d.mode === 'sort') && actor !== undefined) this.sendHome(actor);
    if (d.lift !== undefined) this.undoMove(d.objectId, d.lift);
  }

  /** A lifted card back to where it belongs, and the hand with it. */
  private sendHome(actor: CardActor): void {
    if (isHandCard(actor)) {
      this.relayHand(DRAG_HOME_MS);
      this.restackHand();
    }
    actor.animateTo(actor.placement, DRAG_HOME_MS);
  }

  /** What a point-drag release landed on, as an id the shared affordance/intent
   *  layer can judge (§5.1: "a nameplate, quadrant, or planeswalker/battle" —
   *  §5.3 blockers: the attacking creature). Precedence: a live candidate of the
   *  pending chooseTargets, topmost first (screen card → placard → felt card) → the
   *  placard of a player being attacked → a nameplate's player → any other actor
   *  hit → the quadrant's seat. The legality check stays with pointTarget/the intent
   *  buffer — an off-target drop records an intent that expires harmlessly.
   *  `attacking`: the drag is one of my attackers looking for its defender. */
  private dropTargetAt(p: Point, sourceId: Id, attacking = false): Id | undefined {
    const pending = this.currentPrompt?.pending;
    const candidates = pending?.kind === 'chooseTargets' ? new Set(pending.candidates) : undefined;
    const onPlacard = this.placardTargetAt(p, attacking);
    let anyHit: Id | undefined;
    for (const a of this.actors.values()) {
      if (a.objectId === undefined || a.objectId === sourceId) continue;
      if (!anchorContains(a.bounds(), p)) continue;
      if (candidates?.has(a.objectId) === true && (onPlacard === undefined || a.space === 'screen')) return a.objectId;
      anyHit ??= a.objectId;
    }
    if (onPlacard !== undefined) return onPlacard;
    const state = this.director.presented;
    if (state !== undefined) {
      const w = screenToWorld(this.director.cameraPreset(), p);
      const seats = seatLayouts(state);
      for (const seat of seats) {
        if (rectContains(seat.nameplate, w)) return seat.player.id;
      }
      if (anyHit !== undefined) return anyHit;
      const seat = seats.find(s => rectContains(s.quadrant, w));
      if (seat !== undefined) return seat.player.id;
    }
    return anyHit;
  }

  /** The player whose placard is at a screen point, if they can be picked there: the
   *  pending chooseTargets wants them, or, before it has come, an attacker is being
   *  dragged at them. Any other press on a placard goes to whatever is under it. */
  private placardTargetAt(p: Point, attacking = false): Id | undefined {
    const state = this.director.presented;
    if (state === undefined) return undefined;
    const w = screenToWorld(this.director.cameraPreset(), p);
    const player = seatLayouts(state).find(s => rectContains(s.placard, w))?.player;
    if (player === undefined) return undefined;
    const pending = this.currentPrompt?.pending;
    const wanted = pending?.kind === 'chooseTargets' ? pending.candidates.includes(player.id)
      : attacking && player.id !== state.me.playerId && !isOut(player);
    return wanted ? player.id : undefined;
  }

  private handleActorOver(actor: CardActor, e: FederatedPointerEvent): void {
    // A finger "hovers" only by pressing (touch fires pointerover on contact), so
    // the hover lift and the preview are mouse-only; touch reads through the
    // inspect sheet (long-press / tap) instead.
    if (isTouchPointer(e.pointerType)) return;
    if (this.quickTapPicked !== undefined) {
      if ((e.buttons & 1) !== 0) this.quickTapPick(actor);   // sweeping
      return;
    }
    if (this.drag?.moved === true) return;   // a dragged card crossing others pops nothing
    if (actor.objectId === undefined || !actor.placement.faceUp) return;
    // Hand cards read via the in-place raise (§9) — no corner preview, and no wait:
    // the lift is small, local, and never covers what you are looking at, so it
    // costs nothing to have it on hover.
    if (isHandCard(actor)) { this.raiseHand(actor); return; }
    // Every other face-up card is a *preview panel* card, and the panel is a big
    // opaque rectangle that lands next to the pointer. Popping it the moment the
    // pointer arrives meant it fired constantly while you were only crossing the
    // board to click something, so the pointer has to rest on the card for
    // HOVER_DWELL_MS first (verifyHover counts). Alt skips the wait.
    this.trackCard(actor.key);
    if (this.altHeld) this.showPreview(actor);
  }

  /** The card the pointer is on now, if any. The rest on it starts over. */
  private trackCard(key: string | undefined): void {
    if (key === this.pointerOverKey) return;
    this.pointerOverKey = key;
    this.dwellMs = 0;
  }

  /** Any button, anywhere on the canvas. A press says the pointer came to act, not to
   *  read: it closes a preview that Alt is not holding open, and spends the rest, so
   *  a card just clicked does not pop its preview under the pointer left on it. */
  private handlePointerDown(): void {
    this.buttonHeld = true;
    this.dwellMs = -Infinity;
    this.previewEarned = false;
    if (!this.altHeld) this.hidePreview();
  }

  private handleActorOut(actor: CardActor): void {
    // Only the lift reacts to a raw pointerout; the preview is dismissed by the
    // frame-loop authority (verifyHover), so crossing onto the panel keeps it open.
    if (this.hoveredKey === actor.key) this.lowerHand();
    if (this.pointerOverKey === actor.key) this.trackCard(undefined);
  }

  /** Alt went down or up. Down opens the preview for whatever the pointer is
   *  already resting on; up closes it outright — no grace, because releasing the
   *  key *is* the dismissal, and a grace would leave the panel hanging over the
   *  board after you had plainly asked for it to go. A preview the pointer has
   *  rested for is not Alt's: neither press nor release touches it. */
  private setAltHeld(held: boolean): void {
    if (held === this.altHeld) return;
    this.altHeld = held;
    if (!held) { if (!this.previewEarned) this.hidePreview(); return; }
    const key = this.pointerOverKey;
    if (key === undefined || key === this.previewActorKey || this.onPreviewPanel()) return;
    const actor = this.actors.get(key) ?? this.carouselActors.get(key);
    if (actor !== undefined) this.showPreview(actor);
  }

  /** Raise a hand card to the front and enlarge it in place (§9). Lowers any
   *  previously-raised card and dismisses any board preview, so only one thing is
   *  ever emphasised. */
  private raiseHand(actor: CardActor): void {
    if (this.hoveredKey === actor.key) return;
    this.hidePreview();
    if (this.hoveredKey !== undefined) this.actors.get(this.hoveredKey)?.setHover(false);
    this.hoveredKey = actor.key;
    this.handZoom = 1;                        // per card, like the panel's zoom (#13)
    actor.setHover(true);
    this.screenActors.addChild(actor.view);   // reads above the rest of the fan
  }

  /** Alt+wheel-zoom the raised hand card (#13) — the hand's stand-in for zooming
   *  the preview panel, since a hand card reads by lift and never pops a panel.
   *  Its ceiling is its own (HAND_ZOOM_MAX), not the panel's. */
  private zoomHand(delta: number): void {
    if (this.hoveredKey === undefined) return;
    this.handZoom = Math.min(HAND_ZOOM_MAX,
      Math.max(1, this.handZoom - Math.sign(delta) * HAND_ZOOM_STEP));
    this.actors.get(this.hoveredKey)?.setHover(true, this.handZoom);
  }

  /** Lower the raised hand card and restore the fan's natural z-order. */
  private lowerHand(): void {
    if (this.hoveredKey === undefined) return;
    this.actors.get(this.hoveredKey)?.setHover(false);
    this.hoveredKey = undefined;
    this.handZoom = 1;
    this.restackScreen();
  }

  /** Show the corner preview for a non-hand card and (re)arm its dismissal grace. */
  private showPreview(actor: CardActor): void {
    if (this.previewActorKey !== actor.key) this.previewEarned = false;
    this.previewActorKey = actor.key;
    this.previewGrace = HOVER_GRACE_MS;
    this.onObjectHover?.(actor.objectId, this.actorAnchor(actor));
  }

  /** Hide the corner preview outright. */
  private hidePreview(): void {
    if (this.previewActorKey === undefined) return;
    this.previewActorKey = undefined;
    this.previewEarned = false;
    this.onObjectHover?.(undefined);
  }

  /** The pointer is on the open preview. The panel is click-through, so the cards
   *  behind it still report the pointer. */
  private onPreviewPanel(): boolean {
    const rect = this.previewActorKey !== undefined ? this.getPreviewRect?.() : undefined;
    return rect !== undefined && this.pointer !== undefined && anchorContains(rect, this.pointer);
  }

  /** The topmost card at a screen point, your own hand and face-down ones included. */
  private cardAt(p: Point): CardActor | undefined {
    const byView = new Map<unknown, CardActor>();
    for (const a of [...this.actors.values(), ...this.carouselActors.values()]) byView.set(a.view, a);
    for (const layer of [this.carouselLayer, this.screenActors, this.worldActors]) {
      for (let i = layer.children.length - 1; i >= 0; i--) {
        const a = byView.get(layer.children[i]);
        if (a !== undefined && a.view.eventMode !== 'none' && anchorContains(a.hitBounds(), p)) return a;
      }
    }
    return undefined;
  }

  /** Re-append the screen-space actors (hand + stack) in layout order, restoring the
   *  natural fan z-order after a hover raised one card to the front. Cheap — same
   *  keys, no create/destroy, no tween. */
  private restackScreen(): void {
    const state = this.director.presented;
    if (state === undefined) return;
    const placed = layoutKeyed(state, this.spots, this.size, this.stackLinks, this.rightInset, this.spreadStack,
      this.handOffsetNow(), this.shownHandOrder());
    for (const [key, p] of placed) {
      if (p.space !== 'screen') continue;
      const actor = this.actors.get(key);
      if (actor !== undefined) this.screenActors.addChild(actor.view);
    }
  }

  /** The scene's per-frame hover authority — the fix for the sticking preview.
   *  Pixi only fires `pointerout` on pointer *movement*, so a card that animates
   *  away or a camera pan (or the pointer resting on the click-through preview) would
   *  strand the hover. Instead we re-decide from the live pointer every frame:
   *   • lift — held only while the pointer is over the raised hand card's *resting*
   *     footprint (never the enlarged visual, or it would swallow its neighbours);
   *   • preview — opened once the pointer has rested on a card for HOVER_DWELL_MS,
   *     and held only while the pointer is over that card or over the preview
   *     panel's own rect, with a grace to bridge the gap; otherwise it hides. */
  private verifyHover(dtMs: number): void {
    if (this.hoveredKey !== undefined) {
      const actor = this.actors.get(this.hoveredKey);
      if (actor === undefined || this.pointer === undefined || !anchorContains(actor.hitBounds(), this.pointer)) {
        this.lowerHand();
      }
    }
    // The tracked card under the pointer is what a rest or Alt opens, so it has to
    // be as trustworthy as the preview itself — Pixi's pointerout is movement-only,
    // and a card that tweened out from under a still pointer would otherwise leave a
    // stale key behind.
    const p = this.pointer;
    const over = this.pointerOverKey !== undefined
      ? this.actors.get(this.pointerOverKey) ?? this.carouselActors.get(this.pointerOverKey) : undefined;
    if (this.pointerOverKey !== undefined
        && (over === undefined || !readsByPanel(over) || p === undefined || !anchorContains(over.bounds(), p))) {
      this.trackCard(undefined);
      this.lostCardAt = p;
    }
    if (this.pointerOverKey === undefined && p !== undefined && this.lostCardAt === p) {
      const next = this.cardAt(p);
      if (next !== undefined && readsByPanel(next)) this.trackCard(next.key);
    }
    const onPanel = this.onPreviewPanel();
    this.countRest(dtMs, onPanel);
    if (this.previewActorKey !== undefined) {
      const actor = this.actors.get(this.previewActorKey) ?? this.carouselActors.get(this.previewActorKey);
      const onCard = actor !== undefined && p !== undefined && anchorContains(actor.bounds(), p);
      if (actor === undefined || !readsByPanel(actor)) this.hidePreview();   // card gone → drop now
      else if (!this.altHeld && !this.previewEarned) this.hidePreview();
      else if (onCard || onPanel) this.previewGrace = HOVER_GRACE_MS;
      else if ((this.previewGrace -= dtMs) <= 0) this.hidePreview();
    }
  }

  /** Count the rest on the tracked card, and open its preview when it is long enough.
   *  Reading the open panel is no rest on a card behind it. */
  private countRest(dtMs: number, onPanel: boolean): void {
    const key = this.pointerOverKey;
    if (key === undefined || this.buttonHeld || this.drag !== undefined || this.quickTapPicked !== undefined) return;
    if (onPanel && key !== this.previewActorKey) return;
    this.dwellMs += dtMs;
    if (this.dwellMs < HOVER_DWELL_MS) return;
    const actor = this.actors.get(key) ?? this.carouselActors.get(key);
    if (actor !== undefined && key !== this.previewActorKey) this.showPreview(actor);
    this.previewEarned = true;
  }

  /** The on-screen rect of an actor's card face, for anchoring a DOM hover
   *  preview (§10 sceneToScreen). Composes layout with the live camera preset;
   *  world actors project through it, the screen-space hand does not. */
  private actorAnchor(actor: CardActor): ScreenAnchor {
    return actor.bounds();   // the projected face's on-screen bbox from the last frame
  }

  private handleFeltTap(e: FederatedPointerEvent): void {
    if (this.dragSwallowsTap) { this.dragSwallowsTap = false; return; }
    if (this.quickTapPicked !== undefined) return;
    if (e.button === 2) return;
    const state = this.director.presented;
    if (state === undefined) return;
    // worldLayer is identity now — the tap arrives in screen space; unproject it
    // through the live camera (perspective included) to hit-test the quadrants.
    const local = screenToWorld(this.director.cameraPreset(), { x: e.global.x, y: e.global.y });
    // §5.2: a nameplate or placard is a click target while its player is a
    // chooseTargets candidate ("Select defender", targeted removal at a player).
    // Plates are furniture (eventMode none), so the tap falls through to the felt —
    // catch it here before the camera-focus read. Precise on purpose: only the
    // plates answer on a plain tap; the forgiving whole-quadrant drop belongs to the
    // drag release (dropTargetAt).
    const pending = this.currentPrompt?.pending;
    if (pending?.kind === 'chooseTargets' && this.currentPrompt?.inflight !== true) {
      const player = this.placardTargetAt(e.global) ?? seatLayouts(state).find(s =>
        rectContains(s.nameplate, local) && pending.candidates.includes(s.player.id))?.player.id;
      if (player !== undefined) { this.onObjectClick?.(player); return; }
    }
    // A graveyard/exile footprint click opens the §4.4 browse fan — checked
    // before the quadrant focus, or an *empty* pile (no top-card actor to tap)
    // could never be browsed.
    for (const seat of seatLayouts(state)) {
      for (const zone of ['graveyard', 'exile'] as const) {
        const a = seat.piles[zone];
        const rect: Rect = {
          x: a.x - PILE_FOOTPRINT.w / 2, y: a.y - PILE_FOOTPRINT.h / 2,
          w: PILE_FOOTPRINT.w, h: PILE_FOOTPRINT.h,
        };
        if (rectContains(rect, local)) { this.onPileOpen?.(seat.player.id, zone); return; }
      }
    }
    const seat = seatLayouts(state).findIndex(s => rectContains(s.quadrant, local));
    if (seat >= 0) (this.onFocusSeat ?? ((d: number) => this.director.focusSeat(d)))(seat);
  }

  /** The on-screen rect of the actor rendering `objectId`, if any — the anchor
   *  for a DOM prompt surface pinned to its subject (§5.4 chooseAbility). A card in
   *  the hidden stack pile gives none: the surface would follow it off screen. */
  anchorFor(objectId: Id): ScreenAnchor | undefined {
    const actor = this.actorByObject(objectId);
    return actor?.placement.zone === 'stack' && !this.stackShown ? undefined : actor?.bounds();
  }

  /** What a ping from here points at (protocol §10.1): the public card under the
   *  pointer, else the point on the felt. Undefined over a card in any hand, off
   *  the felt, and with the pointer off the canvas. A face-down permanent or exiled
   *  card, or a card in the open carousel strip, gives the felt point, not an id. */
  pingTargetAtPointer(): PingTarget | undefined {
    const pointer = this.pointer;
    const state = this.director?.presented;
    if (pointer === undefined || state === undefined) return undefined;
    const over = this.pointerOverKey !== undefined ? this.actors.get(this.pointerOverKey) : undefined;
    if (over?.objectId !== undefined && PUBLIC_ZONES.has(over.placement.zone)) return { card: over.objectId };
    for (const a of this.actors.values()) {
      // A hand card scrolled out of the fan's window is not there to point at.
      if (a.placement.zone !== 'hand' || (a.space === 'screen' && a.view.eventMode === 'none')) continue;
      if (anchorContains(a.hitBounds(), pointer)) return undefined;
    }
    return worldToSeatPoint(seatLayouts(state), screenToWorld(this.director.cameraPreset(), pointer));
  }

  /** Draw a ping's ripple in the pinger's seat color. A card with no place on the
   *  felt (a spell on the stack, or one already gone) ripples on their placard.
   *  Information, not juice, so reduced motion does not silence it. Nothing in a
   *  hidden tab: the ticker is stopped there, so ripples would pile up and all
   *  play at once on return. */
  showPing(ping: Ping, state: GameState): void {
    if (typeof document !== 'undefined' && document.hidden) return;
    const { target } = ping;
    const world = 'card' in target
      ? this.worldPointOf(target.card) ?? this.seatPoint(ping.playerId, state)
      : seatPointToWorld(seatLayouts(state), target);
    if (world !== undefined) this.effects.pingRipple(world, seatColor(state, ping.playerId));
  }

  /** §14: keep everything that must be seen in shot — pull back to the whole table
   *  while any of it sits off-screen under the pinned/followed view, and ease back
   *  once it's all visible again. Two orthogonal sources of "must be seen":
   *   • the current prompt's named objects (forced choices / combat declaration) —
   *     what *you* must see to act; and
   *   • every target of anything on the stack — a cross-battlefield effect (the
   *     active player casting removal at another seat's creature while you follow the
   *     caster) that would otherwise resolve off-screen. A target on the framed
   *     board is already in shot, so a same-seat effect never widens the lens.
   *  Recomputed on every prompt change *and* every state transition, so the pull-back
   *  tracks the live stack and never outlives its reason (the spell resolves off the
   *  stack → its target drops out → the lens returns to the pin/follow). Screen-space
   *  objects (your hand) are always visible; only felt anchors — a permanent's
   *  placement or a targeted player's placard — contribute points. */
  private syncCameraFocus(state: GameState | undefined): void {
    const pts: Point[] = [];
    const prompt = this.currentPrompt;
    if (prompt?.pending !== undefined) {
      const ids = new Set(promptObjectIds(prompt));
      for (const a of this.actors.values()) {
        if (a.objectId !== undefined && a.space === 'world' && ids.has(a.objectId)) {
          pts.push({ x: a.placement.x, y: a.placement.y });
        }
      }
    }
    if (state !== undefined) {
      for (const tid of stackTargetIds(state.stack)) {
        const p = this.worldPointOf(tid) ?? this.seatPoint(tid, state);
        if (p !== undefined) pts.push(p);
      }
    }
    this.director.keepVisible(pts);
  }

  // ── camera controls (design §7.3), delegated to the director ──────────────────

  focusSeat(display: number): void { this.director.focusSeat(display); }
  showTable(): void { this.director.showTable(); }
  releaseCamera(): void { this.director.releaseCamera(); }

  /** The log panel's current intrusion from the right edge (0 when collapsed): the
   *  camera frames the felt clear of it *and* the hand fan re-centres in what's
   *  left (§8), so neither the board nor the hand tucks under the panel. Called by
   *  the chrome whenever the sidebar opens, collapses, or is resized. */
  setLogInset(px: number): void {
    this.director?.setRightInset(px);
    const inset = Math.max(0, Math.round(px));
    if (inset === this.rightInset) return;
    this.rightInset = inset;
    this.updateCarouselMask();
    this.recentreHand();
  }

  /** The strip's clip rect: the felt left of the log gutter, full height (the
   *  fan still rises from below the bottom edge when it opens). */
  private updateCarouselMask(): void {
    const w = Math.max(200, this.size.w - Math.max(0, this.rightInset));
    this.carouselMask.clear();
    this.carouselMask.rect(0, 0, w, this.size.h).fill(0xffffff);
  }

  /** Slide the hand to stay centred in the felt left of the log gutter (§8). The
   *  world layout is inset-free (the camera handles it), so this re-runs only the
   *  screen layer and eases the existing fan actors — no create/destroy. */
  private recentreHand(): void {
    this.relayScreen(HAND_RECENTRE_MS);
  }

  /** Ease the screen-space actors (hand + stack) to a freshly-computed layout at
   *  the current inset + spread state — no create/destroy, same keys. Runs on a log
   *  toggle (the fan re-centres, the pile re-pins) and when the stack pile spreads,
   *  collapses, hides or shows. Lays out the state being eased *into*, or a card in
   *  flight would be sent back where it came from.
   *  Goes through `layoutKeyed` so an adopted stack actor is found by its real key. */
  private relayScreen(durationMs: number): void {
    const state = this.shownState;
    if (state === undefined) return;
    // Refresh the cached fan so the per-frame end-fade tracks the new offset/inset.
    this.handFan = layoutHandFan(state.me.hand.length, this.handOffsetNow(), this.size, this.rightInset);
    const placed = layoutKeyed(state, this.spots, this.size, this.stackLinks, this.rightInset, this.spreadStack,
      this.handFan.offset, this.shownHandOrder(), this.stackShown);
    for (const [key, p] of placed) {
      if (p.space !== 'screen') continue;
      const actor = this.actors.get(key);
      if (actor?.space === 'screen') actor.animateTo(p.placement, durationMs);
    }
  }

  /** Tuck the stack pile away past the right edge, or bring it back. */
  setStackHidden(hidden: boolean): void {
    this.stackHidden = hidden;
    this.relayStackPile();
  }

  private relayStackPile(): void {
    if (this.updateStackPile()) this.relayScreen(this.reducedMotion ? 0 : HAND_RECENTRE_MS);
  }

  /** Recompute whether the pile is shown, and whether it spreads so buried candidates
   *  become clickable (§7 T4). Returns true if the pile has to be laid out again. */
  private updateStackPile(): boolean {
    const stack = this.shownState?.stack ?? [];
    const spread = promptSpreadsStack(this.currentPrompt, stack);
    const shown = !this.stackHidden || promptWantsStack(this.currentPrompt, stack);
    if (spread === this.spreadStack && shown === this.stackShown) return false;
    this.spreadStack = spread;
    this.stackShown = shown;
    this.director?.setStackShown(shown);
    this.repaint = true;   // the arrows
    if (!shown) this.dropStackHover();
    return true;
  }

  /** Close a stack card's preview now, and stop counting the rest on one. The pointer
   *  may be on the panel, or on the card as it slides away. */
  private dropStackHover(): void {
    const onStack = (key: string | undefined): boolean =>
      key !== undefined && this.actors.get(key)?.placement.zone === 'stack';
    if (onStack(this.previewActorKey)) this.hidePreview();
    if (onStack(this.pointerOverKey)) this.trackCard(undefined);
  }

  /** Re-lay at the live viewport (window resize): world layout is viewport-free,
   *  so only the hand and the camera framing change — snap the state on show
   *  to the new viewport rather than enqueuing a spurious animated step. */
  resize(): void {
    if (this.director === undefined) return;
    this.hidePreview();   // HoverPreview drops it too: its anchor is stale
    this.director.setViewport(this.size);
    this.updateCarouselMask();
    const shown = this.shownState;
    if (shown !== undefined) {
      this.applyTransition(shown, shown, [], 0, new Map());
    }
    this.syncCarousel();   // the strip re-measures: card size, run width, maxOffset
  }

  // ── felt + furniture ─────────────────────────────────────────────────────────

  /** Bake the whole table surface into a world-sized texture, then hand it to the
   *  felt mesh: the wood rail, the felt inlaid into it, the cloth's weave and
   *  quarter folds, and the hanging lamp. Everything rides the one texture, so all
   *  of it keystones with the surface for free. Nothing on it depends on the seats
   *  any more (the per-seat pools are gone), so it is baked once — the mesh's four
   *  corners are re-projected every frame regardless.
   *
   *  Issues.txt #3: this used to be a flat green rounded rectangle with a darker
   *  border and four hard-edged discs at 5% alpha. Every one of those is now the
   *  mockup's own treatment — a rail the cloth is *inset* into (so the table has an
   *  edge you can see it end at), a radial felt that is brightest under the lamp,
   *  a weave, and light that falls off instead of stopping. */
  private rebuildFelt(): void {
    if (this.feltTex !== undefined) return;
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

    this.paintWeave(g, inner);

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

    const tex = this.app.renderer.generateTexture({ target: g, frame: new Rectangle(0, 0, w, h), resolution: 1 });
    this.feltMesh.texture = tex;
    this.feltTex = tex;   // one bake per scene; `destroy()` releases it
    g.destroy();
  }

  /** The cloth's weave: two sets of fine diagonal hairlines, one catching light and
   *  one in shadow, clipped to the felt. Baked once with the felt, so the cost is a
   *  few hundred line ops at layout time and nothing per frame. Without it the felt
   *  is a plane of solid colour, and no amount of gradient makes that read as cloth. */
  private paintWeave(g: Graphics, r: Rect): void {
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

  /** Rebuild the furniture model for a new state: shape specs (drawn as projected
   *  quads each frame, so they keystone) plus text labels (billboarded upright),
   *  which are kept between refreshes and only re-rastered when they change. */
  private drawFurniture(state: GameState): void {
    this.shapeSpecs = [];
    this.placards = [];
    this.placardSpecs = [];
    this.furnitureLabels.begin();
    this.placardLabels.begin();
    this.rememberCommanders(state);
    this.repaint = true;
    for (const seat of seatLayouts(state)) {
      const mine = seat.player.id === state.me.playerId;
      this.shapeSpecs.push({
        rect: seat.mat,
        stroke: { width: mine ? 4 : 3, color: seatColorNumber(state, seat.player.id), alpha: mine ? 1 : 0.75 },
      });
      this.drawPiles(seat);
      this.drawNameplate(seat, state);
      this.drawPlacard(seat, state);
      this.drawHandCount(seat, state.me.playerId);
    }
    this.furnitureLabels.end();
    this.placardLabels.end();
  }

  /** Each seat's pile column (§7.2 ".zones"): a footprint quad (keystoned) under the
   *  real card stack plus a count label, so a 1-card graveyard reads apart from an
   *   18-card one. Empty zones are a faint outline (not a solid block that mimics a
   *  card); exile stays cold so "gone" never reads as "dead" (§8). */
  private drawPiles(seat: SeatLayout): void {
    const { w, h } = PILE_FOOTPRINT;
    const p = seat.player;
    const counts: Record<PileZone, number> = {
      library: p.librarySize, graveyard: p.graveyard.length,
      exile: p.exile.length, command: p.commandZone.length,
    };
    for (const zone of ['library', 'graveyard', 'exile', 'command'] as PileZone[]) {
      const a = seat.piles[zone];
      const count = counts[zone];
      const cold = zone === 'exile';
      const rect: Rect = { x: a.x - w / 2, y: a.y - h / 2, w, h };
      // An occupied pile's footprint is the *edge of the stack under the top card*
      // (the mockup's `.pile-layer`): a shade lighter than the felt, with a hairline
      // of light on it. It used to be a black rectangle, which is what a hole in a
      // table looks like — not a stack of cards. Empty stays an outline.
      if (count === 0) {
        this.shapeSpecs.push({ rect, stroke: { width: 1.5, color: cold ? 0x486070 : 0xffffff, alpha: 0.11 } });
      } else {
        this.shapeSpecs.push({
          rect,
          fill: { color: cold ? 0x1c2228 : 0x232a26, alpha: 0.95 },
          stroke: { width: 1, color: 0xffffff, alpha: 0.09 },
        });
      }

      // The command zone is always 1–2 (the commander), so a count there is noise —
      // the zone tag alone. Every other pile carries its size.
      this.furnitureLabels.put(`${p.id}:pile:${zone}`, {
        text: zone === 'command' ? PILE_LABEL[zone] : `${PILE_LABEL[zone]} ${count}`,
        style: {
          fontFamily: 'ui-monospace, monospace', fontSize: 15, letterSpacing: 1,
          fill: count === 0 ? INK_3 : INK_2, fontWeight: '600',
        },
        ax: 0.5, ay: 0, anchor: { x: a.x, y: a.y + h / 2 + 6 },
      });
    }
  }

  /** The public count of an opponent's held hand, beside their back-fan (§7.2
   *  ".held-n"). My own hand is the screen-space fan, so it carries no count here.
   *
   *  Once the fan is elided (#11) the glyph is no longer a footnote to something
   *  countable — it *is* the hand size, since the drawn backs stop at OPP_HAND_MAX
   *  and dissolve. So it steps up to the plate's own ink and weight there. */
  private drawHandCount(seat: SeatLayout, meId: Id): void {
    const p = seat.player;
    if (p.id === meId || p.handSize === 0) return;
    const elided = p.handSize > OPP_HAND_MAX;
    const side = seat.corner.left ? 1 : -1;   // the glyph sits inboard of the fan
    this.furnitureLabels.put(`${p.id}:hand`, {
      text: `${p.handSize}`,
      style: {
        fontFamily: 'ui-monospace, monospace',
        fontSize: elided ? 21 : 16,
        fill: elided ? INK : 0x8b95a0,
        fontWeight: '700',
      },
      ax: side === 1 ? 0 : 1, ay: 0.5,
      anchor: { x: seat.handFan.x + side * (opponentHandHalfWidth(p.handSize) + 10), y: seat.handFan.y },
    });
  }

  /** Fold whatever the command zones show this state into the per-seat memo, so
   *  the plate's identity line survives the commander being cast. Union, not
   *  replace: a partner pair shows up one at a time once either half is out. */
  private rememberCommanders(state: GameState): void {
    if (this.commanderMemoGame !== state.gameId) {
      this.commanderMemo.clear();
      this.commanderOwners.clear();
      this.commanderCounts.clear();
      this.commanderMemoGame = state.gameId;
    }
    for (const p of state.players) {
      const seen = this.commanderMemo.get(p.id) ?? [];
      for (const name of commanderNames(p)) if (!seen.includes(name)) seen.push(name);
      if (seen.length > 0) this.commanderMemo.set(p.id, seen);
      for (const c of p.commandZone) {
        if (c.kind !== 'commander' || this.commanderOwners.has(c.id)) continue;
        this.commanderOwners.set(c.id, p.id);
        this.commanderCounts.set(p.id, (this.commanderCounts.get(p.id) ?? 0) + 1);
      }
    }
  }

  private drawNameplate(seat: SeatLayout, state: GameState): void {
    const n = NAMEPLATE;
    const p = seat.player;
    const box = seat.nameplate;
    // §9 attack: the defending player carries the state directly — the plate turns
    // to danger while unblocked damage is coming (the chalk arrow on the felt can
    // be occluded by cards). The amount is on the placard.
    const hit = incomingUnblockedDamage(state, p.id) > 0;
    // The plate is engraved brass, so it is lit from above: a lighter band over a
    // darker one, with the seam of light at the top edge (the mockup's
    // `linear-gradient(180deg, …)` — a keystoned quad can't carry a real gradient,
    // and two bands read the same at plate size). **Your own** plate sits a stop
    // brighter with the bright-brass edge, which is how the mockup says "this seat
    // is you" without a label (#3).
    const mine = p.id === state.me.playerId;
    const face = hit ? HIT_FILL : mine ? OWN_FILL : BRASS_FILL;
    const faceLo = hit ? HIT_FILL_LO : mine ? OWN_FILL_LO : BRASS_FILL_LO;
    const plate = { x: box.x, y: box.y, w: n.w, h: n.h };
    this.shapeSpecs.push({ rect: plate, fill: { color: faceLo, alpha: 1 } });
    this.shapeSpecs.push({
      rect: { ...plate, h: n.h * 0.52 },
      fill: { color: face, alpha: 1 },
    });
    this.shapeSpecs.push({
      rect: plate,
      stroke: this.alertStroke(p.id, hit, PLATE_ALERT) ?? { width: 1.5, color: mine ? BRASS : BRASS_DIM, alpha: 1 },
    });
    const dead = isOut(p);
    // The plate reads left to right exactly as the mockup's does (§7.2 ".plate"):
    // a turn mark, then who they are over what they are playing. The turn mark's
    // gutter is reserved whether or not it is lit, so the plate does not reflow
    // every time the turn passes.
    const cy = box.y + n.h / 2;
    if (state.turn.activePlayerId === p.id) {
      // Whose turn it is, on the seat itself — the ribbon says it in words, but the
      // felt is where you are looking. A lit brass bead with the lamp's own glow.
      this.furnitureLabels.put(`${p.id}:turn`, {
        text: '●',
        style: {
          fontFamily: 'Georgia, serif', fontSize: 20, fill: dead ? 0x8a8375 : BRASS_HI,
          dropShadow: { color: BRASS, alpha: 0.9, blur: 8, distance: 0, angle: 0 },
        },
        ax: 0.5, ay: 0.5, anchor: { x: box.x + PLATE_PAD + 6, y: cy },
      });
    }
    // The name/commander column owns the rest of the plate.
    const whoX = box.x + PLATE_PAD + PLATE_MARK_GUTTER;
    const whoRoom = box.x + n.w - PLATE_PAD - whoX;
    const commander = this.commanderMemo.get(p.id)?.join(' & ');
    this.furnitureLabels.put(`${p.id}:name`, {
      text: p.name,
      style: { fontFamily: 'Georgia, serif', fontSize: 19, fill: dead ? 0x8a8375 : INK, fontWeight: '600' },
      ax: 0, ay: commander === undefined ? 0.5 : 1,
      anchor: { x: whoX, y: commander === undefined ? cy : cy + 2 },
      maxWidth: whoRoom,
    });
    if (commander !== undefined) {
      this.furnitureLabels.put(`${p.id}:commander`, {
        text: commander,
        style: {
          fontFamily: 'Georgia, serif', fontSize: 14, fontStyle: 'italic',
          fill: dead ? 0x6f6a5f : PLATE_CMDR_INK,
        },
        ax: 0, ay: 0, anchor: { x: whoX, y: cy + 5 },
        maxWidth: whoRoom,
      });
    }
    // Player counters (§6: energy, experience, …) — visible where the player is,
    // not buried in a panel (#26). Poison kills, so it is on the placard.
    this.drawSeatChips(seat, (p.counters ?? []).filter(c => !isPoison(c)).map(c => ({
      key: `counter:${c.name}`, label: `${COUNTER_ICON[c.name.toLowerCase()] ?? c.name} ${c.count}`,
    })));
  }

  /** The seat's life and what kills it — incoming damage, commander damage per
   *  commander in its owner's color (§6), poison — on a plate at the table
   *  center, so the four totals read together (E3b §6.3). Life sits at the seam
   *  end and the chips run outward from it; any that cannot fit are counted in a
   *  last `+N`. */
  private drawPlacard(seat: SeatLayout, state: GameState): void {
    const p = seat.player;
    const box = seat.placard;
    const incoming = incomingUnblockedDamage(state, p.id);
    const fill = { color: BRASS_FILL_LO, alpha: 1 };
    const seatStroke = { width: 2, color: seatColorNumber(state, p.id), alpha: 1 };
    const alert = this.alertStroke(p.id, incoming > 0, PLACARD_ALERT);
    this.placardSpecs.push({ rect: box, fill, stroke: alert ?? seatStroke });
    if (alert !== undefined) {
      // The seat's own stroke moves inside the alert, past a dark gap: a red seat in
      // danger, or a blue one targeted, has to read by weight, not by hue.
      const inset = alert.width / 2 + 1 + seatStroke.width / 2;
      const rect = { x: box.x + inset, y: box.y + inset, w: box.w - 2 * inset, h: box.h - 2 * inset };
      this.placardSpecs.push({ rect, stroke: seatStroke });
    }

    const cy = box.y + box.h / 2;
    const seamAtRight = seat.corner.left;
    // A distance from the seam end, as a table x.
    const at = (d: number): number => (seamAtRight ? box.x + box.w - d : box.x + d);
    const life = this.placardLabels.put(`${p.id}:life`, {
      text: `${p.life}`,
      style: {
        fontFamily: 'Georgia, serif', fontSize: 30, fontWeight: '700',
        fill: incoming > 0 ? DMG_INK : isOut(p) ? 0x8a8375 : BRASS_HI,
      },
      ax: seamAtRight ? 1 : 0, ay: 0.5, anchor: { x: at(PLACARD_PAD), y: cy },
    });

    // A chip is measured by putting its label; the ones not chosen are then hidden.
    const measured: (PlacardChip & { item: FurnitureLabel; w: number })[] = [];
    const put = (chip: PlacardChip) => {
      const label = this.placardLabels.put(`${p.id}:placard:${chip.key}`, {
        text: chip.label,
        style: { fontFamily: 'ui-monospace, monospace', fontSize: 16, fill: chip.ink, fontWeight: '700' },
        ax: 0.5, ay: 0.5, anchor: { x: at(PLACARD_PAD), y: cy },
      });
      const placed = { ...chip, item: label, w: Math.round(labelWidth(label.node)) + 10 };
      measured.push(placed);
      return placed;
    };
    const all = this.placardChips(p, state, incoming).map(put);
    const start = PLACARD_PAD + labelWidth(life.node) + PLACARD_LIFE_GAP;
    const fits = (chips: { w: number }[]): boolean => chips.length === 0 ||
      start + chips.reduce((sum, c) => sum + c.w, 0) + PLACARD_CHIP_GAP * (chips.length - 1) <= box.w - PLACARD_PAD;
    const more = (n: number) =>
      put({ key: `+${n}`, label: `+${n}`, urgency: 0, fill: BRASS_FILL, edge: BRASS, ink: INK });
    let chips = all;
    // Damage that can kill is hidden last: the names go first (the fill still says
    // whose commander it is), and only then whole chips, the least pressing first.
    if (!fits(chips)) {
      chips = all.map(c => (c.short === undefined ? c : put({ ...c, key: `${c.key}:short`, label: c.short })));
    }
    const kept = chips;
    const byUrgency = [...kept].sort((a, b) => a.urgency - b.urgency);
    for (let n = 1; n <= kept.length && !fits(chips); n++) {
      const dropped = byUrgency.slice(0, n);
      chips = [...kept.filter(c => !dropped.includes(c)), more(n)];
    }
    for (const c of measured) c.item.node.visible = chips.includes(c);

    let d = start;
    for (const c of chips) {
      const x = seamAtRight ? at(d + c.w) : at(d);
      this.placardSpecs.push({
        rect: { x, y: cy - PLACARD_CHIP_H / 2, w: c.w, h: PLACARD_CHIP_H },
        fill: { color: c.fill, alpha: 1 },
        ...(c.edge !== undefined && { stroke: { width: 1, color: c.edge, alpha: 1 } }),
      });
      c.item.anchor = { x: x + c.w / 2, y: cy };
      d += c.w + PLACARD_CHIP_GAP;
    }
    this.placards.push({ playerId: p.id, rect: box, life: p.life, chips: chips.map(c => c.label) });
  }

  private placardChips(p: Player, state: GameState, incoming: number): PlacardChip[] {
    const danger = { fill: DMG_FILL, edge: DMG_EDGE, ink: DMG_INK };
    const chips: PlacardChip[] = [];
    if (incoming > 0) chips.push({ key: 'incoming', label: `⚔ ${incoming}`, urgency: Infinity, ...danger });
    for (const row of commanderDamageRows(state, p, this.commanderOwners)) {
      const { ownerId } = row;
      const key = `cmdr:${row.commanderId}`;
      const amount = { key, label: `${row.amount}`, urgency: row.amount };
      if (ownerId === undefined) { chips.push({ ...amount, ...danger }); continue; }
      const fill = seatColorNumber(state, ownerId);
      const named = (this.commanderCounts.get(ownerId) ?? 0) > 1;
      chips.push({
        ...amount,
        ...(named && { label: `${row.commander.slice(0, 3)} ${row.amount}`, short: amount.label }),
        fill, ink: isPale(fill) ? PALE_CHIP_INK : INK,
      });
    }
    for (const c of p.counters ?? []) {
      if (isPoison(c)) chips.push({ key: 'poison', label: `☠ ${c.count}`, urgency: Number.MAX_VALUE, ...danger });
    }
    return chips;
  }

  /** Player counters (#26), in a strip on the *rail side* of the plate (below a
   *  near seat, above a far seat), centred under it: a strip running off the right
   *  of the plate went straight under an opponent's inboard hand fan, which hid it
   *  (reviewed 2026-07-23). Chip boxes keystone; their text billboards. */
  private drawSeatChips(seat: SeatLayout, chips_: SeatChip[]): void {
    if (chips_.length === 0) return;
    const h = 18;
    const gap = 5;
    const centerX = seat.nameplate.x + NAMEPLATE.w / 2;
    const cy = seat.bandY + seat.out * (NAMEPLATE.h / 2 + h / 2 + 2);
    // The strip is centred, so a chip's x waits on every chip's measured width.
    const chips = chips_.map(({ key, label }) => {
      const item = this.furnitureLabels.put(`${seat.player.id}:chip:${key}`, {
        text: label,
        style: { fontFamily: 'ui-monospace, monospace', fontSize: 13, fill: INK, fontWeight: '700' },
        ax: 0, ay: 0.5, anchor: { x: centerX, y: cy },
      });
      return { item, w: Math.round(labelWidth(item.node)) + 12 };
    });
    const totalW = chips.reduce((s, c) => s + c.w, 0) + gap * (chips.length - 1);
    let x = centerX - totalW / 2;
    for (const chip of chips) {
      this.shapeSpecs.push({
        rect: { x, y: cy - h / 2, w: chip.w, h },
        fill: { color: BRASS_FILL, alpha: 1 },
        stroke: { width: 1, color: BRASS, alpha: 1 },
      });
      chip.item.anchor = { x: x + 6, y: cy };
      x += chip.w + gap;
    }
  }

  /** §12 scene accessor — real actor positions + the live camera for the harness.
   *  `animating` is the director's "board caught up" signal (§6.4), or a card
   *  sliding to a new spot, which the director knows nothing about. */
  scene(): NightScene {
    const actors: SceneActor[] = [];
    for (const a of this.actors.values()) {
      const b = a.bounds();
      const screen = { left: b.left, top: b.top, width: b.width, height: b.height };
      actors.push({
        key: a.key, objectId: a.objectId, zone: a.placement.zone, ownerId: a.placement.ownerId,
        x: a.pos.x, y: a.pos.y, faceUp: a.placement.faceUp, animating: a.animating,
        screen,
      });
    }
    const view = this.director?.cameraView() ?? { kind: 'table' as const };
    const preset = this.director?.cameraPreset() ?? camera({ kind: 'table' }, this.size);
    return {
      actors,
      placards: this.placards,
      stackShown: this.stackShown,
      animating: (this.director !== undefined && !this.director.settled)
        || [...this.actors.values()].some(a => a.placement.zone === 'battlefield' && a.travelling),
      camera: {
        view: view.kind === 'table' ? 'table' : `seat:${view.seat}`,
        x: preset.x, y: preset.y, scale: preset.scale,
      },
    };
  }

  /** The stroke that takes over the edge of a player's nameplate and placard: the
   *  target ring while they are a chooseTargets candidate (§5.2 T8 — both are
   *  clickable and drag-release targets, so they must look like one; heavier once
   *  picked), else danger while they are being hit. */
  private alertStroke(playerId: Id, hit: boolean, widths: typeof PLATE_ALERT): FurnitureShape['stroke'] {
    const target = this.plateTarget(playerId);
    if (target !== undefined) return { width: target.selected ? widths.picked : widths.target, color: HL_TARGET, alpha: 1 };
    return hit ? { width: widths.danger, color: DANGER, alpha: 1 } : undefined;
  }

  /** Whether a player's plates ring as a chooseTargets candidate (§5.2),
   *  and whether the multi-pick scratch already holds them. */
  private plateTarget(playerId: Id): { selected: boolean } | undefined {
    const prompt = this.currentPrompt;
    if (prompt?.pending?.kind !== 'chooseTargets') return undefined;
    if (!prompt.pending.candidates.includes(playerId)) return undefined;
    return { selected: prompt.selected.includes(playerId) };
  }

  /** §12/§13 highlights accessor — the object ids the felt is currently ringing
   *  as clickable. On the canvas the ring is a Pixi graphic, so the harness reports
   *  it from the same affordance the ring was painted from. Modal and panel
   *  buttons are DOM and counted by the driver separately. */
  highlights(): Id[] {
    const prompt = this.currentPrompt;
    if (prompt === undefined) return [];
    const ids: Id[] = [];
    for (const a of [...this.actors.values(), ...this.carouselActors.values()]) {
      if (a.objectId === undefined || ids.includes(a.objectId)) continue;
      if (isClickable(affordanceFor(prompt, a.objectId))) ids.push(a.objectId);
    }
    // Player candidates ring on their plates (§5.2), which are furniture,
    // not actors — report them too or the no-dead-end poll reads a "Select
    // defender" ask as offering nothing.
    const pending = prompt.pending;
    if (pending?.kind === 'chooseTargets') {
      const state = this.director?.presented;
      for (const id of pending.candidates) {
        if (state?.players.some(pl => pl.id === id) === true && !ids.includes(id)) ids.push(id);
      }
    }
    return ids;
  }

  /** Safe at any point, including while `mount` is still awaiting (it stops at its
   *  next step and leaves nothing behind), and safe to call twice. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (getActiveScene() === this) setActiveScene(null);
    this.detachPointer?.();
    this.unsubResolver?.();
    this.unsubCarousel?.();
    this.effects.clear();
    this.timers = [];
    for (const a of this.actors.values()) a.destroy();
    this.actors.clear();
    for (const a of this.carouselActors.values()) a.destroy();
    this.carouselActors.clear();
    this.feltTex?.destroy(true);
    this.textures?.destroy();
    this.app?.destroy(true, { children: true });
  }
}

/** One of my own hand cards; an opponent's lie on the felt. */
function isHandCard(a: CardActor): boolean {
  return a.space === 'screen' && a.placement.zone === 'hand';
}

/** A card that reads by the preview panel: any face-up one outside my hand. */
function readsByPanel(a: CardActor): boolean {
  return a.objectId !== undefined && a.placement.faceUp && !isHandCard(a);
}

function projectShapes(target: Graphics, shapes: readonly FurnitureShape[], preset: CameraPreset): void {
  const g = target.clear();
  for (const s of shapes) {
    const { x, y, w, h } = s.rect;
    const a = worldToScreen(preset, { x, y });
    const b = worldToScreen(preset, { x: x + w, y });
    const c = worldToScreen(preset, { x: x + w, y: y + h });
    const d = worldToScreen(preset, { x, y: y + h });
    const poly = [a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y];
    if (s.fill !== undefined) g.poly(poly).fill(s.fill);
    if (s.stroke !== undefined) {
      g.poly(poly).stroke({ ...s.stroke, width: Math.max(1, s.stroke.width * preset.scale) });
    }
  }
}

/** Dead, or gone from the game: their plates go gray. */
function isOut(p: Player): boolean {
  return p.flags?.dead === true || p.flags?.left === true;
}

function isPoison(c: { name: string }): boolean {
  return c.name.toLowerCase() === 'poison';
}

/** Whether a fill is light enough to need dark ink. */
function isPale(color: number): boolean {
  return 0.299 * (color >> 16) + 0.587 * ((color >> 8) & 0xff) + 0.114 * (color & 0xff) > 160;
}

/** The centre of an on-screen bounding box (a projected actor face). */
function centreOf(b: ScreenAnchor): Point {
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
}

/** The card a carousel entry renders: the real card when the state resolves
 *  one, else a minimal text-frame stand-in carrying the candidate's label —
 *  the click answers by id either way (§4.4). */
function carouselCard(e: CarouselEntry): Card {
  return e.card ?? {
    id: e.id, name: e.label, set: '', number: '', manaValue: 0,
    types: [], subtypes: [], supertypes: [], colors: [], text: [],
  };
}

/** Whether a screen-space point falls inside a projected actor's bounding box. */
function anchorContains(b: ScreenAnchor, p: Point): boolean {
  return p.x >= b.left && p.x <= b.left + b.width && p.y >= b.top && p.y <= b.top + b.height;
}

/** The upward bow of a move's path (design §9), in the actor's own-space units
 *  (screen px for the hand, world px on the felt). A cast lifts high, a draw and a
 *  bounce arc, a resolve/land drops nearly straight — and anything bound for exile
 *  rises off the table (§9) whatever its verb (`put` covers non-battlefield exiles). */
function arcForMove(verb: Verb | undefined, space: ActorSpace, to: Zone | undefined): number {
  const base = space === 'screen' ? 120 : 90;
  if (to === 'exile') return 110;
  switch (verb) {
    case 'cast': return base;
    case 'draw': return base * 0.7;
    case 'bounce': case 'tutor': return base * 0.8;
    case 'resolve': return space === 'screen' ? 0 : 40;
    case 'play': return 30;
    default: return 0;
  }
}

/** Total power of the unblocked attackers currently aimed at `playerId` (§9
 *  attack: the defender's plate carries the threat directly). Non-numeric power
 *  ("*") counts as 0 — an understatement beats a NaN. */
function incomingUnblockedDamage(state: GameState, playerId: Id): number {
  // The groups stay in state.combat until combat ends, but by these steps the damage
  // has been dealt. The first-strike step keeps the count: the regular strike is still
  // to come, and the wire does not say which attackers have hit.
  const step = state.turn.step;
  if (step === 'COMBAT_DAMAGE' || step === 'END_COMBAT') return 0;
  let total = 0;
  for (const g of state.combat ?? []) {
    if (g.defenderId !== playerId || g.blocked) continue;
    for (const aid of g.attackerIds) {
      for (const pl of state.players) {
        const perm = pl.battlefield.find(b => b.id === aid);
        if (perm !== undefined) { total += Number(perm.power) || 0; break; }
      }
    }
  }
  return total;
}

const PHASE_LABEL: Record<Phase, string> = {
  BEGINNING: 'Beginning', PRECOMBAT_MAIN: 'Main Phase', COMBAT: 'Combat',
  POSTCOMBAT_MAIN: 'Second Main', END: 'End Step',
};

/** The banner text for a phase ribbon (design §9 `step`). */
function phaseLabel(phase: Phase, _step: Step | undefined): string {
  return PHASE_LABEL[phase] ?? String(phase);
}

// Module-level handle so the composition root's harness scene() can read the
// live table without threading the instance through React.
let activeScene: TableScene | null = null;
export function setActiveScene(s: TableScene | null): void { activeScene = s; }
export function getActiveScene(): TableScene | null { return activeScene; }
