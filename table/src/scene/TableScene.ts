// TableScene — owns the single Pixi Application, the flat scene of CardActors
// (design §6.1), the camera rig (§7.3), and the director (§6.3). T2 makes the
// table move: instead of snapping actors to a fresh layout, the scene hands each
// (state, events) step to the director, which drives it as a timed transition and
// only then advances `presented`. The scene is the director's `DirectorSink` — it
// turns a transition into actor tweens (survivors ease between layouts, new
// actors fly in from the zone their `move` event names, cards crossing the
// world↔screen seam are re-projected so they stay glued), and it runs the Pixi
// ticker that advances every tween + the interpolated camera each frame. The table
// itself, with the cards lying on it, is drawn by a WorldRenderer; the scene draws
// what is fixed to the screen.
//
// Actors live in one flat layer, never inside a zone container, so a card is one
// persistent actor across hand ↔ battlefield ↔ graveyard ↔ exile (§3, §6.1): the
// same stable key appears in the before/after layouts, so the director tweens it
// rather than destroying and recreating it. The stack's ephemeral id is adopted
// onto that stable key via `stackLink` (scene/keys.ts), unifying cast → resolve.

import { Application, Container, Graphics } from 'pixi.js';
import type { FederatedPointerEvent, Texture, TextureSource } from 'pixi.js';
import type {
  Card, GameEvent, GameState, Id, NightScene, Phase, Ping, PingTarget, SceneActor, ScryfallResolver,
  Spot, Step, Verb, Zone,
} from '@night/core';
import { snap } from '@night/core/state/grid';
import { moveInOrder, orderHand } from '@night/core/state/hand-order';
import { quickTapSources } from '@night/core/state/quicktap';
import { affordanceFor, me as myPlayer, stackObjectId } from '@night/core/state/selectors';
import { seatColor, seatColorNumber } from '@night/core/state/seat-colors';
import type { PromptStoreState } from '@night/core/stores/prompt';
import { CardActor, LUNGE_IMPACT_AT } from '../render/CardActor';
import { CardTextures, identityColor, type Tier } from '../render/textures';
import { loadManaPips } from '../render/manaPips';
import { ScreenEffects } from '../render/ScreenEffects';
import { quadBounds } from '../render/world/geometry';
import type { WorldHit, WorldRenderer } from '../render/world/WorldRenderer';
import { startApp, StartError, startWorld3D, type StartFailure } from '../render/world3d/load';
import {
  ATTACK_POINTER, CARD_H, layoutWorld, MIDDLE, OPP_HAND_SCALE, PILE_FOOTPRINT, PLACARD, seatLayouts,
  type PileZone, type SeatLayout,
} from '../layout/world';
import { spotToWorld, wholeOnBoard, worldToSpot } from '../layout/board-rect';
import { cardFacing, seatFacing, stackFacing } from '../layout/facing';
import { PLACARD_SLIDE_MS, pilePlace, slideSeats, stackSpan } from '../layout/stack-pile';
import { seatPointToWorld, worldToSeatPoint } from '../layout/seat-point';
import { handTilt, rowXOf, WORLD_HAND, worldHandPlace } from '../layout/world-hand';
import type {
  ActorPlacement, ActorSpace, PlacedActor, Point, Rect, Size, TableSpot, Transform,
} from '../layout/types';
import { camera, sameShot, type CameraView } from '../camera/camera';
import { poseOf, type CameraPose, type CameraShot } from '../camera/pose';
import { LYING, matchedPose, spriteOf, type Stance } from '../camera/stance';
import { EYE_BOUNDS } from '../render/world3d/room-bounds';
import { Director, type DirectorSink } from './Director';
import { buildFurniture, CommanderMemo, isOut } from './furniture';
import { measureLabel } from './FurnitureLabels';
import { layoutKeyed, type StackLinks } from './keys';
import { LookGesture } from './look';
import { listenForLook } from './look-input';
import { splitStack } from './mirrors';
import { canMoveCards, createMoveThrottle, isFighting, isMovable, type SpotMove } from './move-drag';
import {
  ATTACK_ARROW_GROW_MS, CAST_THRESHOLD, DRAG_HOME_MS, DRAG_SLOP_PX, DROP_CONFIRM_MS, FAN_FADE_MS, FLOAT_LINGER_MS,
  HOVER_DWELL_MS, MOVE_FALL_MS, MOVE_LIFT, PAGE_TURN_MS,
} from '../tuning';
import {
  handBandHeight, handFanAlphaAt, handSlotAt, handSlotX, layoutHandFan, layoutScreen, overSwapLine, stackAnchor, type HandFan,
} from '../layout/screen';
import {
  carouselContent, layoutCarouselStrip, stripAlphaAt,
  type BrowseZone, type CarouselContent, type CarouselEntry, type CarouselStrip,
} from '../layout/carousel';
import {
  carouselStore, offsetFor, scrollCarousel, setHandOffset, setOffset,
} from './carousel-store';
import { promptObjectIds, promptSpreadsStack, promptWantsStack, stackTargetIds } from './prompt-objects';
import {
  anchorContains, clipToWindow, highlightForAffordance, HL_CAST, HL_COMBAT, HL_SOURCE, HL_TARGET, isClickable,
  rectContains, type Projector, type ScreenAnchor,
} from './interaction';

/** Zones whose cards every seat can see, so a ping may name one by id (§10.1). */
const PUBLIC_ZONES: ReadonlySet<Zone> = new Set(['battlefield', 'stack', 'graveyard', 'exile', 'command']);

const ROOM = 0x060907;         // --void: the dark beyond the table
const DIM_ALPHA = 0.72;

/** How a permanent is held while a player moves it. */
const LIFTED: Stance = { ...LYING, height: MOVE_LIFT };
const MOVE_SQUASH = 0.6;   // how hard it lands, like a land that is played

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
const TETHER_HEAD = 13;          // px, the length of an arrowhead
const TETHER_WIDTH_MIN = 2;      // px: a thinner line is easy to miss
const POINTER_HEAD_MIN = 6;      // px, of an attacker's pointer, whose head shrinks with the table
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

/** A battlefield card in hand (the 'move' drag). */
interface CardLift {
  home: Spot;          // where it lay before the drag
  grab: Point;         // from the pointer to its center, table units at MOVE_LIFT
  relayed: boolean;    // the other seats have seen it move
  relay: ReturnType<typeof createMoveThrottle>;
}

/** The inputs `paint` reads that are cheap to compare, as of its last run. */
interface PaintedInputs {
  shot: CameraShot;
  presented: GameState | undefined;
  handFan: HandFan | undefined;
  carouselStrip: CarouselStrip | undefined;
  dragKey: string | undefined;
}

/** For the screen-space cards, whose coordinates are the screen's already. */
const SCREEN: Projector = { toScreen: p => p, scaleAt: () => 1 };

export class TableScene implements DirectorSink {
  private app!: Application;   // assigned only once init() resolves: Pixi cannot destroy an app before that
  private destroyed = false;
  private textures!: CardTextures;
  /** The faces of the cards drawn on the screen (`makeTextures`). */
  private screenTextures!: CardTextures;
  private director!: Director;
  private unsubResolver?: () => void;
  /** Draws the table and what lies on it, the cards among them. */
  private world!: WorldRenderer;
  /** The keys of the cards on the table, as they lie, bottom to top. */
  private feltOrder: readonly string[] = [];
  /** The card on the table the pointer was last reported over. */
  private worldOver: string | undefined;
  /** What each button pressed on the table went down on, and whether on a card's pip. */
  private readonly worldPresses = new Map<string, { on: string; pip: boolean }>();
  private readonly commanders = new CommanderMemo();
  /** What each placard shows, as of the last furniture refresh. */
  private placards: NightScene['placards'] = [];
  private readonly screenActors = new Container();  // the hand + the stack pile, or its mirrors
  /** The hole in those, where a card held over the 3D table is seen: they are drawn over
   *  that table, and the card must stay in front of the row it was taken from. Pixi lets only what is
   *  inside a mask be pressed, even an inverse one: its hit area is everywhere. */
  private readonly heldWindow = new Graphics({ eventMode: 'none', hitArea: { contains: () => true } });
  /** The card that hole is for, and the size of face it was drawn for; undefined while closed. */
  private heldHole: { key: string; w: number; h: number } | undefined;
  private readonly actors = new Map<string, CardActor>();
  /** On the 3D table the stack is a row at its center, and those cards are in `actors`.
   *  These are their second drawings, by the same keys: the pile at the screen's right edge.
   *  A mirror has no look of its own (`wear`), only its own picture of the face, and stands
   *  in for its card under the pointer. */
  private readonly stackMirrors = new Map<string, CardActor>();
  /** The placards make room for that row: how far each has slid, on its way between two
   *  distances. */
  private slide = { from: 0, to: 0, elapsed: PLACARD_SLIDE_MS, now: 0 };
  /** The other way round for my hand on the 3D table: the cards in `actors` are the row on
   *  the screen, and these, by the same keys, the fan at my edge of the table. A card has
   *  one while it is in the row, so the table draws no key twice. A press on it is one on its
   *  card (`listenToWorld`). */
  private readonly handMirrors = new Map<string, CardActor>();
  /** Those on the table now: not the ones scrolled out of the row. */
  private readonly fanShown = new Set<string>();
  private fanTilt = 0;
  /** How much of the fan is seen: it fades in when I first have a hand. */
  private fanFade = 0;
  private mySeat: SeatLayout | undefined;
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
  /** The lines of the combat, a like overlay, drawn from the state (`drawCombatArrows`). */
  private readonly combatArrows = new Graphics();
  /** As last drawn, for the harness. */
  private arrows: NightScene['arrows'] = [];
  /** How long the arrow of each attacker just declared has been growing (ms). */
  private readonly growing = new Map<Id, number>();
  private stackLinks: StackLinks = new Map();
  private topStackKey: string | undefined;
  // The live pointer-to-target chalk line (prompts-on-the-table §4.2): redrawn
  // every frame while a point-mode drag is moved, from the subject's projected
  // centre to the pointer. Same screen-space overlay slot as the stack tethers.
  private readonly dragLine = new Graphics();
  // §9 effects on the screen as a whole; the ones on the table are the renderer's.
  private readonly screenEffects = new ScreenEffects();
  // Delayed one-shots (landing squash/dust fire on arrival, not takeoff): advanced
  // in the frame loop, re-resolving actors by id so a replaced actor is a no-op.
  private timers: { left: number; fn: () => void }[] = [];
  private reducedMotion = false;
  /** The held right button, W A S D and the wheel, flying the 3D table's camera. */
  private readonly look = new LookGesture();
  /** What the last `paint` drew from, so `frame` can skip a still table. */
  private painted: PaintedInputs | undefined;
  /** Raised by a change `needsPaint` can't see by comparing (dimming, the pile). */
  private repaint = true;

  // ── interaction (T3) ─────────────────────────────────────────────────────────
  /** The pending prompt + selection scratch, so the scene can derive board
   *  affordances (§7) exactly as the DOM CardView does. */
  private currentPrompt: PromptStoreState | undefined;
  private lastPromptId: number | undefined;
  /** The card that now has the highlight of one about to be cast. */
  private castingKey: string | undefined;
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
  /** A look has ended, and the row has not yet been asked for a card under the pointer. */
  private lookEnded = false;
  private altHeld = false;
  /** Any mouse button is down. */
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
   *     goes. `lift` is set once it moves, and it is off the felt from then on.
   *  A hand card held over another slot of the hand ('cast' or 'sort') has the
   *  order it would make in `handOrder`, and the hand shows it. `fanOffset` is how
   *  far the hand was scrolled at the press. On the 3D table a 'cast' or 'sort' card is
   *  held as a card of the table above the hand's band (`takeUp`): `at` is the screen
   *  point it was last held at, and `scale` a commander's as a sprite. `fan`: it was
   *  pressed in the fan there, and is only ever cast. */
  private drag?: {
    mode: 'cast' | 'point' | 'move' | 'sort'; color: number;
    key: string; objectId: Id; startX: number; startY: number; moved: boolean; fanOffset: number;
    lift?: CardLift;
    handOrder?: Id[];
    attacking?: boolean;   // a 'point' drag from a creature I am declaring as an attacker
    at?: Point;
    scale?: number;
    fan?: boolean;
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
  /** The key of the card a live press went down on, whether or not it armed a drag.
   *  Quick Tap swallows the tap of a press that began before it. */
  private press?: string;
  /** True while the pending prompt targets a stack item (counter/copy/redirect):
   *  the pile un-fans into a clickable row so buried candidates are reachable (§7 T4). */
  private spreadStack = false;
  /** The player tucked the pile away (settings.stackHidden). */
  private stackHidden = false;
  /** Whether the pile is on screen: not hidden, or a prompt asks for a choice on
   *  it. Hidden, its cards still exist, laid out past the right edge. The one lying on
   *  the 3D table is always there. */
  private stackShown = true;
  /** Where the battlefield cards lie (protocol §10.2); every layout reads it. */
  private spots: Readonly<Record<Id, Spot>> = {};
  /** Where cards I moved are, ahead of `spots`: the one being dragged, in the air wherever
   *  the pointer has it, and any dropped one until the bridge confirms it. */
  private readonly held = new Map<Id, TableSpot>();
  /** The spots cards I move will lie at, outlined on the felt until each has landed. */
  private readonly ghosts = new Map<Id, Spot>();
  /** Cards other players are moving, and how long each stays up with no more word of it (ms). */
  private readonly floats = new Map<Id, number>();
  /** The keys of the permanents that are lifted, or have not landed yet. */
  private readonly airborne = new Set<string>();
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
  /** Open the inspect sheet on a card: right-clicked, or clicked on its counters' pip. */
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
  onCameraView?: (view: CameraView, following: boolean, free: boolean) => void;
  private lastCamSig = '';

  /** Starts the table in `parent`. It never rejects: a table that can't start warns once,
   *  takes itself down and gives the cause. One destroyed meanwhile has nothing to tell. */
  async mount(parent: HTMLElement, resolver: ScryfallResolver): Promise<{ ok: true } | { ok: false; cause: StartFailure }> {
    let cause: StartFailure | undefined;
    try {
      cause = await this.start(parent, resolver);
    } catch (err) {
      cause = err instanceof StartError ? err.failure : 'start';
      if (!this.destroyed) console.warn('[3d] could not start the table', err);
    }
    if (cause === undefined || this.destroyed) return { ok: true };
    // Half made, it may not all come apart: the cause is what to tell.
    try { this.destroy(); } catch { /* the canvas and the ticker are gone all the same */ }
    return { ok: false, cause };
  }

  /** The cause is given when the world's start failed, which has warned of it by then;
   *  any other failure is thrown. */
  private async start(parent: HTMLElement, resolver: ScryfallResolver): Promise<StartFailure | undefined> {
    const app = await startApp({
      background: ROOM, antialias: true, resizeTo: parent,
      // Capped at 2×: a denser or zoomed-in display reports more, and the fill cost grows
      // with the square of it for a difference no one sees at arm's length.
      resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: true,
    });
    // Closed while the renderer was starting: destroy() had no app to release yet.
    if (this.destroyed) { app.destroy(true, { children: true }); return undefined; }
    this.app = app;
    parent.appendChild(this.app.canvas);
    const world = await startWorld3D(app.renderer, () => this.destroyed, undefined, () => this.look.held);
    if (this.destroyed) { if (!('failed' in world)) world.destroy(); return undefined; }
    if ('failed' in world) return world.failed;
    this.world = world;
    this.makeTextures(resolver);
    // A card's art resolves (store) then decodes (onArtReady), both after first
    // paint — swap it onto the live actors when either fires (§10 image fallback).
    this.unsubResolver = resolver.store.subscribe(() => this.refreshAllTextures());
    // Face-down cards (the library stack, opponents' hand fans, morphs) show the
    // real card back (§7.2): preload it so `faceDown()` returns the art from first
    // paint rather than the procedural back that would pop a frame later.
    await this.textures.loadCardBack();
    if (this.destroyed) return undefined;   // destroy() already released everything above
    // Mana pips on the felt (stack/ability panels, card faces) draw from the same
    // bundled SVGs as the DOM chrome — rasterize them once before first paint so
    // "{G}"/"{W/U}"/"{T}" read as real symbols, not the procedural fallback discs.
    await loadManaPips();
    if (this.destroyed) return undefined;

    this.stackTethers.eventMode = 'none';   // arrows never eat a click
    this.combatArrows.eventMode = 'none';
    this.dragLine.eventMode = 'none';
    // Tethers sit above the felt/world actors (so an arrowhead lands visibly on a
    // target permanent) but below the screen cards (so the pile stays readable and
    // the arrow reads as emerging from beneath the top card).
    // They are over a card held above the table too, as its glow is under the hand's row;
    // damage numbers are over it as well, with the world's other flat effects.
    // The carousel fan reads above the hand/stack (it is the active surface when
    // open) but below the fixed screen effects (vignette, ribbon).
    this.app.stage.addChild(this.world.view, this.combatArrows, this.stackTethers, this.dragLine, this.screenActors,
      this.heldWindow, this.carouselLayer, this.carouselMask, this.screenEffects.view);
    this.carouselMask.eventMode = 'none';
    this.carouselLayer.mask = this.carouselMask;
    this.updateCarouselMask();

    this.listenToWorld();

    const reducedMotion = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    this.reducedMotion = reducedMotion;
    this.director = new Director(this, {
      viewport: this.size, reducedMotion, facing: seat => this.facingOfSeat(seat),
    });
    this.app.ticker.add(t => {
      this.tick(t.deltaMS);
      this.app.canvas.classList.toggle('looking', this.look.active);
    });

    // Track the pointer in the renderer's own (screen) coords — the space card bounds
    // are reported in — so the per-frame hover backstop can hit-test against it.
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
    // A lifted pen or finger has no position: forget it, so the per-frame hover authority
    // can never hold a lift or preview over the spot it left.
    const onUp = (e: PointerEvent): void => {
      this.buttonHeld = false;
      this.endDrag(e);
      this.press = undefined;
      if (e.pointerType !== 'mouse') this.pointer = undefined;
    };
    const onCancel = (): void => { this.buttonHeld = false; this.interrupt(); };
    // The canvas never shows the browser's context menu: right-click inspects a
    // card (rightclick on the actor).
    const onContextMenu = (e: Event): void => e.preventDefault();
    // Wheel scrolls the open carousel, or the hand fan under the pointer (§4.4, #8);
    // Alt+wheel zooms a card. Otherwise it moves the camera.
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
    const stopLook = listenForLook(canvas, window, {   // after ours, which say where the pointer is
      lookDown: (e, p) => this.lookDown(e, p),
      lookMove: (e, p) => this.lookMove(e, p),
      endLook: () => this.endLook(),
    });
    this.detachPointer = () => {
      stopLook();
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
    return undefined;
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
   *  every other card is left alone, and so is one I am dragging. 'live' and 'final' mark a
   *  move of mine coming back. Only the drop I am waiting on settles a dropped card, not a
   *  live move or an earlier drop; anyone else's word on it does. 'theirs' is a card another
   *  player is moving: it floats, until it has a new spot in any other way. */
  setSpots(spots: Readonly<Record<Id, Spot>>, durationMs: number, move?: SpotMove): void {
    const dragged = this.drag?.lift !== undefined ? this.drag.objectId : undefined;
    for (const [id, { u, v }] of this.held) {
      const now = spots[id];
      if (id === dragged || move === 'live' || now === this.spots[id]) continue;
      if (move === 'final' && (now?.u !== u || now.v !== v)) continue;
      this.held.delete(id);
    }
    if (move === 'theirs') {
      for (const id of Object.keys(spots)) if (spots[id] !== this.spots[id]) this.floats.set(id, FLOAT_LINGER_MS);
    } else {
      for (const id of this.floats.keys()) if (spots[id] !== this.spots[id]) this.floats.delete(id);
    }
    this.spots = spots;
    this.relayBoard(durationMs);
  }

  /** The spots to lay the table out by. */
  private tableSpots(): Readonly<Record<Id, TableSpot>> {
    if (this.held.size === 0 && this.floats.size === 0) return this.spots;
    const spots: Record<Id, TableSpot> = { ...this.spots };
    for (const id of this.floats.keys()) if (spots[id] !== undefined) spots[id] = { ...spots[id], stance: LIFTED };
    return Object.assign(spots, Object.fromEntries(this.held));
  }

  /** Send each permanent to where it is now. One that comes down falls, however long the
   *  others take. */
  private relayBoard(durationMs: number): void {
    if (this.shownState === undefined) return;
    for (const { key, placement: p } of layoutWorld(this.shownState, this.tableSpots())) {
      const actor = this.actors.get(key);
      if (actor === undefined || p.zone !== 'battlefield') continue;
      const from = heightOf(actor.placement), to = heightOf(p);
      if (actor.placement.x === p.x && actor.placement.y === p.y && from === to) continue;
      if (from > 0 || to > 0) this.airborne.add(key);
      const falls = this.airborne.has(key) && to < actor.stanceNow.height;
      actor.animateTo(p, this.reducedMotion ? 0 : falls ? MOVE_FALL_MS : durationMs);
    }
  }

  /** Bring down the cards of other players that nothing more is heard of. */
  private lowerFloats(dtMs: number): void {
    const { size } = this.floats;
    for (const [id, left] of this.floats) {
      if (left > dtMs) this.floats.set(id, left - dtMs);
      else this.floats.delete(id);
    }
    if (this.floats.size < size) this.relayBoard(MOVE_FALL_MS);
  }

  /** Note which permanents have come down since the last frame. */
  private landCards(): void {
    for (const key of this.airborne) {
      const actor = this.actors.get(key);
      const onBoard = actor?.placement.zone === 'battlefield';
      if (onBoard && (heightOf(actor.placement) > 0 || actor.stanceNow.height > 0)) continue;
      this.airborne.delete(key);
      if (onBoard && !this.reducedMotion) actor.land(MOVE_SQUASH);
    }
    const { size } = this.ghosts;
    for (const id of this.ghosts.keys()) if (!this.airborne.has(id)) this.ghosts.delete(id);
    if (this.ghosts.size < size) this.drawFurniture(this.shownState!);
  }

  /** Outline the spot a card I move will lie at; without one, no longer. */
  private setGhost(id: Id, spot: Spot | undefined): void {
    const was = this.ghosts.get(id);
    if (was?.seat === spot?.seat && was?.u === spot?.u && was?.v === spot?.v) return;
    if (spot === undefined) this.ghosts.delete(id);
    else this.ghosts.set(id, spot);
    this.drawFurniture(this.shownState!);
  }

  // ── DirectorSink: one timed transition into `to` (§6.3) ──────────────────────

  applyTransition(
    to: GameState,
    from: GameState | undefined,
    events: readonly GameEvent[],
    duration: number,
    links: StackLinks,
  ): void {
    // Or a key or the button still down would take the free camera in the new game at once.
    if (from !== undefined && from.gameId !== to.gameId) this.look.spend();
    this.shownState = to;
    this.repaint = true;   // the combat's arrows
    this.updateStackPile();   // before the layout and the camera preset, which read it
    const size = this.size;
    this.handFan = layoutHandFan(to.me.hand.length, this.handOffsetNow(), size, this.rightInset);
    const keyed = layoutKeyed(to, this.tableSpots(), size, links, this.rightInset, this.spreadStack,
      this.handFan.offset, this.shownHandOrder(), this.stackShown);
    const seats = seatLayouts(to);
    const shot = this.director.cameraShot();              // §6.2: camera at start
    this.world.setCamera(shot, size);
    this.fanTilt = handTilt(this.poseNow(shot));
    this.mySeat = seats.find(s => s.player.id === to.me.playerId);
    const { primary: placed, mirrors } = splitStack(keyed);
    const held = this.heldThrough(placed, shot);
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
    // actor key of the top-of-stack item (matched by its object id, which
    // adoption leaves untouched on the placed stack actor).
    this.stackLinks = links;
    this.topStackKey = undefined;
    const topItem = to.stack[to.stack.length - 1];
    if (topItem !== undefined) {
      for (const [key, pp] of placed) {
        if (pp.placement.zone === 'stack' && pp.objectId === stackObjectId(topItem)) { this.topStackKey = key; break; }
      }
    }

    const focusedId = this.focusedPlayerId(to);
    const live = new Set<string>();
    const shownTaps = new Set<Id>();   // confirmed here, but already drawn as tapped
    const onFelt: string[] = [];

    for (const [key, p] of placed) {
      live.add(key);
      const mv = p.objectId !== undefined ? moveByObj.get(p.objectId) : undefined;
      let entry: { from: Zone; to: Zone; verb: Verb } | undefined =
        mv !== undefined ? { from: mv.from, to: mv.to, verb: mv.verb } : undefined;
      let actor = this.actors.get(key);
      const waiting = actor !== undefined && inPile(actor.placement);   // on the stack already
      if (actor !== undefined && key === held) {
        this.refreshTexture(actor, p, actor.space);
        actor.hold({ ...p.placement, layer: 3 });
        this.pinHeld(actor, shot);
        if (p.space === 'world') onFelt.push(key);
        continue;
      }
      let cameFrom: Transform & { stance: Stance } | undefined;   // on the table, for the hand's fan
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
        this.moveToSpace(actor, p.space);
        // Fly in from the zone the move names, else appear at the target.
        const origin = duration > 0 ? this.entryOrigin(p, entry?.from, to) : undefined;
        if (origin === undefined) {
          actor.seedCurrent(this.transformOf(p), facingOf(p, to, seats), p.placement.stance);
        } else {
          actor.seedCurrent(origin, p.space === 'world' ? this.ownFacing(p.placement.ownerId, to) : 0);
          const onTable = p.space === 'screen' ? this.entryOrigin({ ...p, space: 'world' }, entry?.from, to) : undefined;
          if (onTable !== undefined) cameFrom = { ...onTable, scale: WORLD_HAND.scale, stance: LYING };
        }
      } else {
        if (actor.space !== p.space) actor.settleHover();
        this.refreshTexture(actor, p);
        if (actor.space !== p.space) {
          if (actor.space === 'world') {
            cameFrom = { ...actor.pos, rotation: actor.yawNow, scale: actor.scaleNow, stance: actor.stanceNow };
          }
          if (duration > 0) this.reproject(actor, p);   // keep it glued across the seam
          this.moveToSpace(actor, p.space);
        }
      }
      // z in layout order
      if (p.space === 'world') onFelt.push(key);
      else this.screenActors.addChild(actor.view);
      if (p.placement.tapped === true && actor.confirmPendingTap() && p.objectId !== undefined) {
        shownTaps.add(p.objectId);
      }
      const inTheAir = isHeld(actor);   // it may turn over on the way down
      if (duration > 0) {
        actor.animateTo(p.placement, duration, arcForMove(entry?.verb, p.space, entry?.to));
      } else {
        actor.snapTo(p.placement);
      }
      actor.alpha = this.dimAlpha(p.space, p.placement, focusedId);
      // An item on the stack keeps the facing it arrived with, whatever becomes of its source.
      if (!waiting || !inPile(p.placement)) actor.facing = facingOf(p, to, seats);
      actor.back = inPile(p.placement) || inTheAir ? this.textures.faceDown() : undefined;
      const mirrored = mirrors.get(key);
      if (mirrored !== undefined) this.placeMirror(actor, mirrored, duration);
      if (this.inRow(actor)) this.placeInFan(actor, duration, cameFrom);
    }
    this.orderFelt(onFelt);

    for (const [key, actor] of this.actors) {
      if (live.has(key)) continue;
      if (actor.space === 'world') this.takeOffTable(key);
      actor.destroy();
      this.actors.delete(key);
    }
    for (const [key, mirror] of this.stackMirrors) {
      if (mirrors.has(key)) continue;
      mirror.destroy();   // the card itself is what flies
      this.stackMirrors.delete(key);
    }
    this.tidyFan();

    // Keep a hovered hand card raised to the front through the transition — the
    // placement loop just re-appended every actor in natural fan order.
    if (this.hoveredKey !== undefined) {
      const hv = this.actors.get(this.hoveredKey);
      if (hv !== undefined && hv.space === 'screen') this.screenActors.addChild(hv.view);
    }
    if (this.drag?.lift !== undefined) this.raiseOnFelt(this.drag.key);   // likewise the card being moved
    const heldCard = this.drag?.moved === true ? this.actors.get(this.drag.key) : undefined;
    if (heldCard?.space === 'screen' && isHandCard(heldCard)) this.screenActors.addChild(heldCard.view);

    this.slidePlacards(0);
    this.drawFurniture(to);
    this.syncPendingTaps();
    this.refreshAffordances();   // newly-created actors need their §7 highlights
    this.syncCarousel();         // browse contents live-update; prompt fans re-lay
    this.syncCameraFocus();      // §14: widen for a cross-board stack target, no prompt needed
    this.announcePhase(events);  // outside the juice gate on purpose — see below
    if (duration > 0 && !this.reducedMotion) {
      this.playHiddenArrivals(hiddenIn, flewIn, to, duration);
      this.playJuice(to, events.filter(e => e.k !== 'tap' || !shownTaps.has(e.objectId)), duration);
    }
    this.paint(shot);            // place everything now, so nothing flashes unplaced
    this.world.frame(0);
  }

  /** Send a stack card's mirror to its place on the screen. A new one slides in from where
   *  the hidden pile waits. */
  private placeMirror(actor: CardActor, { objectId, placement }: PlacedActor, duration: number): void {
    const face = this.faceNow(actor, 'screen');
    let mirror = this.stackMirrors.get(actor.key);
    if (mirror === undefined) {
      mirror = new CardActor(actor.key, objectId, face);
      mirror.space = 'screen';
      this.listenTo(mirror, false, () => this.actors.get(actor.key));
      mirror.seedCurrent({
        ...stackAnchor(this.size, this.rightInset, false), rotation: placement.rotation, scale: placement.scale,
      });
      this.stackMirrors.set(actor.key, mirror);
    }
    mirror.setTexture(face);
    this.screenActors.addChild(mirror.view);   // z in layout order
    mirror.animateTo(placement, duration);
  }

  /** Where a card belongs now: its placement, without the pointer's hold. */
  private homeOf(actor: CardActor): ActorPlacement {
    return isHeld(actor) ? { ...actor.placement, layer: 0 } : actor.placement;
  }

  // ── my hand on the 3D table ──────────────────────────────────────────────────

  /** One of my hand's cards, in the row on the screen, with a second drawing on the table. */
  private inRow(actor: CardActor): boolean {
    return actor.space === 'screen' && isHandCard(actor);
  }

  /** Where a card of the row belongs in the fan: by its place in the row, not by where it is
   *  while it is lifted, dragged or on its way. */
  private fanPlace({ placement }: CardActor): ActorPlacement {
    return {
      ...placement, layer: 2,
      ...worldHandPlace(placement, this.handFan!, this.size, this.mySeat!, this.fanTilt),
    };
  }

  /** Send its card in the fan to its place. A new one comes from `from`, or is there at once. */
  private placeInFan(actor: CardActor, durationMs: number, from?: Transform & { stance: Stance }): void {
    const place = this.fanPlace(actor);
    const face = this.faceNow(actor, 'world');
    let mirror = this.handMirrors.get(actor.key);
    if (mirror === undefined) {
      mirror = new CardActor(actor.key, actor.objectId, face);
      this.handMirrors.set(actor.key, mirror);
      if (from === undefined) durationMs = 0;
      else mirror.seedCurrent(from, 0, from.stance);
    }
    mirror.setTexture(face);
    mirror.back = this.textures.faceDown();
    mirror.animateTo(place, durationMs);
  }

  /** Bring the fan in step with the row, whose cards have been sent to new places. */
  private relayFan(durationMs: number): void {
    if (this.mySeat === undefined) return;
    for (const actor of this.actors.values()) {
      if (!this.inRow(actor)) continue;
      const to = this.fanPlace(actor);
      const was = this.handMirrors.get(actor.key)?.placement;
      if (was?.x !== to.x || was.y !== to.y) this.placeInFan(actor, this.reducedMotion ? 0 : durationMs);
    }
    this.tidyFan();
  }

  /** Take the cards out that have left the row, and lay the others over each other in its
   *  order. */
  private tidyFan(): void {
    for (const [key, mirror] of this.handMirrors) {
      const actor = this.actors.get(key);
      if (actor !== undefined && this.inRow(actor)) continue;
      mirror.destroy();
      this.handMirrors.delete(key);
      this.fanShown.delete(key);
      if (actor === undefined) this.takeOffTable(key);   // else the card itself is there now
    }
    if (this.handMirrors.size === 0) return;
    const fan = [...this.handMirrors].sort(([, a], [, b]) => a.placement.x - b.placement.x).map(([key]) => key);
    const order = [...this.feltOrder.filter(key => !this.handMirrors.has(key)), ...fan];
    if (order.some((key, i) => key !== this.feltOrder[i])) this.orderFelt(order);
  }

  /** Tilt the fan with the camera. */
  private tiltFan(shot: CameraShot): void {
    const tilt = handTilt(this.poseNow(shot));
    if (tilt === this.fanTilt) return;
    this.fanTilt = tilt;
    for (const [key, mirror] of this.handMirrors) mirror.follow(this.fanPlace(this.actors.get(key)!));
  }

  /** The fan looks like the row, and has the same cards: one scrolled out of the row is not
   *  on the table either, so nothing there can be pressed. */
  private paintFan(): void {
    let added = false;
    for (const [key, mirror] of this.handMirrors) {
      const actor = this.actors.get(key)!;
      mirror.wear(actor, mirror.faceTexture);
      const inReach = handFanAlphaAt(this.handFan!, rowXOf(mirror.pos.x, actor.placement.scale, this.handFan!, this.mySeat!));
      mirror.alpha = inReach * this.fanFade;
      const pose = mirror.takePose();
      if (inReach > CAROUSEL_LIVE_ALPHA && this.fanFade > 0) {
        this.world.putCard(key, pose);
        added ||= !this.fanShown.has(key);
        this.fanShown.add(key);
      } else if (this.fanShown.delete(key)) {
        this.takeOffTable(key);
      }
    }
    if (added) this.world.setCardOrder(this.feltOrder);   // a card back on the table has lost its place
  }

  /** How much of the fan should be: all of it at every view, once I have a seat and a hand. */
  private fanFadeTarget(): number {
    return this.mySeat !== undefined && (this.shownState?.me.hand.length ?? 0) > 0 ? 1 : 0;
  }

  private fadeFan(dtMs: number): void {
    const target = this.fanFadeTarget();
    if (this.fanFade === target) return;
    this.repaint = true;
    const step = this.reducedMotion ? 1 : dtMs / FAN_FADE_MS;
    this.fanFade = target === 0 ? Math.max(0, this.fanFade - step) : Math.min(1, this.fanFade + step);
  }

  /** How far the placards should be from their places: half as far as the row of the stack is
   *  wide, so that it has half of their gap free on either side. */
  private slideTarget(): number {
    return stackSpan(this.shownState?.stack.length ?? 0) / 2;
  }

  /** Bring them nearer to it, from wherever they are. Returns whether they moved. */
  private slidePlacards(dtMs: number): boolean {
    const { slide } = this;
    const before = slide.now;
    const target = this.slideTarget();
    if (target !== slide.to) Object.assign(slide, { from: slide.now, to: target, elapsed: 0 });
    slide.elapsed = this.reducedMotion ? PLACARD_SLIDE_MS : Math.min(PLACARD_SLIDE_MS, slide.elapsed + dtMs);
    const t = slide.elapsed / PLACARD_SLIDE_MS;
    // Slow to start, so that a stack which fills again at once hardly moves them.
    slide.now = slide.from + (slide.to - slide.from) * t * t * (3 - 2 * t);
    return slide.now !== before;
  }

  /** The seats with each placard where it is now. Whatever draws, hits, points at or
   *  reports a placard reads this. */
  private seatsNow(state: GameState): SeatLayout[] {
    return slideSeats(seatLayouts(state), this.slide.now);
  }

  frame(dtMs: number, shot: CameraShot): void {
    for (const a of this.actors.values()) a.update(dtMs);
    for (const a of this.stackMirrors.values()) a.update(dtMs);
    for (const a of this.handMirrors.values()) a.update(dtMs);
    for (const a of this.carouselActors.values()) a.update(dtMs);
    this.tiltFan(shot);
    this.fadeFan(dtMs);
    if (this.slidePlacards(dtMs)) {
      this.drawFurniture(this.shownState!);
      this.repaint = true;   // the arrows
    }
    this.lowerFloats(dtMs);
    this.updateDrag(shot);   // the drag pin wins over any tween this frame (§9 drag-to-cast)
    this.landCards();
    if (this.castingNow() !== this.castingKey) this.refreshAffordances();
    this.openHeldWindow(shot);
    this.advanceTimers(dtMs);
    this.growArrows(dtMs);
    this.world.setCamera(shot, this.size);
    this.world.frame(dtMs);
    this.screenEffects.update(dtMs);
    const shake = this.screenEffects.shakeOffset();
    this.app.stage.position.set(shake.x, shake.y);
    if (this.needsPaint(shot)) this.paint(shot);
    this.verifyHover(dtMs);   // the scene's hover authority — never let a preview stick (§10)
    // Re-dim only when the focused seat actually changed (a manual camera move
    // has no state transition to re-apply §7.3 dimming, so do it here).
    const key = this.cameraViewKey();
    if (key !== this.lastViewKey) { this.lastViewKey = key; this.redim(); }
    this.emitCameraView(key);
  }

  /** Whether `paint` would draw anything different from last time. A still table must
   *  not reach it at all: re-filling a Graphics makes Pixi rebuild its draw list even
   *  when the shapes come out identical. Anything new that `paint` reads has to be
   *  accounted for here. */
  private needsPaint(shot: CameraShot): boolean {
    const last = this.painted;
    if (this.repaint || last === undefined || !sameShot(last.shot, shot)) return true;
    if (last.presented !== this.director.presented) return true;          // the stack tethers
    if (last.handFan !== this.handFan || last.carouselStrip !== this.carouselStrip) return true;
    if (last.dragKey !== this.drag?.key || this.drag?.moved === true) return true;
    for (const a of this.actors.values()) if (a.needsRender) return true;
    for (const a of this.stackMirrors.values()) if (a.needsRender) return true;
    for (const a of this.handMirrors.values()) if (a.needsRender) return true;
    for (const a of this.carouselActors.values()) if (a.needsRender) return true;
    return false;
  }

  /** Draw every card where it is now, and the lines that end on them. The world
   *  renderer's camera is already at `shot`; the felt, the furniture and the effects
   *  are its own to redraw (`frame`). */
  private paint(shot: CameraShot): void {
    this.repaint = false;
    this.painted = {
      shot, presented: this.director.presented, handFan: this.handFan,
      carouselStrip: this.carouselStrip, dragKey: this.drag?.key,
    };
    this.fadeHandEnds();
    for (const a of this.actors.values()) {
      if (a.space === 'screen') a.render(SCREEN);
      else this.world.putCard(a.key, a.takePose());
    }
    for (const [key, mirror] of this.stackMirrors) {
      mirror.wear(this.actors.get(key)!, mirror.faceTexture);
      mirror.render(SCREEN);
    }
    this.paintFan();
    this.paintCarousel();
    this.drawCombatArrows();
    this.drawStackTethers();   // arrows read the cards' fresh projected bounds
    this.drawDragLine();       // the §4.2 chalk line tracks the same fresh bounds
  }

  /** Dissolve the hand fan's ends (#8), the same treatment the carousel strip's
   *  ends get. The alpha comes from each card's *live* x, not its placement, so a
   *  card scrolling in from beyond the run fades up as it travels rather than
   *  arriving already lit. A card faded past legibility also stops taking clicks and
   *  drags — it is outside the reading window. The card being dragged is exempt: it
   *  is pinned under the pointer, wherever that is, and must stay solid. */
  private fadeHandEnds(): void {
    const fan = this.handFan;
    if (fan === undefined) return;
    const dragKey = this.drag?.key;
    for (const a of this.actors.values()) {
      if (a.space !== 'screen' || a.placement.zone !== 'hand') continue;
      if (a.key === dragKey) { a.alpha = 1; a.view.eventMode = 'static'; continue; }
      const alpha = handFanAlphaAt(fan, a.pos.x);
      a.alpha = alpha;
      const mode = alpha > CAROUSEL_LIVE_ALPHA ? 'static' : 'none';
      if (a.view.eventMode !== mode) a.view.eventMode = mode;
    }
  }

  /** Paint the strip and dissolve its ends (#8 amendment). The alpha comes from
   *  each card's *live* x, not its placement, so a card sliding in from beyond the
   *  window fades up as it travels rather than arriving already lit. A card faded
   *  past legibility also stops taking clicks — it is outside the reading window,
   *  and a ghost that answers a prompt is worse than one you can't see. */
  private paintCarousel(): void {
    const strip = this.carouselStrip;
    for (const a of this.carouselActors.values()) {
      if (strip !== undefined) {
        const alpha = stripAlphaAt(strip, a.pos.x);
        a.alpha = alpha;
        const mode = alpha > CAROUSEL_LIVE_ALPHA ? 'static' : 'none';
        if (a.view.eventMode !== mode) a.view.eventMode = mode;
      }
      a.render(SCREEN);
    }
  }

  private cameraViewKey(): string {
    const v = this.director.cameraView();
    return v.kind === 'table' ? 'table' : `seat:${v.seat}`;
  }

  /** Push the live camera view + follow-state to the chrome when either changes
   *  (deduped on a combined signature — the frame loop runs every tick). */
  private emitCameraView(viewKey: string): void {
    const following = this.director.isFollowing();
    const free = this.director.isFree();
    const sig = `${viewKey}|${following}|${free}`;
    if (sig === this.lastCamSig) return;
    this.lastCamSig = sig;
    this.onCameraView?.(this.director.cameraView(), following, free);
  }

  // ── §9 animation catalogue: events → juice ───────────────────────────────────

  /** Raise the phase ribbon for this transition (design §9 `step`).
   *
   *  Deliberately *not* part of `playJuice`: juice only plays for an animated step,
   *  but the director snaps at duration 0 whenever it catches up on a backlog
   *  (§6.3) or flushes for a fresh prompt (§6.4) — and getting priority in your
   *  precombat main is exactly a flush, so that banner was the one most reliably
   *  swallowed. The ribbon is an announcement, not motion, so it survives the cut.
   *  ScreenEffects coalesces, so a burst of phases in one tick shows only the newest. */
  private announcePhase(events: readonly GameEvent[]): void {
    if (this.reducedMotion) return;
    for (const e of events) {
      if (e.k === 'step' && e.phase !== undefined) {
        this.screenEffects.phaseRibbon(phaseLabel(e.phase, e.step), this.size, this.rightInset);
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
          this.world.effects.flyIn(
            this.textures.faceDown(), from, seat.handFan, OPP_HAND_SCALE, flight, seatFacing(seat)));
      }
    }
  }

  /** Turn the advisory §7.1 events for this transition into motion + particles
   *  (design §9). Only called for an animated step (duration > 0, motion enabled) —
   *  a snap/first-paint/reduced-motion cut plays no juice, matching the director's
   *  "dropping animation is always legal". Card-attached juice (glow/flash/tip)
   *  rides the actor so it follows the card mid-flight; landing effects are delayed
   *  to arrival; particles are spawned into the effects layer at world anchors. */
  private playJuice(to: GameState, events: readonly GameEvent[], duration: number): void {
    const me = to.me?.playerId;
    let untapIdx = 0;
    for (const e of events) {
      switch (e.k) {
        case 'move': this.moveJuice(e, duration); break;
        case 'tap': {
          const actor = this.actorByObject(e.objectId);
          actor?.overshoot(0.14);
          if (e.forMana === true) {
            const from = this.worldPointOf(e.objectId);
            const pool = this.seatPoint(actor?.placement.ownerId, to);
            if (from !== undefined && pool !== undefined) {
              this.world.effects.manaPip(from, pool, actor?.card !== undefined ? identityColor(actor.card) : 0xffe6ad);
            }
          }
          break;
        }
        case 'untap': {
          const id = e.objectId;
          this.after(untapIdx++ * 45, () => this.actorByObject(id)?.overshoot(-0.14));   // ripple (§9)
          break;
        }
        case 'attack':
          for (const id of e.attackerIds) this.growing.set(id, 0);
          break;
        case 'block': {
          // The pair rims to a common colour (§9) while the layout slides the
          // blocker out to face its attacker across the gap.
          this.actorByObject(e.attackerId, 'battlefield')?.sparkGlow(HL_COMBAT, duration + 300);
          for (const bid of e.blockerIds) {
            this.actorByObject(bid, 'battlefield')?.sparkGlow(HL_COMBAT, duration + 300);
          }
          break;
        }
        case 'damage': {
          // A number stays where it begins, so on a placard that is where the placard is
          // going: the last spell to resolve lets it slide home.
          const p = this.worldPointOf(e.targetId) ?? this.seatPoint(e.targetId, to, this.slideTarget());
          // Combat damage is delivered by a lunge (§9): whoever is punching the
          // target strikes there-and-back, and the flash/number/shake land at the
          // moment of the hit, not at takeoff. 0 ⇒ nobody lunged, fire at once.
          const hitDelay = e.combat ? this.lungeAt(e.targetId, to) : 0;
          this.after(hitDelay, () => {
            if (p !== undefined) {
              this.world.effects.damageNumber(p, e.amount, e.combat);
              this.world.effects.impactFlash(p);
            }
            this.actorByObject(e.targetId)?.sparkFlash();
            if (e.combat) this.screenEffects.addShake(Math.min(18, 3 + e.amount * 1.4));
          });
          break;
        }
        case 'life': {
          const p = this.seatPoint(e.playerId, to, this.slideTarget());
          const delta = e.to - e.from;
          if (p !== undefined && delta !== 0) {
            this.world.effects.pip(p, `${delta > 0 ? '+' : ''}${delta}`, delta >= 0 ? 0x7bd88f : 0xff8a6a);
          }
          if (e.playerId === me && delta <= -5) this.screenEffects.vignette(this.size, Math.min(1, -delta / 15));
          break;
        }
        case 'counters': {
          const p = this.worldPointOf(e.objectId);
          const d = e.to - e.from;
          if (p !== undefined && d !== 0) this.world.effects.pip(p, `${d > 0 ? '+' : ''}${d}`, 0xd9c98a);
          break;
        }
        case 'trigger': {
          const src = this.actorByObject(e.sourceId);
          const from = this.worldPointOf(e.sourceId);
          if (src !== undefined && from !== undefined) {
            const col = src.card !== undefined ? identityColor(src.card) : 0xffe6ad;
            src.sparkGlow(col);
            if (inPile(src.placement)) break;   // a spell's own trigger: it has nowhere to fly
            // To the place its item takes in the row, or the row's middle if none is named.
            const i = to.stack.findIndex(item => item.id === e.stackId);
            const { x, y } = i < 0 ? MIDDLE : pilePlace(to.stack.length, i);
            this.world.effects.triggerRibbon(from, { x, y }, col);
            if (src.card !== undefined) {
              this.world.effects.ghost(
                this.textures.face(src.card, 'table', 1), from, { x, y }, src.placement.scale * 0.9, src.facing);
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
  private moveJuice(e: Extract<GameEvent, { k: 'move' }>, duration: number): void {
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
          this.world.effects.dustRing(land, 1);
        });
        break;
      case 'play':
        if (land !== undefined) this.after(duration, () => {
          this.actorByObject(e.objectId, e.to)?.land(0.6);
          this.world.effects.dustRing(land, 0.7);
        });
        break;
      case 'token':
        if (land !== undefined) this.after(duration, () => {
          this.actorByObject(e.objectId, e.to)?.land(0.5);
          this.world.effects.dustRing(land, 0.6);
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
        const at = actor !== undefined ? this.startPointOf(actor) : undefined;
        if (at !== undefined) this.world.effects.implosion(at);
        this.reviveAfter(e.objectId, duration);
        break;
      }
      case 'counter': {
        // The stack card shatters instead of resolving (§9): the face hides, its
        // shards burst where it sat, and the card reappears only as the pile top.
        if (actor !== undefined) {
          const at = this.startPointOf(actor);
          if (at !== undefined) this.world.effects.shatter(actor.faceTexture, at, actor.scaleNow);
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
  private startPointOf(actor: CardActor): Point | undefined {
    return actor.space === 'screen' ? this.world.toWorld(actor.pos) : actor.pos;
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
   *  `zone` pins the lookup to the actor in that zone; without one, a non-stack actor
   *  wins. */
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

  /** An object's world anchor (its target placement), or undefined for a card of my hand
   *  (even one held over the table), for one in screen space and for an
   *  unknown id — juice on those has no felt point. */
  private worldPointOf(id: Id | undefined): Point | undefined {
    const a = this.actorByObject(id);
    if (a === undefined || a.space === 'screen' || isHandCard(a)) return undefined;
    return { x: a.placement.x, y: a.placement.y };
  }

  /** A seat's world anchor (its placard's centre) — the target for life/damage
   *  numbers, mana pips, and combat arrows aimed at a player. `slide` is how far the
   *  placards have made room for the stack: as now, unless told otherwise. */
  private seatPoint(playerId: Id | undefined, state: GameState, slide = this.slide.now): Point | undefined {
    if (playerId === undefined) return undefined;
    const seat = slideSeats(seatLayouts(state), slide).find(s => s.player.id === playerId);
    if (seat === undefined) return undefined;
    return { x: seat.placard.x + PLACARD.w / 2, y: seat.placard.y + PLACARD.h / 2 };
  }

  /** §9 combat damage: everyone punching `targetId` lunges at it — an attacker
   *  goes for the defending player's placard, as far as the first one on the way, or
   *  falls just short into the blocker that stopped it; a blocker punches back at its attacker (the pair clash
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
    // A card passes under the placards, where it could not be seen.
    const placards = this.seatsNow(state).map(s => s.placard);
    let impact = 0;
    for (const id of punchers) {
      const actor = this.actorByObject(id, 'battlefield');
      if (actor === undefined || actor.space === 'screen') continue;
      const from = actor.pos;   // live position — settled in the gap by damage time
      const end = shortOf(target, from, isPlayer, placards);
      if (end === undefined) continue;
      const dx = end.x - from.x, dy = end.y - from.y;
      const dur = Math.min(460, 220 + Math.hypot(dx, dy) * 0.3);
      actor.lunge(dx, dy, dur);
      impact = Math.max(impact, dur * LUNGE_IMPACT_AT);
    }
    return impact;
  }

  // ── the combat's arrows ──────────────────────────────────────────────────────

  private growArrows(dtMs: number): void {
    for (const [id, t] of this.growing) {
      if (t + dtMs < ATTACK_ARROW_GROW_MS) this.growing.set(id, t + dtMs);
      else this.growing.delete(id);
      this.repaint = true;
    }
  }

  /** Redraw who attacks what and who blocks whom, for as long as the state has them
   *  fighting. They come from the state the cards are laid out for, not from events, so a
   *  reload or a snap shows them too; an `attack` event only has its arrow grow.
   *  What stands there all the time keeps off the placards: an attacker's short pointer, and
   *  the line of a blocker straight across. The pointer on a fighter shows its whole lines. */
  private drawCombatArrows(): void {
    this.combatArrows.clear();
    this.arrows = [];
    const state = this.shownState;
    if (state?.combat === undefined) return;
    const seats = this.seatsNow(state);
    const over = this.pointerOverKey !== undefined ? this.actors.get(this.pointerOverKey) : undefined;
    const hovered = over?.placement.zone === 'battlefield' ? over.objectId : undefined;
    for (const { attackerIds, defenderId, blockerIds } of state.combat) {
      for (const id of attackerIds) {
        const attacker = this.actorByObject(id, 'battlefield');
        if (attacker === undefined) continue;
        this.drawAttack(attacker, id, defenderId, state, seats, id === hovered);
        for (const bid of blockerIds) {
          const blocker = this.actorByObject(bid, 'battlefield');
          if (blocker === undefined) continue;
          // On one side of the table's middle no placard is between them.
          const across = (blocker.placement.x < MIDDLE.x) === (attacker.placement.x < MIDDLE.x);
          if (!across && hovered !== id && hovered !== bid) continue;
          const end = shortOf(attacker.pos, blocker.pos, false, []);
          if (end !== undefined) this.combatLine({ kind: 'block', from: bid, to: id }, blocker.pos, end, HL_COMBAT, !across);
        }
      }
    }
  }

  /** An attacker's arrow, in the color of the player it attacks: all the way when `whole`,
   *  else a short pointer. It starts at the middle of the card's front edge, the one toward the
   *  far side of the gap, so that a pointer stays off the attackers beside this one. */
  private drawAttack(
    attacker: CardActor, id: Id, defenderId: Id, state: GameState, seats: readonly SeatLayout[], whole: boolean,
  ): void {
    const placard = seats.find(s => s.player.id === defenderId)?.placard;
    const target = placard !== undefined
      ? { x: placard.x + placard.w / 2, y: placard.y + placard.h / 2 }
      : this.actorByObject(defenderId, 'battlefield')?.pos;
    if (target === undefined) return;
    const { x, y } = attacker.pos;
    const from = { x, y: y > MIDDLE.y ? y - CARD_H / 2 : y + CARD_H / 2 };
    const to = whole
      ? shortOf(target, from, placard !== undefined, placard !== undefined ? [placard] : [])
      : pointerEnd(target, from, seats.map(s => s.placard));
    if (to === undefined) return;
    // The state names no protector of a battle, whom an attack on it is really against, so a
    // battle takes its controller's color.
    const player = placard !== undefined ? defenderId
      : state.players.flatMap(p => p.battlefield).find(p => p.id === defenderId)?.controllerId ?? '';
    const t = this.growing.get(id);
    const grown = t === undefined ? 1 : 1 - (1 - t / ATTACK_ARROW_GROW_MS) ** 3;
    this.combatLine(
      { kind: 'attack', from: id, to: defenderId }, from, between(from, to, grown),
      seatColorNumber(state, player), whole, whole ? undefined : ATTACK_POINTER / 3);
  }

  /** One line of the combat, in table coordinates; not drawn if an end is behind the eye. The
   *  ones that always stand there are straight, so that they pass over nothing beside them. `head` is
   *  the length of the arrowhead in table units, if it is not to be that of any tether; from
   *  far away it stays long enough to be seen. */
  private combatLine(
    arrow: NightScene['arrows'][number], from: Point, to: Point, color: number, bowed: boolean, head?: number,
  ): void {
    const a = this.onScreen(from), b = this.onScreen(to);
    if (a === undefined || b === undefined) return;
    this.tether(this.combatArrows, a, b, color, true, bowed,
      head && Math.max(POINTER_HEAD_MIN, head * this.world.scaleAt(to)));
    this.arrows.push(arrow);
  }

  // ── stack tethers (design §9, T4): what's on the stack and where it points ─────

  /** Redraw the top-of-stack item's source + target arrows for the current camera.
   *  Screen-space overlay: the pile end comes from the bounds of the stack actor, as it
   *  is on the screen while the pile there is shown, else as it lies on the 3D table,
   *  and each felt end (source permanent, target permanent/player) is projected,
   *  so the whole arrow keystones with the table every frame.
   *  Only the top item is tethered all the time — it is what was just added and what
   *  resolves next, so "arrows show when it lands / re-show as it resolves" falls out. An
   *  ability under the pointer points at its source (`drawSourceArrow`). */
  private drawStackTethers(): void {
    const g = this.stackTethers.clear();
    const state = this.director.presented;
    if (state === undefined) return;
    this.drawSourceArrow(g, state);
    if (this.topStackKey === undefined) return;
    const stackActor = this.actors.get(this.topStackKey);
    const top = state.stack[state.stack.length - 1];
    if (stackActor === undefined || top === undefined) return;
    const pile = centreOf(this.screenBounds(this.shownDrawing(stackActor)));
    if (pile === undefined) return;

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
      const from = centreOf(this.screenBounds(srcActor));
      if (from !== undefined) this.tether(g, from, pile, col, true);   // head at the pile
    }

    // Target arrows: the pile → each chosen target (permanent, player, or — for a
    // counterspell — another stack item), head on the thing being pointed at.
    for (const tid of top.targets ?? []) {
      const to = this.targetAnchor(tid, state);
      if (to !== undefined) this.tether(g, pile, to, TETHER_TARGET, true);
    }
  }

  /** The arrow from the ability under the pointer, in the drawing the pointer is on, to the
   *  card on the table that it comes from: two abilities with the same text are told apart by
   *  it. The state names that card, so no event is waited for. Not for the item on top while
   *  its own tether to the source is there. */
  private drawSourceArrow(g: Graphics, state: GameState): void {
    const over = this.pointerOverKey !== undefined ? this.actors.get(this.pointerOverKey) : undefined;
    if (over === undefined || !inPile(over.placement)) return;
    const item = state.stack.find(i => stackObjectId(i) === over.objectId);
    if (item?.kind !== 'ability' || (over.key === this.topStackKey && this.stackLinks.has(item.id))) return;
    const source = this.actorByObject(item.card?.id);
    if (source === undefined || source.placement.zone === 'stack' || isHandCard(source)) return;
    const from = centreOf(this.screenBounds(this.pointedDrawing(over))), to = centreOf(this.screenBounds(source));
    const color = source.card !== undefined ? identityColor(source.card) : TETHER_SOURCE;
    if (from !== undefined && to !== undefined) this.tether(g, from, to, color, true);
  }

  /** The on-screen point of a stack item's target: a live actor's projected centre
   *  (permanent or another stack card), else a player's projected placard. Undefined
   *  behind the eye. */
  private targetAnchor(id: Id, state: GameState): Point | undefined {
    const actor = this.actorByObject(id);
    if (actor !== undefined) return centreOf(this.screenBounds(this.shownDrawing(actor)));
    const seat = this.seatPoint(id, state);
    return seat !== undefined ? this.onScreen(seat) : undefined;
  }

  /** One tether: a gently bowed line, or a straight one, with an arrowhead at the pointed-at
   *  end. Drawn in screen space (both endpoints are already projected). The line is as heavy
   *  as suits the length of the head, and never too thin to see. */
  private tether(
    g: Graphics, from: Point, to: Point, color: number, arrowAtTo: boolean, bowed = true, h = TETHER_HEAD,
  ): void {
    const width = Math.max(TETHER_WIDTH_MIN, 3 * h / TETHER_HEAD);
    const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
    const dx = to.x - from.x, dy = to.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    // bow the curve perpendicular to the run, a fixed fraction of its length
    const bow = bowed ? Math.min(60, len * 0.16) : 0;
    const cx = mx - (dy / len) * bow, cy = my + (dx / len) * bow;
    g.moveTo(from.x, from.y).quadraticCurveTo(cx, cy, to.x, to.y)
      .stroke({ width, color, alpha: 0.9, cap: 'round' });
    // arrowhead: aim along the tangent at the pointed-at end (from the control pt)
    const head = arrowAtTo ? to : from;
    const ctrl = { x: cx, y: cy };
    const ang = Math.atan2(head.y - ctrl.y, head.x - ctrl.x);
    for (const d of [2.5, -2.5]) {
      g.moveTo(head.x, head.y)
        .lineTo(head.x + Math.cos(ang + d) * h, head.y + Math.sin(ang + d) * h)
        .stroke({ width, color, alpha: 0.9, cap: 'round' });
    }
    g.circle(arrowAtTo ? from.x : to.x, arrowAtTo ? from.y : to.y, 4 * h / TETHER_HEAD).fill({ color, alpha: 0.9 });
  }

  // ── actor helpers ────────────────────────────────────────────────────────────

  /** The table draws its cards small and at a slant, which takes mipmaps. They blur a
   *  card drawn square on the screen, so there the screen has plain faces of its own. */
  private makeTextures(resolver: ScryfallResolver): void {
    const make = (mipmaps: boolean): CardTextures => {
      const textures = new CardTextures(this.app.renderer, resolver);
      textures.mipmaps = mipmaps;
      textures.onArtReady = () => this.refreshAllTextures();
      textures.inUse = () => this.texturesInUse();
      return textures;
    };
    this.textures = make(true);
    this.screenTextures = make(false);
    this.textures.lender = this.screenTextures;
    this.screenTextures.lender = this.textures;
  }

  private createActor(key: string, p: PlacedActor): CardActor {
    const actor = new CardActor(key, p.objectId, this.textureFor(p.space, p.card, p.placement));
    actor.card = p.card;
    return actor;
  }

  /** Every card is hit-testable (§10: Pixi owns the table). Clicks route through the
   *  pending prompt's affordance; hover previews any face-up card. A card off the table
   *  listens for itself; `listenToWorld` does it for those on the table. What happens to
   *  a mirror happens to its card, which `of` gives. */
  private listenTo(drawing: CardActor, carousel: boolean, of: () => CardActor | undefined): void {
    const { view } = drawing;
    const on = (type: 'pointerdown' | 'pointertap' | 'pointerover' | 'pointerout' | 'rightclick',
      act: (actor: CardActor, e: FederatedPointerEvent) => void): void => {
      view.on(type, (e: FederatedPointerEvent) => {
        const actor = of();
        if (actor !== undefined) act(actor, e);
      });
    };
    view.eventMode = 'static';
    on('pointerdown', (actor, e) => this.handleActorDown(actor, e, carousel));
    on('pointertap', (actor, e) => this.handleActorTap(actor, e, actor !== drawing));
    on('pointerover', (actor, e) => this.handleActorOver(actor, e));
    on('pointerout', actor => this.handleActorOut(actor));
    on('rightclick', actor => this.handleRightClick(actor));
  }

  /** One listener for the whole table: Pixi says that the pointer is on it, the renderer
   *  what it is on. A tap counts only where it was pressed, as Pixi has it for the cards
   *  that listen for themselves. My hand's fan is on the table, but its cards are the row's
   *  on the screen: `inFan` says that such a card was met here. Bare felt is clickable too:
   *  a manual camera focus on that quadrant (§7.3), or a nameplate or pile drawn there. */
  private listenToWorld(): void {
    const { view } = this.world;
    view.eventMode = 'static';
    view.interactiveChildren = false;
    view.hitArea = { contains: (x, y) => this.world.pick({ x, y }) !== undefined };
    // The table shakes with the stage; `pick` has it at rest.
    const hitBy = (e: FederatedPointerEvent): WorldHit | undefined => this.world.pick(view.toLocal(e.global));
    const pressOf = (e: FederatedPointerEvent): string => `${e.pointerId}:${e.button}`;
    const cardOf = (hit: WorldHit | undefined): CardActor | undefined =>
      hit?.kind === 'card' ? this.actors.get(hit.key) : undefined;
    const inFan = (actor: CardActor): boolean => this.handMirrors.has(actor.key);
    const hitName = (hit: WorldHit | undefined): string | undefined =>
      hit?.kind === 'card' ? `card:${hit.key}` : hit?.kind;
    const onPip = (hit: WorldHit | undefined): boolean => hit?.kind === 'card' && hit.part === 'counters';
    /** What a tap or right-click is on, if it was pressed there. */
    const clicked = (e: FederatedPointerEvent): WorldHit | undefined => {
      const hit = hitBy(e);
      return hitName(hit) === this.worldPresses.get(pressOf(e))?.on ? hit : undefined;
    };

    view.on('pointerdown', (e: FederatedPointerEvent) => {
      const hit = hitBy(e);
      if (hit === undefined) return;
      const actor = cardOf(hit);
      const pip = onPip(hit) && actor !== undefined && this.placardOver(actor, e.global) === undefined;
      this.worldPresses.set(pressOf(e), { on: hitName(hit)!, pip });
      if (actor !== undefined) this.handleActorDown(actor, e, false, inFan(actor), pip);
      else this.dragSwallowsTap = this.quickTapPicked !== undefined;
    });
    view.on('rightclick', (e: FederatedPointerEvent) => {   // Pixi's `pointertap` follows it
      const actor = cardOf(clicked(e));
      if (actor !== undefined) this.handleRightClick(actor);
    });
    view.on('pointertap', (e: FederatedPointerEvent) => {
      const hit = clicked(e);
      const pip = this.worldPresses.get(pressOf(e))?.pip === true;
      this.worldPresses.delete(pressOf(e));
      const actor = cardOf(hit);
      // A press on the pip is never the card's own click, wherever it ends.
      if (actor !== undefined && pip) { if (!this.tapIsSpent(e) && onPip(hit)) this.inspectActor(actor); }
      else if (actor !== undefined) this.handleActorTap(actor, e);
      else if (hit?.kind === 'felt') this.handleFeltTap(e);
    });

    const moveOnto = (hit: WorldHit | undefined, e: FederatedPointerEvent): void => {
      const actor = this.look.active ? undefined : cardOf(hit);   // so the card there is new when it ends
      // The pip opens nothing while Quick Tap collects cards. Pixi reads the cursor after this.
      const opens = onPip(hit) && this.quickTapPicked === undefined;
      view.cursor = actor !== undefined && (actor.clickable || opens) ? 'pointer' : 'default';
      if (actor?.key === this.worldOver) return;
      const left = this.worldOver !== undefined ? this.actors.get(this.worldOver) : undefined;
      this.worldOver = actor?.key;
      if (left !== undefined) this.handleActorOut(left);
      if (actor !== undefined) this.handleActorOver(actor, e, inFan(actor));
    };
    view.on('pointerover', (e: FederatedPointerEvent) => moveOnto(hitBy(e), e));
    view.on('pointermove', (e: FederatedPointerEvent) => moveOnto(hitBy(e), e));
    view.on('pointerout', (e: FederatedPointerEvent) => moveOnto(undefined, e));
  }

  /** Re-point a surviving actor at whatever object now holds its key: identity,
   *  card and face. All three travel together — a key that changes hands changes
   *  all of them at once — so nothing here may be split off as an optimisation
   *  (the id used to be the one field left behind; see CardActor.objectId). */
  private refreshTexture(actor: CardActor, p: PlacedActor, space = p.space): void {
    actor.objectId = p.objectId;
    actor.card = p.card;
    actor.setTexture(this.textureFor(space, p.card, p.placement));
  }

  /** The texture for a card drawn in this space: resolved art (or its text-frame
   *  placeholder) for a visible card, else the back, which is one for both spaces. Honours
   *  `faceUp` so a face-down card never leaks its front, and requests art at the zone's
   *  priority (§9). */
  private textureFor(space: ActorSpace, card: Card | undefined, { zone, faceUp }: ActorPlacement): Texture {
    if (card === undefined || !faceUp) return this.textures.faceDown();
    if (space === 'screen') return this.screenTextures.face(card, imgTier(zone), imgPriority(zone));
    // The pile's cards are as small as the hand's; the detail tier is for the big mirror.
    return this.textures.face(card, zone === 'stack' ? 'table' : imgTier(zone), imgPriority(zone));
  }

  /** The face for where the card is drawn now. */
  private faceNow(actor: CardActor, space = actor.space): Texture {
    return this.textureFor(space, actor.card, actor.placement);
  }

  /** Re-texture every live actor — the swap path for art that resolves/decodes
   *  after first paint (resolver store change or onArtReady). Idempotent: face()
   *  returns the same cached texture until the art is ready. */
  private refreshAllTextures(): void {
    for (const a of [...this.actors.values(), ...this.carouselActors.values()]) {
      if (a.card === undefined || !a.placement.faceUp) continue;
      a.setTexture(this.faceNow(a));
      this.stackMirrors.get(a.key)?.setTexture(this.faceNow(a, 'screen'));
      this.handMirrors.get(a.key)?.setTexture(this.faceNow(a, 'world'));
    }
  }

  /** Every texture source an actor or a live effect is drawing, so the caches
   *  never evict one out from under the renderer. */
  private texturesInUse(): Set<TextureSource> {
    const used = new Set<TextureSource>(this.world.texturesInUse());
    for (const a of this.actors.values()) used.add(a.faceTexture.source);
    for (const a of this.stackMirrors.values()) used.add(a.faceTexture.source);
    for (const a of this.handMirrors.values()) used.add(a.faceTexture.source);
    for (const a of this.carouselActors.values()) used.add(a.faceTexture.source);
    return used;
  }

  /** Who draws an actor changes with its space: the world renderer on the table (from
   *  the next `paint`), its own view off it, which the caller puts in its place. */
  private moveToSpace(actor: CardActor, space: ActorSpace): void {
    if (space === 'screen') {
      this.takeOffTable(actor.key);
      if (actor.view.listenerCount('pointertap') === 0) this.listenTo(actor, false, () => actor);
    } else if (actor.space === 'screen') {
      actor.view.removeFromParent();
    }
    actor.space = space;
  }

  private takeOffTable(key: string): void {
    this.world.removeCard(key);
    if (this.worldOver === key) this.worldOver = undefined;
  }

  /** The box around a card's face on the screen, as last drawn. Undefined when it has
   *  none: not drawn yet, or behind the free camera's eye. */
  private screenBounds(actor: CardActor): ScreenAnchor | undefined {
    if (actor.space === 'screen') return actor.bounds();
    const quad = this.world.cardQuad(actor.key);
    return quad !== undefined ? quadBounds(quad) : undefined;
  }

  /** Which drawing of a card to point at: a stack card's mirror while the pile on the
   *  screen is shown, else the card itself. */
  private shownDrawing(actor: CardActor): CardActor {
    return (this.stackShown ? this.stackMirrors.get(actor.key) : undefined) ?? actor;
  }

  /** Which drawing of a card the pointer is on. */
  private pointedDrawing(actor: CardActor): CardActor {
    const mirror = this.stackMirrors.get(actor.key) ?? this.handMirrors.get(actor.key);
    return mirror !== undefined && this.pointer !== undefined && this.isOnDrawing(mirror, this.pointer) ? mirror : actor;
  }

  /** The screen point of a table point; undefined behind the free camera's eye. */
  private onScreen(p: Point): Point | undefined {
    return this.world.scaleAt(p) > 0 ? this.world.toScreen(p) : undefined;
  }

  private orderFelt(keys: readonly string[]): void {
    this.feltOrder = keys;
    this.world.setCardOrder(keys);
  }

  private transformOf(p: PlacedActor): Transform {
    return { x: p.placement.x, y: p.placement.y, rotation: p.placement.rotation, scale: p.placement.scale };
  }

  /** Convert an actor's live transform into the space it is moving to, so a card
   *  crossing the world↔screen seam (a cast lifting off the hand, a draw sliding
   *  into it) stays visually continuous through the reparent (design §6.2). A card
   *  off the screen starts square to the camera, exactly over its sprite, and is in the
   *  air until it lands; the other way, the sprite is as the card was seen.
   *  Behind the free camera's eye there is nothing to continue from, so the card starts
   *  where it is going. */
  private reproject(actor: CardActor, to: PlacedActor): void {
    const shot = this.director.cameraShot();
    if (to.space === 'screen') {
      actor.seedCurrent(this.spriteNow(actor, shot) ?? this.transformOf(to), 0, LYING);
    } else {
      const at = { ...actor.pos, rotation: actor.yawNow, scale: actor.scaleNow };
      actor.hold({ ...actor.placement, layer: 3 });
      this.pinAt(actor, at, shot);
    }
  }

  /** Where a new actor should spawn: the owner's anchor for the zone it came from
   *  (named by its `move`, or by the `hidden` count-only event for an anonymous
   *  arrival), in the actor's destination space. Undefined ⇒ appear at target. */
  private entryOrigin(p: PlacedActor, from: Zone | undefined, to: GameState): Transform | undefined {
    if (from === undefined) return undefined;
    const world = this.zoneAnchorWorld(from, p.placement.ownerId, to);
    if (world === undefined) return undefined;
    if (p.space === 'screen') {
      const s = this.onScreen(world);
      if (s === undefined) return undefined;
      return { x: s.x, y: s.y, rotation: this.ownFacing(p.placement.ownerId, to), scale: p.placement.scale };
    }
    return { x: world.x, y: world.y, rotation: 0, scale: p.placement.scale };
  }

  /** Which way the owner's cards face on the 3D table. */
  private ownFacing(ownerId: Id | undefined, state: GameState): number {
    const seat = seatLayouts(state).find(s => s.player.id === ownerId);
    return seat === undefined ? 0 : seatFacing(seat);
  }

  private zoneAnchorWorld(zone: string, ownerId: Id | undefined, state: GameState): Point | undefined {
    if (ownerId === undefined) return undefined;
    const seat = seatLayouts(state).find(s => s.player.id === ownerId);
    if (seat === undefined) return undefined;
    const pile = ORIGIN_PILE[zone];
    if (pile !== undefined) return seat.piles[pile];
    if (zone === 'hand') return seat.handFan;
    if (zone === 'stack') return MIDDLE;
    return undefined;
  }

  /** The player id the camera is focused on, or undefined at the whole table. */
  private focusedPlayerId(state: GameState): Id | undefined {
    const view = this.director.cameraView();
    if (view.kind !== 'seat') return undefined;
    return seatLayouts(state)[view.seat]?.player.id;
  }

  /** Unfocused seats dim (design §7.3); the contested stack, your hand and a card you hold
   *  over the table never do. */
  private dimAlpha(space: ActorSpace, p: ActorPlacement, focusedId: Id | undefined): number {
    // The layout's own fade (an elided hand's ends, #11) multiplies with the §7.3
    // focus dimming — a faded card in an unfocused quadrant is both.
    const own = p.alpha ?? 1;
    if (focusedId === undefined || space === 'screen') return own;
    if (p.zone === 'stack' || p.layer === 3) return own;
    return own * (p.ownerId === focusedId ? 1 : DIM_ALPHA);
  }

  /** Re-apply §7.3 dimming to every actor for the current camera focus. Called on
   *  a camera-view change (which carries no state transition to re-dim through). */
  private redim(): void {
    const state = this.director.presented;
    if (state === undefined) return;
    this.repaint = true;   // the hand's end-fade shares the actor's alpha; `paint` restores it
    const focusedId = this.focusedPlayerId(state);
    for (const a of this.actors.values()) {
      a.alpha = this.dimAlpha(a.space, a.placement, focusedId);
      // Now, not at the next `paint`: the frame loop comes here after this frame's.
      if (a.space === 'world') this.world.putCard(a.key, a.takePose());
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
      this.syncCameraFocus();   // §14: pull back for off-screen refs, restore when clear
    }
    this.lastPromptId = newId;
  }

  /** Paint each actor's affordance ring and set its cursor (§7). Pure over the
   *  stored prompt, the live actors and the drag, so it is safe to call on every prompt
   *  or transition change. */
  private refreshAffordances(): void {
    this.castingKey = this.castingNow();
    const prompt = this.currentPrompt;
    const picked = this.quickTapPicked;
    const tappable = new Set(this.quickTapOffer());
    for (const a of [...this.actors.values(), ...this.carouselActors.values()]) {
      if (picked !== undefined) {
        const on = a.objectId !== undefined && tappable.has(a.objectId);
        a.setHighlight(on ? { color: HL_SOURCE, selected: picked.has(a.objectId!) } : undefined);
        a.clickable = on;
        continue;
      }
      const aff = prompt !== undefined && a.objectId !== undefined
        ? affordanceFor(prompt, a.objectId) : undefined;
      a.setHighlight(a.key === this.castingKey ? { color: HL_CAST } : highlightForAffordance(aff));
      a.clickable = isClickable(aff);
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

  /** Whether a tap on a card is no click of its own: it ends a drag, or Quick Tap has it. */
  private tapIsSpent(e: FederatedPointerEvent): boolean {
    if (this.dragSwallowsTap) { this.dragSwallowsTap = false; return true; }
    return this.quickTapPicked !== undefined
      || e.button === 2;   // Pixi taps for the right button too; `rightclick` inspects
  }

  /** The player asked for whose placard lies over a card on the table at a screen point. */
  private placardOver(actor: CardActor, p: Point): Id | undefined {
    return actor.space === 'world' && !inPile(actor.placement) && this.currentPrompt?.inflight !== true
      ? this.placardTargetAt(p) : undefined;
  }

  /** `onMirror`: it was tapped on the screen, though it lies on the table. */
  private handleActorTap(actor: CardActor, e: FederatedPointerEvent, onMirror = false): void {
    if (this.tapIsSpent(e)) return;
    if (actor.space === 'world' && isHandCard(actor)) return;   // held: its release answers
    // A placard lies over the cards on the felt, so its player is what was clicked. The
    // pile lies over the placards: a card seen there is the one clicked, even if the ask
    // is only for the player beneath it. A click that means nothing can be made again, an
    // answer the player did not see coming can't. One on its way out of the pile gives the
    // click to the player though it is drawn over them: like picking, this goes by where
    // the card belongs, not by where it still is.
    const player = onMirror ? undefined : this.placardOver(actor, e.global);
    if (player !== undefined) {
      // After a drag the release answers (endDrag, which runs next), so not twice.
      if (this.drag?.moved !== true) this.onObjectClick?.(player);
      return;
    }
    if (actor.objectId === undefined) return;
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
    if (aff?.kind === 'action'
      && ((zone === 'hand' && actor.space === 'screen')
        || (zone === 'command' && actor.space === 'world'))) return;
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
      actor.clickable = isClickable(aff);
    }
    for (const [key, actor] of this.carouselActors) {
      if (!live.has(key)) { actor.destroy(); this.carouselActors.delete(key); }
    }
  }

  private createCarouselActor(key: string, e: CarouselEntry): CardActor {
    const card = carouselCard(e);
    const actor = new CardActor(key, e.id, this.screenTextures.face(card, 'table', 0));
    actor.card = card;
    actor.space = 'screen';
    // A carousel card can never arm a drag (it answers by click; §4.2 point drags
    // belong to the felt).
    this.listenTo(actor, true, () => actor);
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

  /** Wheel over the canvas scrolls the open carousel, or the hand fan the pointer is on
   *  (§4.4, #8); **Alt**+wheel zooms the card the pointer is on (#13). Anywhere else, and
   *  while the right button is held, it moves the camera: also with a preview open, whose
   *  text does not scroll.
   *
   *  The bare wheel used to zoom and only paged the carousel as a fallback, which
   *  worked while the carousel turned in discrete pages. A continuous strip (#8)
   *  wants the wheel outright — scrolling a strip *is* the wheel gesture, and its
   *  cards pop previews constantly, so a zoom-first rule left the strip barely
   *  scrollable. Now the hand scrolls the same way, so the wheel drives whichever
   *  row it is over. Magnification moved to a held modifier rather than keep
   *  fighting the scroll for one gesture. Alt applies everywhere, so the rule needs
   *  no thought about what happens to be under the pointer:
   *  **wheel scrolls a row or moves the camera, Alt+wheel zooms a card.** */
  private handleWheel(e: WheelEvent): void {
    this.dwellMs = Math.min(this.dwellMs, 0);   // a spent rest stays spent
    const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
    /** Whether it moves the camera. A sideways swipe scrolls a row, and is nothing to that. */
    const dolly = (): boolean => {
      if (e.deltaY === 0) return false;
      this.look.wheel(e.deltaY, e.deltaMode);
      return true;
    };
    if (this.look.held) { dolly(); e.preventDefault(); return; }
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
    // Bare wheel: scroll the open carousel, else the hand fan (#8). Both are the same
    // push-the-row gesture. A hand that fits has nothing to scroll. An open carousel is the
    // active surface: it takes the wheel also when all of its strip fits, and the camera stays.
    if (this.carouselKey !== undefined) {
      if (this.scrollCarouselBy(delta)) e.preventDefault();
      return;
    }
    if (this.isOverRow() && this.scrollHandBy(delta)) { e.preventDefault(); return; }
    // With Ctrl or Meta it is the browser's zoom.
    if (this.latestState === undefined || e.ctrlKey || e.metaKey) return;
    if (dolly()) e.preventDefault();
  }

  /** The pointer is on a card of the hand's row. One scrolled out of the fan's window is not
   *  there to point at. */
  private isOverRow(): boolean {
    const p = this.pointer;
    return p !== undefined && [...this.actors.values()].some(a =>
      a.space === 'screen' && isHandCard(a) && a.view.eventMode !== 'none' && anchorContains(a.hitBounds(), p));
  }

  // ── presses on a card ────────────────────────────────────────────────────────

  /** A press on any card. Records the pointer from the press itself: a pen or finger may
   *  deliver no pointermove before it, and a drag starts from `pointer`. Then arms the
   *  drags; a card in the carousel has none, nor does the pip of a card's counters. */
  private handleActorDown(
    actor: CardActor, e: FederatedPointerEvent, carousel: boolean, inFan = false, onPip = false,
  ): void {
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
    this.press = actor.key;
    if (!carousel && !onPip) this.maybeBeginDrag(actor, inFan);
  }

  /** Pixi reports one wherever the button went down and up on the same card, however far
   *  the pointer went in between. */
  private handleRightClick(actor: CardActor): void {
    if (!this.look.moved) this.inspectActor(actor);
  }

  /** Open the inspect sheet on a face-up card. */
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
   *     (canMove) — a drag moves it.
   *   • a hand card the ask gives no meaning to (canSort) — a drag reorders the hand.
   *   • a combat candidate (§5.1) — the toggle-in `{object}` sends on the press
   *     itself (the wire is one toggle per round trip); the same hold becomes
   *     the attack/block pointer, and the release records the §4.3 intent for
   *     the follow-up ask. Release-without-drag is just the toggle.
   *   • a card on the table during chooseTargets (§5.2) that is no candidate — the
   *     release lands on one. No press click.
   *   • a castable hand card (§9) — drag-to-cast. manaOnly never lifts (§7 —
   *     never a click target either), and target/source affordances on hand
   *     cards keep their click-select meaning. In the fan on the 3D table (`inFan`)
   *     a cast is the only drag of a hand card, and it never reorders. */
  private maybeBeginDrag(actor: CardActor, inFan: boolean): void {
    if (actor.placement.zone === 'battlefield' && !this.inFlight(actor) && this.canMove(actor.objectId!)) {
      this.armDrag('move', 0, actor);
      return;
    }
    const prompt = this.currentPrompt;
    if (!inFan && this.canSort(actor) && !this.canCast(actor)) { this.armDrag('sort', 0, actor); return; }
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
    // world actor can be the source — a declared attacker whose "Select defender"
    // follow-up arrived with no drag in flight (the All Attack path, §5.1). Not a
    // card of the stack: those are world actors too, but no drag
    // from one has ever answered anything. Legality stays with
    // pointTarget: an off-candidate release records an intent that expires.
    if (prompt.pending?.kind === 'chooseTargets' && actor.space === 'world' && !inPile(actor.placement)
      && aff === undefined) {
      this.armDrag('point', HL_TARGET, actor);
      return;
    }
    // Drag-to-cast, from two homes: a castable hand card (screen space, §9) and the
    // commander in the command zone (world space). A play `action` is the gate for
    // both — manaOnly never lifts (§7), and target/source affordances keep their
    // click-select meaning. updateDrag pins either under the pointer (the commander
    // always as a card held over the table), and the release side
    // of CAST_THRESHOLD decides; a tap alone never casts either (handleActorTap).
    const castable = aff?.kind === 'action'
      && ((actor.space === 'screen' && actor.placement.zone === 'hand')
        || (actor.space === 'world' && actor.placement.zone === 'command'));
    if (!castable) return;
    this.armDrag('cast', 0, actor);   // cast mode draws no line — color unused
    this.drag!.fan = inFan;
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
  private updateDrag(shot: CameraShot): void {
    const d = this.drag;
    if (d === undefined) return;
    const actor = this.actors.get(d.key);
    if (d.mode === 'move' && (actor === undefined || !this.canMove(d.objectId))) { this.cancelDrag(); return; }
    if (actor === undefined) { this.drag = undefined; this.dragLine.clear(); return; }   // re-keyed away mid-drag
    if (d.mode === 'sort' && !isHandCard(actor)) { this.cancelDrag(); return; }          // discarded mid-drag
    const p = this.pointer;
    if (p === undefined) {                                        // off-canvas: hold the last pin
      if (isHeld(actor)) this.pinHeld(actor, shot);
      return;
    }
    if (!d.moved) {
      if (Math.hypot(p.x - d.startX, p.y - d.startY) < DRAG_SLOP_PX) return;
      if (d.mode === 'move' && this.inFlight(actor)) { this.drag = undefined; return; }   // sent off since the press
      d.moved = true;
      this.hidePreview();
      // Pixi's tap comes before our own pointerup.
      if (d.mode !== 'point') this.dragSwallowsTap = true;
      if (d.mode === 'cast' || d.mode === 'sort') {
        if (actor.space === 'screen') {
          this.lowerHand();
          this.screenActors.addChild(actor.view);   // reads above the fan while dragged
        } else {
          this.raiseOnFelt(d.key);                  // the commander, put back, lies over its neighbors
        }
      } else if (d.mode === 'move') {
        d.lift = this.liftCard(d.objectId, actor, { x: d.startX, y: d.startY });
        this.raiseOnFelt(d.key);
      }
    }
    // Only a lifted card is pinned to the pointer; a point drag leaves the
    // subject where it stands and speaks through the chalk line (§4.2). A hand card
    // in the hand's band is a sprite, and is at the pointer as it is; above the band it is
    // held in the air over the table, as the commander always is.
    if (d.mode === 'cast' || d.mode === 'sort') {
      const order = this.reorderedHand(d, actor, p);
      if (order?.join() !== d.handOrder?.join()) {
        d.handOrder = order;
        this.relayHand(PAGE_TURN_MS);
      }
      d.at = p;
      if (actor.placement.zone === 'command' || overSwapLine(p.y, this.size, isHeld(actor))) {
        if (!isHeld(actor)) this.takeUp(d, actor, shot);
        this.pinHeld(actor, shot);
        return;
      }
      if (isHeld(actor)) this.putInRow(actor, shot);
      actor.seedCurrent({ x: p.x, y: p.y, rotation: 0, scale: actor.placement.scale });
    } else if (d.lift !== undefined) {
      const at = this.heldAt(p, d.lift);
      const was = this.held.get(d.objectId);
      if (was?.stance === undefined || was.u !== at.u || was.v !== at.v) {
        this.held.set(d.objectId, { ...at, stance: LIFTED });
        this.relayBoard(0);
      }
      const spot = onGrid(at);
      this.setGhost(d.objectId, spot);
      d.lift.relay.update(spot.u, spot.v);
    }
  }

  // ── a card held over the 3D table ────────────────────────────────────────────
  // Square to the camera, exactly where its sprite would be, so that a hand card can be
  // either without a jump. Its placement stays the one it goes home to.

  /** The dragged card becomes one of the 3D table's, over all the others. */
  private takeUp(d: NonNullable<TableScene['drag']>, actor: CardActor, shot: CameraShot): void {
    if (!isHandCard(actor)) d.scale = this.spriteNow(actor, shot)?.scale ?? actor.placement.scale;
    actor.hold({ ...actor.placement, layer: 3 });
    this.moveToSpace(actor, 'world');
    actor.setTexture(this.faceNow(actor));
    this.tidyFan();
    actor.alpha = 1;
  }

  /** Keep it under the pointer, for the camera about to be drawn. */
  private pinHeld(actor: CardActor, shot: CameraShot): void {
    const { at, scale = actor.placement.scale } = this.drag!;
    this.pinAt(actor, { x: at!.x, y: at!.y - actor.hoverRise(scale), rotation: 0, scale }, shot);
  }

  /** Put it exactly over a sprite. */
  private pinAt(actor: CardActor, sprite: Transform, shot: CameraShot): void {
    const { width: w, height: h } = actor.faceTexture;
    const { stance, ...card } = matchedPose(this.poseNow(shot), this.size, sprite, { w, h });
    actor.seedCurrent(card, 0, stance);
  }

  /** Cut the held card out of the hand and whatever else is drawn over the 3D table, and
   *  one that has just flown out of the hold until it is clear of the hand. */
  private openHeldWindow(shot: CameraShot): void {
    const dragged = this.drag && this.actors.get(this.drag.key);
    const actor = dragged !== undefined && isHeld(dragged) ? dragged : this.heldHole && this.actors.get(this.heldHole.key);
    const seen = actor && this.seenThroughHand(actor, shot);
    if (seen === undefined) {
      if (this.heldHole !== undefined) {
        this.heldHole = undefined;
        this.screenActors.mask = null;
        this.heldWindow.clear();   // no longer a mask, it would be drawn
      }
      return;
    }
    const { key, faceTexture: { width: w, height: h } } = actor!;
    if (this.heldHole?.w !== w || this.heldHole.h !== h) {
      this.heldWindow.clear().roundRect(-w / 2, -h / 2, w, h, w * CARD_CORNER).fill(0xffffff);
    }
    if (this.heldHole === undefined) this.screenActors.setMask({ mask: this.heldWindow, inverse: true });
    this.heldHole = { key, w, h };
    this.heldWindow.position.set(seen.x, seen.y);
    this.heldWindow.rotation = seen.rotation;
    this.heldWindow.scale.set(seen.scale);
  }

  /** Where a card needs that hole now. One in flight begins square to the camera, and is
   *  clear of the hand before it has leaned far from that. */
  private seenThroughHand(actor: CardActor, shot: CameraShot): Transform | undefined {
    const held = isHeld(actor);
    if (!held && (actor.space === 'screen' || !actor.animating)) return undefined;
    const pose = actor.pose();
    const seen = spriteOf(this.poseNow(shot), this.size,
      { ...pose, y: pose.y - pose.lift, rotation: pose.rotation + pose.facing, stance: pose });
    if (held || seen === undefined) return seen;
    const low = seen.y + actor.faceTexture.height * seen.scale / 2;
    return low > this.size.h - handBandHeight(this.size) ? seen : undefined;
  }

  /** A held hand card becomes the sprite again, where it is. */
  private putInRow(actor: CardActor, shot: CameraShot): void {
    const home = this.homeOf(actor);
    const { x, y, rotation, scale } = this.spriteNow(actor, shot) ?? home;
    actor.hold(home);
    actor.seedCurrent({ x, y, rotation, scale }, 0, LYING);
    this.moveToSpace(actor, 'screen');
    actor.setTexture(this.faceNow(actor));
    this.screenActors.addChild(actor.view);
    this.relayFan(0);
  }

  /** The sprite a card on the 3D table looks like, or the closest. A sprite is drawn higher
   *  by its hover's rise, which a held card has in its place already. */
  private spriteNow(actor: CardActor, shot: CameraShot): Transform | undefined {
    const seen = spriteOf(this.poseNow(shot), this.size,
      { ...actor.pos, rotation: actor.yawNow, scale: actor.scaleNow, stance: actor.stanceNow });
    return seen && { ...seen, y: seen.y + actor.hoverRise(seen.scale) };
  }

  private poseNow({ preset, pose }: CameraShot): CameraPose { return pose ?? poseOf(preset, this.size); }

  /** The table changes while a hand card or the commander is pressed or dragged. Returns the
   *  key of one held over the table that stays mine to drag. One that has gone elsewhere is
   *  out of my hands: nothing is answered, and it flies from where I held it. */
  private heldThrough(placed: ReadonlyMap<string, PlacedActor>, shot: CameraShot): string | undefined {
    const d = this.drag;
    if (d === undefined || (d.mode !== 'cast' && d.mode !== 'sort')) return undefined;
    const actor = this.actors.get(d.key);
    if (actor !== undefined && placed.get(d.key)?.placement.zone === actor.placement.zone) {
      return isHeld(actor) ? d.key : undefined;
    }
    if (actor !== undefined && isHeld(actor)) {
      this.pinHeld(actor, shot);
      actor.settleHover();
    }
    this.drag = undefined;
    this.dragSwallowsTap = true;
    return undefined;
  }

  // ── reordering my hand ───────────────────────────────────────────────────────

  private canCast(actor: CardActor): boolean {
    const prompt = this.currentPrompt;
    return prompt !== undefined && !prompt.inflight && affordanceFor(prompt, actor.objectId!)?.kind === 'action';
  }

  /** Whether a press on this hand card may reorder the hand: always, unless the
   *  ask gives a press on it a meaning of its own (a discard, a payment). */
  private canSort(actor: CardActor): boolean {
    if (!isHandCard(actor)) return false;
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
    if (hand === undefined || fan === undefined || d.fan === true || !this.canSort(actor) || this.overCastLine(p)) return undefined;
    const ids = orderHand(hand, this.handOrder).map(c => c.id);
    const from = ids.indexOf(actor.objectId!);
    const travel = p.x - d.startX + fan.offset - d.fanOffset;
    const to = handSlotAt(fan, ids.length, handSlotX(fan, ids.length, from) + travel);
    return from === -1 || to === from ? undefined : moveInOrder(ids, actor.objectId!, to);
  }

  private overCastLine(p: Point): boolean {
    return p.y < this.size.h * (1 - CAST_THRESHOLD);
  }

  /** Whether letting go at `p` means to cast. The hand's fan can show above the
   *  line, so a card taken from there must have been lifted too. */
  private meansCast(d: NonNullable<TableScene['drag']>, p: Point): boolean {
    return this.overCastLine(p) && (d.fan !== true || d.startY - p.y >= handBandHeight(this.size) / 2);
  }

  /** The key of the dragged card, while letting go of it now would cast it. */
  private castingNow(): string | undefined {
    const d = this.drag;
    const actor = d && this.actors.get(d.key);
    if (d?.mode !== 'cast' || d.at === undefined || actor === undefined) return undefined;
    if (this.pointer === undefined) return undefined;   // off the canvas, where `at` is only the last place seen
    return this.meansCast(d, d.at) && this.canCast(actor) ? d.key : undefined;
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
      if (isHeld(actor)) { actor.hold({ ...p, layer: 3 }); continue; }
      actor.animateTo(p, this.reducedMotion ? 0 : durationMs);
    }
    this.relayFan(durationMs);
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

  /** On its way somewhere, so not to be picked up. One that is only falling to where a
   *  player put it can be caught again. */
  private inFlight(actor: CardActor): boolean {
    return actor.travelling && !this.airborne.has(actor.key);
  }

  private liftCard(id: Id, actor: CardActor, press: Point): CardLift {
    // Measured where it will be held, not where it lies: so it rises straight up, and is back
    // over the same place when the pointer is back where it was pressed.
    const from = this.tableAt(press, MOVE_LIFT) ?? actor.pos;
    const lift: CardLift = {
      home: this.held.get(id) ?? this.spots[id] ?? onGrid(this.onMyBoard(actor.pos)),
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

  /** Where a lifted card is with the pointer at `p`: it goes as far as the pointer does at its
   *  height, up to the edge of my board. */
  private heldAt(p: Point, { grab, home }: CardLift): Spot {
    const at = this.tableAt(p, MOVE_LIFT);
    return at === undefined ? home : this.onMyBoard({ x: at.x + grab.x, y: at.y + grab.y });
  }

  /** The place on my board nearest to a table point, not on the grid. */
  private onMyBoard(world: Point): Spot {
    const state = this.shownState!;
    const seat = state.me.playerId;
    return { seat, ...wholeOnBoard(worldToSpot(seatLayouts(state), seat, world)) };
  }

  /** Let a card fall to a spot and tell the table. It waits there for the bridge's word, or
   *  goes back to where the table has it. False if it could not be sent. */
  private putDown(id: Id, spot: Spot): boolean {
    this.held.set(id, spot);
    if (this.ghosts.has(id)) this.setGhost(id, spot);
    this.relayBoard(MOVE_FALL_MS);
    const sent = this.onMoveCard?.(id, spot.u, spot.v, true);
    if (sent === undefined) return false;
    const giveUp = (): void => { if (this.held.get(id) === spot) this.letGo(id); };
    sent.catch(giveUp);
    this.after(DROP_CONFIRM_MS, giveUp);
    return true;
  }

  /** Back to where the table has the card. */
  private letGo(id: Id): void {
    if (!this.held.delete(id)) return;
    if (this.ghosts.has(id)) this.setGhost(id, this.spots[id]);
    this.relayBoard(DRAG_HOME_MS);
  }

  /** A cancelled move goes back to where it started, for every seat: the others
   *  have followed the card, so they are told. Offline, the layout that comes with
   *  the reconnect settles it. */
  private undoMove(id: Id, lift: CardLift): void {
    const state = this.latestState;
    if (lift.relayed && state !== undefined && isMovable(state, state.me.playerId, id)) {
      this.putDown(id, lift.home);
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
    if (this.feltOrder.includes(key)) this.orderFelt([...this.feltOrder.filter(k => k !== key), key]);
  }

  /** The table point under a screen point, at some height above the felt. Aimed first:
   *  between frames the director's camera may be ahead of the one last drawn with. */
  private tableAt(p: Point, height = 0): Point | undefined {
    this.world.setCamera(this.director.cameraShot(), this.size);
    return this.world.toWorld(p, height);
  }

  /** The screen point of a table point; aimed first, as `tableAt` is. */
  private screenAt(p: Point): Point | undefined {
    this.world.setCamera(this.director.cameraShot(), this.size);
    return this.onScreen(p);
  }

  /** The §4.2 chalk line, redrawn each frame of a moved point drag: subject's
   *  projected centre → pointer, arrowhead at the pointer. Cleared otherwise. */
  private drawDragLine(): void {
    const g = this.dragLine.clear();
    const d = this.drag;
    if (d === undefined || !d.moved || d.mode !== 'point' || this.pointer === undefined) return;
    const actor = this.actors.get(d.key);
    if (actor === undefined) return;
    const from = centreOf(this.screenBounds(actor));
    if (from !== undefined) this.tether(g, from, this.pointer, d.color, true);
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
   *  Move mode: the card falls to the grid point nearest to it (putDown). */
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
      if (!this.putDown(d.objectId, onGrid(this.heldAt(p, d.lift)))) this.letGo(d.objectId);
      return;
    }
    const actor = this.actors.get(d.key);
    if (actor === undefined) return;
    if (this.overCastLine(p)) {
      // Only under the ask it was picked up for: a discard asked since would take the click.
      if (d.mode === 'cast' && this.meansCast(d, p) && this.canCast(actor)) this.onObjectClick?.(d.objectId);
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
      if (isHeld(actor)) this.putInRow(actor, this.painted!.shot);
      this.relayHand(DRAG_HOME_MS);
      this.restackHand();
    }
    const home = this.homeOf(actor);
    if (isHeld(actor)) actor.alpha = this.dimAlpha(actor.space, home, this.focusedPlayerId(this.shownState!));
    actor.animateTo(home, DRAG_HOME_MS);
  }

  /** What a point-drag release landed on, as an id the shared affordance/intent
   *  layer can judge (§5.1: "a nameplate, quadrant, or planeswalker/battle" —
   *  §5.3 blockers: the attacking creature). Precedence: a live candidate of the
   *  pending chooseTargets, topmost first (screen card → card of the pile → placard →
   *  felt card) → the placard of a player being attacked → a nameplate's player → any other actor
   *  hit → the quadrant's seat. The legality check stays with pointTarget/the intent
   *  buffer — an off-target drop records an intent that expires harmlessly.
   *  So a card of the pile that is no candidate leaves the drop to a placard beneath it,
   *  unlike a click: a drag was aimed at something, and the player is all it can mean.
   *  Among overlapping cards the first one in `actors` wins, and a card is hit anywhere
   *  in its box. Neither is what is drawn on top, nor what `pick` says. Both are for the
   *  cards of the pile, and under the free camera for all on the table (`cardsForDrop`).
   *  `attacking`: the drag is one of my attackers looking for its defender. */
  private dropTargetAt(p: Point, sourceId: Id, attacking = false): Id | undefined {
    const pending = this.currentPrompt?.pending;
    const candidates = pending?.kind === 'chooseTargets' ? new Set(pending.candidates) : undefined;
    const onPlacard = this.placardTargetAt(p, attacking);
    let anyHit: Id | undefined;
    for (const a of this.cardsForDrop(p)) {
      if (a.objectId === undefined || a.objectId === sourceId) continue;
      if (candidates?.has(a.objectId) === true
        && (onPlacard === undefined || a.space === 'screen' || inPile(a.placement))) return a.objectId;
      anyHit ??= a.objectId;
    }
    if (onPlacard !== undefined) return onPlacard;
    const state = this.director.presented;
    const w = this.tableAt(p);
    if (state !== undefined && w !== undefined) {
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

  /** The cards a drop at a screen point may be for, the likeliest first. A turned card's
   *  box reaches far over its neighbors, and that of one which runs past the eye over most
   *  of the screen, so under the free camera a card on the table goes by its own outline.
   *  So do the pile at the table's center and my hand's fan, whose cards hide most of each
   *  other: only the one seen there counts, never one buried under it. The pile comes after
   *  what is on the screen, the mirrors too, and before the rest. The fan is over the pile, and
   *  its top card counts there like one of the row. */
  private cardsForDrop(p: Point): CardActor[] {
    const { pose } = this.director.cameraShot();
    this.world.setCamera(this.director.cameraShot(), this.size);
    const outlined = this.world.cardsAt(p).flatMap(key => this.actors.get(key) ?? []);
    const boxed = [...this.actors.values()].map(a => this.stackMirrors.get(a.key) ?? a)
      .filter(a => (a.space === 'screen' || pose === undefined) && anchorContains(this.screenBounds(a), p));
    const onTable = pose === undefined ? boxed.filter(a => a.space === 'world') : outlined;
    const pile = outlined.filter(a => inPile(a.placement)).slice(0, 1);
    const fan = outlined.filter(a => this.inRow(a)).slice(0, 1);
    if (pose === undefined && pile.length === 0 && fan.length === 0) return boxed;
    return [...boxed.filter(a => a.space === 'screen'), ...fan, ...pile,
      ...onTable.filter(a => !inPile(a.placement) && !this.inRow(a))];
  }

  /** The player whose placard is at a screen point, if they can be picked there: the
   *  pending chooseTargets wants them, or, before it has come, an attacker is being
   *  dragged at them. Any other press on a placard goes to whatever is under it. */
  private placardTargetAt(p: Point, attacking = false): Id | undefined {
    const state = this.director.presented;
    if (state === undefined) return undefined;
    const w = this.tableAt(p);
    if (w === undefined) return undefined;
    const player = this.seatsNow(state).find(s => rectContains(s.placard, w))?.player;
    if (player === undefined) return undefined;
    const pending = this.currentPrompt?.pending;
    const wanted = pending?.kind === 'chooseTargets' ? pending.candidates.includes(player.id)
      : attacking && player.id !== state.me.playerId && !isOut(player);
    return wanted ? player.id : undefined;
  }

  private handleActorOver(
    actor: CardActor, e: Pick<FederatedPointerEvent, 'pointerType' | 'buttons'>, inFan = false,
  ): void {
    // The hover lift and the preview are the mouse's alone: a finger is only ever over
    // what it presses, and a pen that leaves would let the hover stick.
    if (e.pointerType !== 'mouse') return;
    if (this.quickTapPicked !== undefined) {
      if ((e.buttons & 1) !== 0) this.quickTapPick(actor);   // sweeping
      return;
    }
    if (this.look.active) return;
    if (this.drag?.moved === true) return;   // a dragged card crossing others pops nothing
    if (actor.objectId === undefined || !actor.placement.faceUp) return;
    // Hand cards read via the in-place raise (§9) — no corner preview, and no wait:
    // the lift is small, local, and never covers what you are looking at, so it
    // costs nothing to have it on hover.
    if (isHandCard(actor) && !inFan) { this.raiseHand(actor); return; }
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
    this.repaint = true;   // the arrows of the combat and of the stack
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
    if (this.look.active) return;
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

  /** Show the corner preview for a card outside the row and (re)arm its dismissal grace. It goes
   *  beside the drawing the pointer is on. */
  private showPreview(actor: CardActor): void {
    const anchor = this.actorAnchor(this.pointedDrawing(actor));
    if (anchor === undefined) return;
    if (this.previewActorKey !== actor.key) this.previewEarned = false;
    this.previewActorKey = actor.key;
    this.previewGrace = HOVER_GRACE_MS;
    this.onObjectHover?.(actor.objectId, anchor);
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

  /** The topmost card at a screen point, your own hand and face-down ones included. For a
   *  mirror, the card it shows. */
  private cardAt(p: Point): CardActor | undefined {
    const onScreen = this.screenCardAt(p);
    if (onScreen !== undefined) return onScreen;
    const hit = this.world.pick(p);
    return hit?.kind === 'card' ? this.actors.get(hit.key) : undefined;
  }

  /** The same among those off the table, which are drawn over it. */
  private screenCardAt(p: Point): CardActor | undefined {
    const byView = new Map<unknown, CardActor>();
    for (const a of [...this.actors.values(), ...this.stackMirrors.values(), ...this.carouselActors.values()]) {
      if (a.space === 'screen') byView.set(a.view, a);
    }
    const topDown = [this.carouselLayer, this.screenActors]
      .flatMap(layer => [...layer.children].reverse().map(view => byView.get(view)));
    const onScreen = topDown.find(a => a !== undefined
      && a.view.eventMode !== 'none' && anchorContains(a.hitBounds(), p));
    return onScreen !== undefined && this.stackMirrors.get(onScreen.key) === onScreen
      ? this.actors.get(onScreen.key) : onScreen;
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
      const actor = this.stackMirrors.get(key) ?? this.actors.get(key);
      if (actor?.space === 'screen') this.screenActors.addChild(actor.view);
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
    this.raiseAfterLook();
    if (this.hoveredKey !== undefined) {
      const actor = this.actors.get(this.hoveredKey);
      // A card that has left the hand gets no pointerout, and only a hand card's
      // footprint can be asked of the actor, so that is settled first.
      if (actor === undefined || !isHandCard(actor)
          || this.pointer === undefined || !anchorContains(actor.hitBounds(), this.pointer)) {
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
        && (over === undefined || !this.readsByPanel(over) || p === undefined || !this.isOn(over, p))) {
      this.trackCard(undefined);
      this.lostCardAt = p;
    }
    if (this.pointerOverKey === undefined && p !== undefined && this.lostCardAt === p) {
      const next = this.cardAt(p);
      if (next !== undefined && this.readsByPanel(next) && this.isOn(next, p)) this.trackCard(next.key);
    }
    const onPanel = this.onPreviewPanel();
    this.countRest(dtMs, onPanel);
    if (this.previewActorKey !== undefined) {
      const actor = this.actors.get(this.previewActorKey) ?? this.carouselActors.get(this.previewActorKey);
      const onCard = actor !== undefined && p !== undefined && this.isOn(actor, p);
      if (actor === undefined || !this.readsByPanel(actor)) this.hidePreview();   // card gone → drop now
      else if (!this.altHeld && !this.previewEarned) this.hidePreview();
      else if (onCard || onPanel) this.previewGrace = HOVER_GRACE_MS;
      else if ((this.previewGrace -= dtMs) <= 0) this.hidePreview();
    }
  }

  /** Raise the card of the row under the pointer after a look; a mouse drifts as its button
   *  comes up, so wherever it is in the next frame. A card that comes under a still pointer in
   *  any other way stays down. */
  private raiseAfterLook(): void {
    if (!this.lookEnded) return;
    this.lookEnded = false;
    const card = this.pointer !== undefined ? this.screenCardAt(this.pointer) : undefined;
    if (card !== undefined && this.inRow(card)) this.handleActorOver(card, { pointerType: 'mouse', buttons: 0 });
  }

  /** A card that reads by the preview panel: any face-up one outside my hand, and there one
   *  with a drawing in the fan, for a pointer on it (`isOn`). In the row it lifts instead. */
  private readsByPanel(a: CardActor): boolean {
    return a.objectId !== undefined && a.placement.faceUp && (!isHandCard(a) || this.handMirrors.has(a.key));
  }

  /** Whether the pointer is still on a card that reads by the panel, in either drawing of
   *  it; for my hand, in the fan. */
  private isOn(actor: CardActor, p: Point): boolean {
    const inFan = this.handMirrors.get(actor.key);
    if (inFan !== undefined) return this.isOnDrawing(inFan, p);
    const mirror = this.stackMirrors.get(actor.key);
    return this.isOnDrawing(actor, p) || (mirror !== undefined && this.isOnDrawing(mirror, p));
  }

  /** In its box, or under the free camera, where a box can be far larger than the card, and
   *  in the pile or my hand's fan, where it holds most of the cards on top, on the card
   *  itself. The row is over the fan. */
  private isOnDrawing(actor: CardActor, p: Point): boolean {
    const { layer = 0 } = actor.placement;
    if (actor.space === 'screen' || (this.director.cameraShot().pose === undefined && layer === 0)) {
      return anchorContains(this.screenBounds(actor), p);
    }
    if (layer === 2 && this.screenCardAt(p) !== undefined) return false;
    const hit = this.world.pick(p);
    return hit?.kind === 'card' && hit.key === actor.key;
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
   *  world actors project through it, the screen-space hand does not. Under the free
   *  camera, only what the window shows of it. */
  private actorAnchor(actor: CardActor): ScreenAnchor | undefined {
    const box = this.screenBounds(actor);
    if (box === undefined || actor.space === 'screen' || this.director.cameraShot().pose === undefined) return box;
    return clipToWindow(box, this.size);
  }

  private handleFeltTap(e: FederatedPointerEvent): void {
    if (this.dragSwallowsTap) { this.dragSwallowsTap = false; return; }
    if (this.quickTapPicked !== undefined) return;
    if (e.button === 2) return;
    const state = this.director.presented;
    if (state === undefined) return;
    // The tap arrives in screen space; unproject it to hit-test the quadrants.
    const local = this.tableAt({ x: e.global.x, y: e.global.y });
    if (local === undefined) return;
    // §5.2: a nameplate or placard is a click target while its player is a
    // chooseTargets candidate ("Select defender", targeted removal at a player).
    // Plates are furniture, which is no hit of its own, so the tap comes as one on the
    // felt — catch it here before the camera-focus read. Precise on purpose: only the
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
    if (seat < 0) return;
    this.look.spend();   // or the right button still held would take the camera straight back
    (this.onFocusSeat ?? ((d: number) => this.director.focusSeat(d)))(seat);
  }

  /** The on-screen rect of the actor rendering `objectId`, if any — the anchor
   *  for a DOM prompt surface pinned to its subject (§5.4 chooseAbility). While the
   *  stack pile on the screen is hidden, a card of it gives its place in the pile on the
   *  table: the surface would follow the other off screen. */
  anchorFor(objectId: Id): ScreenAnchor | undefined {
    const actor = this.actorByObject(objectId);
    if (actor === undefined) return undefined;
    return this.actorAnchor(this.shownDrawing(actor));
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
    if (over?.objectId !== undefined && PUBLIC_ZONES.has(over.placement.zone)) {
      return { card: over.card?.id ?? over.objectId };   // an ability's card is its source
    }
    if (this.isOverRow()) return undefined;
    const hit = this.world.pick(pointer);
    if (hit?.kind === 'card' && this.actors.get(hit.key)?.placement.zone === 'hand') return undefined;
    const at = this.tableAt(pointer);
    return at !== undefined ? worldToSeatPoint(seatLayouts(state), at) : undefined;
  }

  /** Draw a ping's ripple in the pinger's seat color. A card with no place on the
   *  felt (one already gone) ripples on their placard.
   *  Information, not juice, so reduced motion does not silence it. Nothing in a
   *  hidden tab: the ticker is stopped there, so ripples would pile up and all
   *  play at once on return. */
  showPing(ping: Ping, state: GameState): void {
    if (typeof document !== 'undefined' && document.hidden) return;
    const { target } = ping;
    const world = 'card' in target
      ? this.worldPointOf(target.card) ?? this.seatPoint(ping.playerId, state)
      : seatPointToWorld(seatLayouts(state), target);
    if (world !== undefined) this.world.effects.pingRipple(world, seatColor(state, ping.playerId));
  }

  /** §14: keep everything that must be seen in shot — pull back to the whole table
   *  while any of it sits off-screen under the pinned/followed view, and ease back
   *  once it's all visible again. Three orthogonal sources of "must be seen":
   *   • the current prompt's named objects (forced choices / combat declaration) —
   *     what *you* must see to act; and
   *   • every target of anything on the stack — a cross-battlefield effect (the
   *     active player casting removal at another seat's creature while you follow the
   *     caster) that would otherwise resolve off-screen. A target on the framed
   *     board is already in shot, so a same-seat effect never widens the lens; and
   *   • the four placards, where they make room for the stack while it holds anything: a
   *     long row moves them so far apart that a seat's view would cut the outer ones off,
   *     or have them under the viewport panel.
   *  Recomputed on every prompt change *and* every state transition, and when the log or
   *  the stack's mirror takes room or gives it back, so the pull-back
   *  tracks the live stack and never outlives its reason (the spell resolves off the
   *  stack → its target drops out → the lens returns to the pin/follow). Screen-space
   *  objects (your hand) are always visible, and so is the stack, which the screen shows
   *  when it is asked for: the row at the 3D table's center widens no view by itself, nor does
   *  the hand's fan at its edge. Only felt anchors — a permanent's placement or a placard —
   *  contribute points. */
  private syncCameraFocus(): void {
    const state = this.shownState;
    const pts: Point[] = [];
    const prompt = this.currentPrompt;
    if (prompt?.pending !== undefined) {
      const ids = new Set(promptObjectIds(prompt));
      for (const a of this.actors.values()) {
        if (a.objectId !== undefined && a.space === 'world' && !isHandCard(a) && !inPile(a.placement) && ids.has(a.objectId)) {
          pts.push({ x: a.placement.x, y: a.placement.y });
        }
      }
    }
    if (state !== undefined) {
      for (const tid of stackTargetIds(state.stack)) {
        if (this.actorByObject(tid)?.placement.zone === 'stack') continue;
        const p = this.worldPointOf(tid) ?? this.seatPoint(tid, state);
        if (p !== undefined) pts.push(p);
      }
      if (state.stack.length > 0) {
        for (const { placard: { x, y, w, h } } of slideSeats(seatLayouts(state), this.slideTarget())) {
          pts.push({ x, y }, { x: x + w, y }, { x, y: y + h }, { x: x + w, y: y + h });
        }
      }
    }
    this.director.keepVisible(pts);
  }

  // ── the free camera: W A S D, the wheel, and the right button held on the table ──

  /** A frame of the whole table. The look comes first, so the frame shows it. */
  private tick(dtMs: number): void {
    this.stepLook(dtMs);
    this.director.tick(dtMs);
  }

  private stepLook(dtMs: number): void {
    const { active, flying, settling } = this.look;
    if (!active && !flying && !settling) return;
    // Only a look, a key or the wheel takes the free camera from a view. An eye that was coming
    // to rest when the camera was taken away does not, nor does the next look finish that.
    if (!active && !flying && !this.director.isFree()) { this.look.spend(); return; }
    if (active || flying) this.hidePreview();   // its card moves away under it
    if (active) this.lowerHand();
    const pose = this.look.step(dtMs, this.director.lookFrom(), {
      bounds: EYE_BOUNDS, viewport: this.size, reducedMotion: this.reducedMotion,
    });
    if (pose === undefined) return;
    this.director.setFreePose(pose);
    this.dwellMs = Math.min(this.dwellMs, 0);   // a card it brings under the pointer opens no preview yet
  }

  /** A button went down on the canvas; whether a look may come of it. */
  private lookDown(e: { button: number; pointerType: string }, p: Point): boolean {
    this.look.clear();
    this.lookEnded = false;
    if (e.button !== 2 || e.pointerType !== 'mouse') return false;
    this.look.press(p);
    return true;
  }

  /** The pointer moved, or a second button went down or up; whether it looks around now. */
  private lookMove(e: { buttons: number }, p: Point): boolean {
    const { active } = this.look;
    this.look.move(p, e.buttons);
    if (active && !this.look.active) this.findCardAfterLook();
    return this.look.active;
  }

  private endLook(): void {
    if (this.look.active) this.findCardAfterLook();
    this.look.end();
  }

  /** The pointer may be on another card now. Pixi has told of it already, or will tell only
   *  when the pointer moves: so `verifyHover` looks. */
  private findCardAfterLook(): void { this.lostCardAt = this.pointer; this.lookEnded = true; }

  /** A key went down or up, by its place on the keyboard; whether the look takes it. */
  lookKey(code: string, down: boolean): boolean { return this.look.key(code, down); }

  /** The look's keys act no more until pressed again: their releases may not be heard. */
  releaseLookKeys(): void { this.look.releaseKeys(); }

  /** The turn a seat is viewed with: from its own side on the 3D table. */
  private facingOfSeat(display: number): number {
    if (this.latestState === undefined) return 0;
    const seat = seatLayouts(this.latestState)[display];
    return seat === undefined ? 0 : seatFacing(seat);
  }

  // ── camera controls (design §7.3), delegated to the director ──────────────────

  // Each ends a look, or the button still held would take the camera straight back.
  focusSeat(display: number): void { this.look.spend(); this.director.focusSeat(display); }
  showTable(): void { this.look.spend(); this.director.showTable(); }
  /** Back to following the turn, and at once as far back as the stack and the prompt need. */
  releaseCamera(): void {
    this.look.spend();
    this.director.releaseCamera();
    this.syncCameraFocus();
  }

  /** Release the camera if it is free, or a look or a key of its is held. False when none is so. */
  leaveFreeCamera(): boolean {
    if (!this.look.held && !this.look.flying && !this.director.isFree()) return false;
    this.releaseCamera();
    return true;
  }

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
    if (this.shownState !== undefined) this.syncCameraFocus();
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
   *  Goes through `layoutKeyed` so an adopted stack actor is found by its real key. On the
   *  3D table the stack's part is the mirrors', and the pile there stays as it is. */
  private relayScreen(durationMs: number): void {
    const state = this.shownState;
    if (state === undefined) return;
    // Refresh the cached fan so the per-frame end-fade tracks the new offset/inset.
    this.handFan = layoutHandFan(state.me.hand.length, this.handOffsetNow(), this.size, this.rightInset);
    const placed = layoutKeyed(state, this.spots, this.size, this.stackLinks, this.rightInset, this.spreadStack,
      this.handFan.offset, this.shownHandOrder(), this.stackShown);
    for (const [key, p] of placed) {
      if (p.space !== 'screen') continue;
      const actor = this.stackMirrors.get(key) ?? this.actors.get(key);
      if (actor?.space === 'screen') actor.animateTo(p.placement, durationMs);
    }
    this.relayFan(durationMs);
  }

  /** Tuck the stack pile away past the right edge, or bring it back. */
  setStackHidden(hidden: boolean): void {
    this.stackHidden = hidden;
    this.relayStackPile();
    if (this.shownState !== undefined) this.syncCameraFocus();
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
   *  may be on the panel, or on the card as it slides away; on the pile of the 3D table,
   *  which stays, nothing changes. */
  private dropStackHover(): void {
    const { pointer } = this;
    const onStack = (key: string | undefined): boolean => {
      const actor = key !== undefined ? this.actors.get(key) : undefined;
      if (actor?.placement.zone !== 'stack') return false;
      return !(inPile(actor.placement) && pointer !== undefined && this.isOnDrawing(actor, pointer));
    };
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

  // ── furniture ─────────────────────────────────────────────────────────────────

  /** Rebuild the furniture for a new state or prompt. */
  private drawFurniture(state: GameState): void {
    this.commanders.remember(state);
    const seats = this.seatsNow(state);
    const ghosts = [...this.ghosts].flatMap(([id, spot]) => {
      const at = spotToWorld(seats, spot);
      return at === undefined ? [] : [{ at, lean: this.actors.get(id)?.placement.rotation ?? 0 }];
    });
    const model = buildFurniture(
      { state, seats, commanders: this.commanders, prompt: this.currentPrompt, ghosts }, measureLabel);
    this.placards = model.placards;
    this.world.setFurniture(model);
  }

  /** §12 scene accessor — real actor positions + the live camera for the harness.
   *  `animating` is the director's "board caught up" signal (§6.4), or a card
   *  sliding to a new spot, which the director knows nothing about, or a stack card in
   *  either of its drawings on the 3D table, or the placards making room for the pile there,
   *  or my hand's fan there moving or fading in, or text on that table that is still to be
   *  made sharp, or its room's furniture still to come. */
  scene(): NightScene {
    const actors: SceneActor[] = [];
    for (const a of this.actors.values()) {
      const mirror = this.stackMirrors.get(a.key);
      const screen = this.screenBounds(mirror ?? a);
      const inFan = this.handMirrors.get(a.key);
      const world = mirror !== undefined ? this.screenBounds(a) : inFan && this.screenBounds(inFan);
      actors.push({
        key: a.key, objectId: a.objectId, zone: a.placement.zone, ownerId: a.placement.ownerId,
        x: a.pos.x, y: a.pos.y, height: a.stanceNow.height, faceUp: a.placement.faceUp,
        animating: a.animating || mirror?.animating === true || inFan?.animating === true,
        ...(screen !== undefined && { screen }),
        ...(world !== undefined && { world }),
      });
    }
    const view = this.director?.cameraView() ?? { kind: 'table' as const };
    const shot = this.director?.cameraShot();
    const { preset, pose } = shot ?? { preset: camera({ kind: 'table' }, this.size) };
    // Aimed first, as in `tableAt`: a camera just moved makes the text unsharp at once.
    if (shot !== undefined) this.world.setCamera(shot, this.size);
    return {
      actors,
      placards: this.placards,
      arrows: this.arrows,
      stackShown: this.stackShown,
      pickAt: p => this.cardAt(p)?.key,
      toScreen: p => this.screenAt(p),
      setPose: pose => { this.director.setFreePose(pose && { ...pose, viewOffset: { x: 0, y: 0 } }); },
      animating: (this.director !== undefined && !this.director.settled)
        || [...this.actors.values()].some(a => (a.placement.zone === 'battlefield' && a.travelling)
          || (inPile(a.placement) && a.animating))
        || (this.director !== undefined && this.slide.now !== this.slideTarget())
        || [...this.stackMirrors.values(), ...this.handMirrors.values()].some(a => a.animating)
        || this.fanFade !== this.fanFadeTarget()
        || this.world.sharpening || this.world.loading,
      camera: {
        view: view.kind === 'table' ? 'table' : `seat:${view.seat}`,
        x: preset.x, y: preset.y, scale: preset.scale,
        ...(pose !== undefined && { pose: { eye: pose.eye, yaw: pose.yaw, pitch: pose.pitch, fovY: pose.fovY } }),
        ...(this.director?.isFree() === true && { free: true }),
      },
    };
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
    this.screenEffects.clear();
    this.timers = [];
    for (const a of this.actors.values()) a.destroy();
    this.actors.clear();
    for (const a of this.stackMirrors.values()) a.destroy();
    this.stackMirrors.clear();
    for (const a of this.handMirrors.values()) a.destroy();
    this.handMirrors.clear();
    for (const a of this.carouselActors.values()) a.destroy();
    this.carouselActors.clear();
    try {
      this.world?.destroy();
      this.textures?.destroy();
      this.screenTextures?.destroy();
    } finally {
      this.app?.destroy(true, { children: true });
    }
  }
}

/** One of my own hand cards, in the row or held over the 3D table; an opponent's lie on
 *  the felt. */
function isHandCard(a: CardActor): boolean {
  return (a.space === 'screen' || isHeld(a)) && a.placement.zone === 'hand';
}

/** How high above the felt a placement has a card. */
const heightOf = ({ stance }: ActorPlacement): number => stance?.height ?? 0;

/** The spot on the grid nearest to a place on a board. The bridge would put the card there
 *  too, so its word on a drop is the very spot that was sent. */
const onGrid = ({ seat, u, v }: Spot): Spot => ({ seat, ...snap(u, v) });

/** The radius of a printed card's corners, of its width: 3 of 63 mm. */
const CARD_CORNER = 3 / 63;

/** In the pointer's hold over the 3D table. */
const isHeld = (a: CardActor): boolean => a.placement.layer === 3;

/** In the pile at the 3D table's center. */
const inPile = ({ layer }: ActorPlacement): boolean => layer === 1;

const between = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** How far along the way from `from` to `to` a rectangle begins, 0 to 1; 1 when it is not met. */
function meets(from: Point, to: Point, r: Rect): number {
  let enter = 0, leave = 1;
  for (const [a, b, lo, hi] of [[from.x, to.x, r.x, r.x + r.w], [from.y, to.y, r.y, r.y + r.h]] as const) {
    if (a === b) {
      if (a <= lo || a >= hi) return 1;
      continue;
    }
    const [t0, t1] = [(lo - a) / (b - a), (hi - a) / (b - a)];
    enter = Math.max(enter, Math.min(t0, t1));
    leave = Math.min(leave, Math.max(t0, t1));
  }
  return enter < leave ? enter : 1;
}

/** Where an attacker's short pointer ends that starts at `from`: toward `target`, and no
 *  farther than the first placard. */
function pointerEnd(target: Point, from: Point, placards: readonly Rect[]): Point {
  const reach = ATTACK_POINTER / Math.hypot(target.x - from.x, target.y - from.y);
  return between(from, target, Math.min(reach, ...placards.map(r => meets(from, target, r))));
}

/** Where an attack that starts at `from` ends: just short of a card, so that the faces meet
 *  edge-on, or of the first of these placards on the way. A placard is flat, so a card that
 *  lunges there raps on the plate itself. `target` is the middle of what is attacked.
 *  Undefined when there is hardly any way to go. */
function shortOf(target: Point, from: Point, isPlayer: boolean, placards: readonly Rect[]): Point | undefined {
  const len = Math.hypot(target.x - from.x, target.y - from.y);
  const met = placards.map(r => meets(from, target, r)).filter(t => t < 1);
  const reach = Math.min(isPlayer ? len : len - 58, ...met.map(t => t * len - 14));
  return reach >= 8 ? between(from, target, reach / len) : undefined;
}

/** The centre of an on-screen bounding box (a projected actor face), if there is one. */
function centreOf(b: ScreenAnchor | undefined): Point | undefined {
  return b && { x: b.left + b.width / 2, y: b.top + b.height / 2 };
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

/** Which way a placed card faces on the 3D table. A card in a pile or a hand there
 *  faces the seat it belongs to, one of the stack its controller; one off the table faces me. */
function facingOf({ space, objectId, placement }: PlacedActor, state: GameState, seats: readonly SeatLayout[]): number {
  if (space === 'screen') return 0;
  if (inPile(placement)) {
    const item = state.stack.find(i => stackObjectId(i) === objectId);
    return item === undefined ? 0 : stackFacing(state, seats, item);
  }
  if (placement.zone === 'battlefield' && objectId !== undefined) return cardFacing(state, seats, objectId);
  const seat = seats.find(s => s.player.id === placement.ownerId);
  return seat === undefined ? 0 : seatFacing(seat);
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
