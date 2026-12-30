// CardActor (design §6.1). One persistent actor per object, keyed by the stable
// UUID (§3), living in a single flat scene — NOT inside a zone container, so it
// can animate from one zone to another. Holds a current transform and a
// duration-based tween toward a target; the director (§6.3) assigns the tween's
// duration per step and advances its own clock in lockstep, so an actor's motion
// completes exactly when the director advances `presented` — no exponential
// chase, so snap (duration 0) and burst-compression are both exact.
//
// Perspective (T4): the actor's transform (x, y, rotation, scale) lives in its own
// *space* (world for the felt, screen for the hand) — the tween, `pos`, and the §12
// harness all read it there. What the card looks like this frame is `pose()`, in the
// same space and in no renderer's terms. The world renderer draws the cards on the
// table from it and answers for where they are on the screen; `render(proj)` draws the
// others with the actor's own CardView2D, which a card that stays on the table never has.

import { Rectangle, type Container, type Texture } from 'pixi.js';
import type { Card } from '@night/core';
import { turnBetween } from '../camera/pose';
import { LYING, type Stance } from '../camera/stance';
import type { CardChrome, CardLayer, CardPose, HighlightSpec as HaloSpec } from './card-pose';
import { CardView2D } from './CardView2D';
import { identityColor } from './textures';
import { quadBounds } from './world/geometry';
import { TAP_ANGLE } from '../layout/world';
import type { ActorPlacement, ActorSpace, Transform } from '../layout/types';
import type { HighlightSpec, Projector, ScreenAnchor } from '../scene/interaction';

// Re-exported for existing importers; the definitions live in the Pixi-free
// layout/types (and scene/interaction) so those tiers stay headless.
export type { ActorPlacement, Transform } from '../layout/types';
export type { HighlightSpec } from '../scene/interaction';

const TWO_PI = Math.PI * 2;

// How brightly the affordance halo burns: a picked target glows harder and carries a
// wash in the band, so "chosen" reads across the table without a second kind of mark.
const RING_SELECTED_GAIN = 1.35;
const RING_SELECTED_FILL = 0.26;
const RING_DIM_GAIN = 0.42;    // an unpayable source (§7 `cantPay`) — present, not offered

// Hand hover-lift (§9), (translateY up + scale): a
// pointed-at hand card rises and enlarges so it
// reads in place. HOVER_LIFT is capped so the *bottom* edge never rises above rest
// — see handHoverLift — because a bottom edge sliding up out from under the pointer
// would drop the hover, lower the card, re-enter, and flicker.
const HOVER_GROW = 0.6;        // extra scale at full hover → 1.6× (legible in place)
const HOVER_LIFT = 0.26;       // upward shift, as a fraction of texH·scale. MUST stay
                               // ≤ HOVER_GROW/2 or the bottom edge rises above rest and
                               // the hover flickers (see handHoverLift + hover-lift.test).

/** ease-out cubic — cards decelerate into place (overshoot/spring is T4). */
const ease = (t: number): number => 1 - (1 - t) ** 3;

/** Where in a lunge's duration the strike lands: sin(π·p^0.72) peaks at
 *  p = 0.5^(1/0.72) — fast out, easier back. The scene delays the impact
 *  flash/number/shake by `duration × LUNGE_IMPACT_AT` so they land on the hit. */
export const LUNGE_IMPACT_AT = 0.5 ** (1 / 0.72);

/** The hand hover-lift transform at hover amount `amt` (0..1): the grown draw scale
 *  and the upward shift (own-space px). Kept pure + exported so the no-flicker
 *  invariant — the card's bottom edge never rises above its resting bottom — can be
 *  asserted without Pixi. */
export function handHoverLift(texH: number, scale: number, amt: number): { scale: number; lift: number } {
  return { scale: scale * (1 + HOVER_GROW * amt), lift: amt * HOVER_LIFT * texH * scale };
}

/** Shortest signed angular delta a→b, so a tween never spins the long way. */
function angleDelta(a: number, b: number): number {
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
}

/** What a tween moves. The stance is seen on the 3D table only. */
type Spot = Transform & Stance;

const spot = (): Spot => ({ x: 0, y: 0, rotation: 0, scale: 1, ...LYING });

export class CardActor {
  /** Draws the card off the table. Made on first use. */
  private view2d: CardView2D | undefined;
  private texture: Texture;                          // the face; also what sizes the card
  private highlightSpec: HighlightSpec | undefined;
  private chrome: CardChrome = { counters: [], tapped: false, faceDown: false };
  private chromeSig = '';                            // guards chrome rebuilds (like highlight)
  private readonly from = spot();
  private readonly current = spot();
  private readonly target = spot();
  /** The turns from `from` to `target`. Kept, not worked out each frame: near half a turn
   *  a rounding would send the card back the other way while its target moves. */
  private readonly span = { rotation: 0, yaw: 0 };
  private elapsed = 0;
  private duration = 0;        // ms; 0 ⇒ settled
  // ── §9 juice channels: each decays to 0 on its own, advanced every frame ──
  private arc = 0;             // upward bow of the current tween's path (own-space units)
  private leaving: CardLayer = 0;   // the layer it is flying from to the table, 0 ⇒ none
  private lastT = 1;           // last eased tween progress, for the arc sample
  private squash = 0;          // 0..1 landing squash (vertical compress + horizontal spread)
  private spin = 0;            // radians of rotation overshoot (tap/untap), decays
  private flashAmt = 0;        // 0..1 white impact flash
  private glowAmt = 0;         // 0..1 cast/colour glow
  private glowHold = 0;        // ms the glow holds at full before decaying (§9 cast flight)
  private glowColor = 0xffffff;
  private dying = false;       // destroy/sacrifice → ramp `mortis` toward 1
  private mortis = 0;          // 0..1 death desaturation + tip-over; eases back when !dying
  private chillAmt = 0;        // 0..1 exile cold-fade (§9): cold tint + half-fade in flight
  private chillHold = 0;       // ms the chill holds before easing off (the flight)
  private vanishing = false;   // counter (§9): the face hides while the shatter plays
  private vanishAmt = 0;       // 0..1 face/chrome fade-out
  private pendingTap = false;  // queued to be tapped: drawn tapped before the state says so
  private pendingTapAmt = 0;   // 0..1 turn toward the tapped pose, and the fade with it
  private readonly lungeVec = { x: 0, y: 0 };  // §9 combat damage: the punch, own-space units
  private lungeDur = 0;        // ms; 0 ⇒ at rest
  private lungeT = 0;
  private hoverAmt = 0;        // 0..1 hand hover-lift (eases toward hoverTarget)
  private hoverTarget = 0;     // the scene sets this: 1 while a hand card is pointed at
  private opacity = 1;
  private turn = 0;            // radians the card is turned now, toward `turnTo`
  private turnFrom = 0;
  private turnTo = 0;
  private offersClick = false;
  private backTexture: Texture | undefined;
  // What `render` draws may differ from what it last drew. Every mutator raises
  // it; `render` lowers it once nothing is left in motion. A new mutator, or a new
  // juice channel (`moving`), must join in or its change is never painted.
  private stale = true;
  /** The last pose was taken by another renderer, so `view2d` is out of date. */
  private drawnElsewhere = false;
  /** last placement, so scene() can report zone/owner/faceUp per §12 */
  placement: ActorPlacement = { x: 0, y: 0, rotation: 0, scale: 1, zone: 'battlefield', faceUp: true };
  /** the card this actor renders (undefined = a face-down back), so the scene can
   *  re-texture it when its Scryfall art decodes after first paint. */
  card: Card | undefined;
  /** which coordinate space the actor currently lives in (§7.1) — the scene
   *  reparents world↔screen when this changes across a transition. */
  space: ActorSpace = 'world';

  /** The object this actor currently *is*, which the scene re-syncs on every
   *  transition (`card` above travels with it). Not readonly, and that is the
   *  whole point: an actor's key is stable but the object under it is not.
   *  A stack actor adopted onto a stable id (§3/§6.1 `stackLink`) is born
   *  carrying the *stack item's* card id, then the spell resolves and the same
   *  key becomes a battlefield permanent with a different id. Freezing the id at
   *  construction left every id-keyed interaction — hover preview, click,
   *  affordance ring, targeting — aimed at an object that no longer exists, so
   *  an opponent's cast permanent quietly went dead on the felt while still
   *  drawing its correct art (Issues.txt #9, live-caught 2026-07-31). */
  objectId: string | undefined;

  constructor(
    readonly key: string,
    objectId: string | undefined,
    texture: Texture,
  ) {
    this.objectId = objectId;
    this.texture = texture;
  }

  private get ownView(): CardView2D {
    if (this.view2d === undefined) {
      this.view2d = new CardView2D(this.texture);
      this.view2d.view.alpha = this.opacity;
      this.view2d.view.cursor = cursorFor(this.offersClick);
    }
    return this.view2d;
  }

  /** The 2D view's container, which the scene parents and listens on while the card
   *  is off the table. On the table nothing may count on it. */
  get view(): Container { return this.ownView.view; }

  /** Whether a click on the card does anything: the pointer turns into a hand over it. */
  get clickable(): boolean { return this.offersClick; }
  set clickable(on: boolean) {
    this.offersClick = on;
    if (this.view2d !== undefined) this.view2d.view.cursor = cursorFor(on);
  }

  /** Opacity of the whole card: seat dimming, a fan's faded ends. */
  get alpha(): number { return this.opacity; }
  set alpha(alpha: number) {
    if (alpha === this.opacity) return;
    this.opacity = alpha;
    if (this.view2d !== undefined) this.view2d.view.alpha = alpha;
    this.stale = true;
  }

  /** Which way the card faces on the 3D table now: 0, or half a turn, or in between
   *  while it turns. A new facing is reached with the tween in progress, else at once. */
  get facing(): number { return this.turn; }
  set facing(facing: number) {
    if (facing === this.turnTo) return;
    this.turnFrom = this.turn;
    this.turnTo = facing;
    if (this.duration <= 0) this.turn = facing;
    this.stale = true;
  }

  setTexture(texture: Texture): void {
    // Art-status changes re-set every actor's texture, nearly always to the same one.
    if (texture !== this.texture) {
      this.texture = texture;
      this.view2d?.setTexture(texture);
      this.stale = true;
    }
    this.refreshChrome();          // texture size drives badge placement; card may have changed
  }

  /** What the 3D table draws on the card's reverse; nothing without it. */
  get back(): Texture | undefined { return this.backTexture; }
  set back(back: Texture | undefined) {
    if (back === this.backTexture) return;
    this.backTexture = back;
    this.stale = true;
  }

  /** The card's native texture size (portrait table tier or the shorter art box). */
  private get texW(): number { return this.texture.width; }
  private get texH(): number { return this.texture.height; }

  /** Work out the battlefield art-box overlays (design T4): a P/T badge for
   *  creatures, a tap glyph when tapped. Only battlefield, face-up cards get chrome;
   *  the hand, stack and piles stay bare full-card faces. Guarded by a signature so
   *  the common no-change transition is a cheap string compare, and so `chrome` stays
   *  the same object until a view has something to rebuild. */
  private refreshChrome(): void {
    const p = this.placement;
    const card = this.card;
    const artbox = p.zone === 'battlefield' && p.faceUp && card !== undefined;
    const tapped = artbox && p.tapped === true;
    const w = this.texW;
    const h = this.texH;
    // Only creatures carry a P/T badge. XMage ships power/toughness as "0"/"0" for
    // lands and enchantments too, so gating on `power !== undefined` alone painted a
    // spurious "0/0" on every land — gate on the CREATURE type instead.
    const pt = artbox && card.types.includes('CREATURE')
      && card.power !== undefined && card.toughness !== undefined
      ? `${card.power}/${card.toughness}` : undefined;
    const counters = artbox ? counterLabels(card.counters) : [];
    // A stack card's printed text box isn't always what's resolving (an ability's
    // source lists all its abilities; a modal spell lists all its modes), so we lay
    // the actual effect over the box — the ability's rules, or the chosen mode(s)
    // (§9 T4). Undefined for plain spells: the printed box already is what resolves.
    const effect = p.zone === 'stack' && p.faceUp ? p.stackEffect : undefined;
    const effectSig = effect ? `${effect.label}~${effect.lines.join('¦')}` : '';
    const faceDown = !p.faceUp;
    const sig = `${artbox}|${tapped}|${faceDown}|${w}x${h}|${pt ?? ''}|${counters.join('  ')}|${effectSig}`;
    if (sig === this.chromeSig) return;
    this.chromeSig = sig;
    this.stale = true;
    this.chrome = {
      pt, ptEdge: pt !== undefined ? identityColor(card!) : undefined,
      counters, tapped, faceDown, stackEffect: effect,
    };
  }

  /** Store (or clear) the affordance highlight (§7). `pose` turns it into the halo
   *  a view draws; here we only latch the spec and note a change. */
  setHighlight(spec: HighlightSpec | undefined): void {
    if (sameHighlight(this.highlightSpec, spec)) return;
    this.highlightSpec = spec;
    this.stale = true;
  }

  /** Whether this actor currently offers a click affordance (drives the cursor). */
  get highlighted(): boolean { return this.highlightSpec !== undefined; }

  /** Whether the actor must be rendered again even under an unmoved camera. */
  get needsRender(): boolean { return this.stale; }

  /** Whether any time-driven channel is still short of its rest value. */
  private get moving(): boolean {
    return this.duration > 0 || this.squash > 0 || this.flashAmt > 0 || this.glowAmt > 0
      || this.chillAmt > 0 || this.spin !== 0 || this.lungeDur > 0
      || this.mortis !== (this.dying ? 1 : 0)
      || this.vanishAmt !== (this.vanishing ? 1 : 0)
      || this.pendingTapAmt !== (this.pendingTap ? 1 : 0)
      || this.hoverAmt !== this.hoverTarget;
  }

  /** The actor's current scale in its own space — the scene reads it when
   *  re-projecting a card across the world↔screen seam (§6.2). */
  get scaleNow(): number { return this.current.scale; }

  /** How the card is held on the 3D table now. */
  get stanceNow(): Stance {
    const { height, yaw, pitch } = this.current;
    return { height, yaw, pitch };
  }

  /** The actor's current turn as drawn on the 3D table, juice aside. */
  get yawNow(): number { return this.current.rotation + this.turn; }

  /** The live face texture — the shatter effect (§9 counter) cuts its shards
   *  from whatever the card is showing right now. */
  get faceTexture(): Texture { return this.texture; }

  /** A zone change sheds any zone-scoped juice: a card leaving the graveyard drops
   *  the death read (reanimation must not arrive grey and tipped), one leaving
   *  exile warms back up, a hidden (countered) face returns. Each channel then
   *  eases back to rest in `decayJuice` rather than popping. */
  private noteZone(zone: ActorPlacement['zone']): void {
    if (zone === this.placement.zone) return;
    this.stale = true;
    this.dying = false;
    this.chillHold = 0;
    this.vanishing = false;
  }

  /** On its way to the table, a card is still drawn over what it leaves. */
  private noteLayer(p: ActorPlacement): void {
    this.leaving = (p.layer ?? 0) === 0 ? this.placement.layer || this.leaving : 0;
  }

  /** Jump instantly to `p` — first sight, snap steps, or the reduced-motion cut. */
  snapTo(p: ActorPlacement): void {
    this.stale = true;
    this.noteZone(p.zone);
    this.placement = p;
    this.leaving = 0;
    Object.assign(this.target, spotOf(p));
    Object.assign(this.current, this.target);
    this.turn = this.turnTo;
    this.duration = 0;
    this.elapsed = 0;
    this.arc = 0;
    this.lastT = 1;
    this.refreshChrome();
  }

  /** Tween from the current transform to `p` over `durationMs` (0 ⇒ snap). The
   *  from-point is wherever the actor is *now*, so a tween interrupted mid-flight
   *  by the next step continues smoothly from its live position (§6.3). `arc` bows
   *  the path upward (§9 cast/draw), in the actor's own-space units. */
  animateTo(p: ActorPlacement, durationMs: number, arc = 0): void {
    this.stale = true;
    this.noteZone(p.zone);
    this.noteLayer(p);
    this.placement = p;
    Object.assign(this.target, spotOf(p));
    if (durationMs <= 0) { this.snapTo(p); return; }
    Object.assign(this.from, this.current);
    this.measureTurns();
    this.turnFrom = this.turn;
    this.duration = durationMs;
    this.elapsed = 0;
    this.arc = arc;
    this.lastT = 0;
    this.refreshChrome();   // chrome doesn't tween — it belongs to the whole card
  }

  /** Move where the card is going without restarting the clock, for a target that moves
   *  with the camera. At rest the card is there at once. In a tween the rest of the path
   *  moves along with the target, so the card still lands on time and never lags; keep the
   *  steps small, as each is seen in full. An equal placement changes nothing.
   *
   *  Give it the whole placement the layout made, as `{ ...p, stance }`. One without its
   *  `stackEffect`, followed by a `wear` that puts it back, changes the chrome twice a
   *  frame, and the table never rests. And leave out a card that a drag holds: that one is
   *  only seeded under the pointer, and a target that moves would take it from there. */
  follow(p: ActorPlacement): void {
    const old = this.placement;
    this.noteZone(p.zone);   // a new zone wakes it
    if (this.duration > 0) this.noteLayer(p);
    this.placement = p;
    this.refreshChrome();
    if (p.tapped !== old.tapped || (p.layer ?? 0) !== (old.layer ?? 0)) this.stale = true;
    const { from, current, target } = this;
    const to = spotOf(p);
    if (sameSpot(to, target)) return;
    this.stale = true;
    if (this.duration > 0) {
      const by = {
        x: to.x - target.x, y: to.y - target.y, rotation: angleDelta(target.rotation, to.rotation),
        height: to.height - target.height, yaw: turnBetween(target.yaw, to.yaw), pitch: to.pitch - target.pitch,
      };
      // Not the scale: moved along, a small one could fall below 0. It bends to the new target.
      for (const k of Object.keys(by) as (keyof typeof by)[]) { from[k] += by[k]; current[k] += by[k]; }
    } else {
      Object.assign(current, to);
    }
    Object.assign(target, to);
  }

  /** Take another actor's look and identity, as its second drawing: the face, the
   *  affordance, the glow and the stack effect are worked out once, on `from`. Where the
   *  card is, its opacity and its other juice stay its own. `face` is its own picture of
   *  the same face, if it needs one. */
  wear(from: CardActor, face = from.texture): void {
    this.card = from.card;
    this.objectId = from.objectId;
    const { faceUp, stackEffect } = from.placement;
    this.placement = { ...this.placement, faceUp, stackEffect };
    this.setTexture(face);   // and the chrome, from all of the above
    this.setHighlight(from.highlightSpec);
    this.clickable = from.clickable;
    if (this.glowAmt !== from.glowAmt || this.glowColor !== from.glowColor) this.stale = true;
    this.glowAmt = from.glowAmt;
    this.glowHold = from.glowHold;
    this.glowColor = from.glowColor;
  }

  /** Give it to whoever holds it: `p` says what it is and where it belongs, but it goes
   *  nowhere until it is sent. The holder says where it is, with `seedCurrent`. */
  hold(p: ActorPlacement): void {
    this.stale = true;
    this.noteZone(p.zone);
    this.placement = p;
    this.leaving = 0;
    Object.assign(this.target, spotOf(p));
    this.turn = this.turnTo;
    this.duration = 0;
    this.arc = 0;
    this.lastT = 1;
    this.refreshChrome();
  }

  private measureTurns(): void {
    this.span.rotation = angleDelta(this.from.rotation, this.target.rotation);
    this.span.yaw = turnBetween(this.from.yaw, this.target.yaw);
  }

  // ── §9 juice — one-shot impulses the scene fires off the event stream ─────────

  /** A landing squash on arrival (resolve/play): compress vertically, spread
   *  horizontally, spring back. `strength` 0..1 scales the depth of the squash. */
  land(strength = 1): void {
    this.squash = Math.max(this.squash, Math.min(1, strength));
    this.stale = true;
  }

  /** A rotation overshoot (tap/untap): the card turns a touch past its target and
   *  settles back — the §9 "overshoot ease" without disturbing the tween's target. */
  overshoot(rad: number): void { this.spin = rad; this.stale = true; }

  /** A cast/colour-identity glow that blooms then fades (§9 cast). `holdMs` keeps
   *  it at full — set it to the flight duration so the glow rides the whole arc
   *  instead of dying mid-air. */
  sparkGlow(color: number, holdMs = 0): void {
    this.glowColor = color;
    this.glowAmt = 1;
    this.glowHold = Math.max(this.glowHold, holdMs);
    this.stale = true;
  }

  /** A white impact flash (§9 combat damage). */
  sparkFlash(): void { this.flashAmt = 1; this.stale = true; }

  /** Begin the death read (§9 destroy/sacrifice): desaturate + tip over as the card
   *  falls to the graveyard. Ramps while dying; `revive()` (the scene fires it once
   *  the fall has landed, and any later zone change forces it) eases it back so the
   *  card never sits permanently grey and tipped in the pile — or worse, carries the
   *  death read to a zone it later moves to. */
  die(): void { this.dying = true; this.stale = true; }

  /** End the death read — mortis eases back to rest in `decayJuice`. */
  revive(): void { this.dying = false; this.stale = true; }

  /** The exile read (§9): cold-tinted and half-faded for `holdMs` (the flight off
   *  the table), then eases back so the pile's top card renders plainly. */
  chill(holdMs: number): void {
    this.chillAmt = 1;
    this.chillHold = Math.max(this.chillHold, holdMs);
    this.stale = true;
  }

  /** Hide the face/chrome while a counter's shatter plays (§9) — the shards are the
   *  card now. `unvanish()` brings it back (in the graveyard pile). */
  vanish(): void { this.vanishing = true; this.stale = true; }
  unvanish(): void { this.vanishing = false; this.stale = true; }

  /** Whether the card is shown as tapped ahead of the state. */
  get tapPending(): boolean { return this.pendingTap; }

  /** Show (or stop showing) a queued mana tap: turned to the tapped pose but
   *  see-through, where a real tap is solid and dimmed. Dropping it turns the
   *  card back. */
  setTapPending(on: boolean): void {
    if (on === this.pendingTap) return;
    this.pendingTap = on;
    this.stale = true;
  }

  /** The state confirmed a queued tap: the turn already shown becomes the card's
   *  real rotation, so the tween that follows has nothing left to turn. Returns
   *  whether there was one. */
  confirmPendingTap(): boolean {
    if (!this.pendingTap) return false;
    this.current.rotation += ease(this.pendingTapAmt) * TAP_ANGLE;
    this.pendingTapAmt = 0;
    this.pendingTap = false;
    this.stale = true;
    return true;
  }

  /** A there-and-back punch (§9 combat damage): the face travels `(dx, dy)`
   *  own-space units, striking at ~LUNGE_IMPACT_AT of `durationMs` and recovering
   *  over the rest. A pure render offset — the settled transform, `pos` and
   *  hit-testing never move, so the card is still exactly where the layout says. */
  lunge(dx: number, dy: number, durationMs = 320): void {
    this.lungeVec.x = dx;
    this.lungeVec.y = dy;
    this.lungeDur = durationMs;
    this.lungeT = 0;
    this.stale = true;
  }

  /** Raise/lower the hand hover-lift (§9). The scene drives this for a pointed-at
   *  hand card; the lift eases in `decayJuice` and is painted every frame. A no-op
   *  read for non-hand cards (the scene never raises them).
   *
   *  `amount` is the wheel zoom (#13): 1 is the natural lift, and higher keeps
   *  growing the card in place — the hand's equivalent of zooming the preview
   *  panel, since a hand card reads by lift and never opens one. Safe past 1: the
   *  bottom edge stays monotonically *lower* at every amount (handHoverLift). */
  setHover(on: boolean, amount = 1): void {
    this.hoverTarget = on ? amount : 0;
    this.stale = true;
  }

  /** How far the hover-lift has raised a card of this scale, in its own-space units. */
  hoverRise(scale: number): number { return handHoverLift(this.texH, scale, this.hoverAmt).lift; }

  /** Make what is left of the hover-lift part of where and how large the card is, for a
   *  trip off the screen that begins there. */
  settleHover(): void {
    const { scale, lift } = handHoverLift(this.texH, this.current.scale, this.hoverAmt);
    const y = this.current.y - (this.pointerHeld ? 0 : lift);
    this.seedCurrent({ ...this.current, y, scale });
    this.hoverAmt = this.hoverTarget = 0;
  }

  /** Held over the 3D table. There whoever holds it has taken the hover's rise into
   *  account: `lift` would slide the card along the table. */
  private get pointerHeld(): boolean { return this.placement.layer === 3; }

  /** Place the actor's *current* position without touching its target — used to
   *  seed a freshly-created actor at its entry origin before animating it in. With
   *  `facing` it has that turn on the 3D table at once, and with `stance` that stance. */
  seedCurrent(t: Transform, facing?: number, stance?: Stance): void {
    Object.assign(this.current, t, stance);
    Object.assign(this.from, t, stance);
    this.measureTurns();
    if (facing !== undefined) this.turn = this.turnFrom = this.turnTo = facing;
    this.stale = true;
  }

  /** Advance the tween by `dtMs`; returns true while still animating. Painting is a
   *  separate step (`render`), driven every frame by the scene's projector. The
   *  §9 juice channels decay every frame whether or not the position tween runs. */
  update(dtMs: number): boolean {
    this.decayJuice(dtMs);
    if (this.duration <= 0) return false;
    this.elapsed += dtMs;
    const t = this.elapsed >= this.duration ? 1 : ease(this.elapsed / this.duration);
    this.lastT = t;
    this.current.x = this.from.x + (this.target.x - this.from.x) * t;
    this.current.y = this.from.y + (this.target.y - this.from.y) * t;
    this.current.scale = this.from.scale + (this.target.scale - this.from.scale) * t;
    this.current.rotation = this.from.rotation + this.span.rotation * t;
    this.current.height = this.from.height + (this.target.height - this.from.height) * t;
    this.current.pitch = this.from.pitch + (this.target.pitch - this.from.pitch) * t;
    this.current.yaw = this.from.yaw + this.span.yaw * t;
    this.turn = this.turnFrom + (this.turnTo - this.turnFrom) * t;
    if (this.elapsed >= this.duration) {
      this.duration = 0;
      this.leaving = 0;
      // Exactly: a card that lands lies as flat as one that never moved.
      const { height, yaw, pitch } = this.target;
      Object.assign(this.current, { height, yaw, pitch });
      this.turn = this.turnTo;
      return false;
    }
    return true;
  }

  /** Decay the transient juice channels toward rest (frame-rate independent). */
  private decayJuice(dtMs: number): void {
    this.squash = Math.max(0, this.squash - dtMs / 260);
    this.flashAmt = Math.max(0, this.flashAmt - dtMs / 240);
    if (this.glowHold > 0) this.glowHold = Math.max(0, this.glowHold - dtMs);
    else this.glowAmt = Math.max(0, this.glowAmt - dtMs / 520);
    if (this.chillHold > 0) this.chillHold = Math.max(0, this.chillHold - dtMs);
    else this.chillAmt = Math.max(0, this.chillAmt - dtMs / 380);
    this.spin *= Math.exp(-dtMs / 110);
    if (Math.abs(this.spin) < 0.001) this.spin = 0;
    if (this.dying) this.mortis = Math.min(1, this.mortis + dtMs / 320);
    else if (this.mortis > 0) this.mortis = Math.max(0, this.mortis - dtMs / 300);
    if (this.vanishing) this.vanishAmt = Math.min(1, this.vanishAmt + dtMs / 110);
    else if (this.vanishAmt > 0) this.vanishAmt = Math.max(0, this.vanishAmt - dtMs / 240);
    const turn = dtMs / PENDING_TAP_MS;
    this.pendingTapAmt = this.pendingTap
      ? Math.min(1, this.pendingTapAmt + turn) : Math.max(0, this.pendingTapAmt - turn);
    if (this.lungeDur > 0) {
      this.lungeT += dtMs;
      if (this.lungeT >= this.lungeDur) this.lungeDur = 0;
    }
    this.hoverAmt += (this.hoverTarget - this.hoverAmt) * Math.min(1, dtMs / 70);   // ~snappy lift
    // The ease only ever approaches its target; land it once the rest is sub-pixel.
    if (Math.abs(this.hoverTarget - this.hoverAmt) < 0.0005) this.hoverAmt = this.hoverTarget;
  }

  /** What the card looks like right now, every juice channel folded in. None of
   *  them touch the settled transform — they vanish as the channels decay, so `pos`,
   *  hit-testing, and the §12 harness stay on the true position. */
  pose(): CardPose {
    // hand hover-lift (§9): a grown draw scale + an upward shift, bottom edge pinned.
    const hover = handHoverLift(this.texH, this.current.scale, this.hoverAmt);
    // The lunge (§9 combat damage): a there-and-back offset, biased so the strike
    // lands fast (peak at ~LUNGE_IMPACT_AT of the duration) and the recovery eases.
    const punch = this.lungeDur > 0 ? Math.sin(Math.PI * (this.lungeT / this.lungeDur) ** 0.72) : 0;
    // face tint: the tap dim, deepened toward grave-grey as death ramps, chilled
    // toward exile-blue as the cold-fade rides; the vanish channel (counter) and
    // the chill's half-fade act on `fade`, chrome included.
    let tint = this.placement.tapped === true && this.placement.zone === 'battlefield' ? TAP_DIM : 0xffffff;
    if (this.mortis > 0) tint = mixColor(tint, DEATH_TINT, this.mortis);
    if (this.chillAmt > 0) tint = mixColor(tint, CHILL_TINT, this.chillAmt * 0.7);
    return {
      x: this.current.x + this.lungeVec.x * punch,
      y: this.current.y + this.lungeVec.y * punch,
      rotation: this.current.rotation + this.spin + this.mortis * DEATH_TIP
        + ease(this.pendingTapAmt) * TAP_ANGLE,
      facing: this.turn,
      scale: hover.scale,
      restScale: this.current.scale,
      // `arc` bows the path up mid-tween
      lift: Math.sin(Math.PI * this.lastT) * this.arc + (this.pointerHeld ? 0 : hover.lift),
      ...this.stanceNow,
      layer: this.placement.layer ?? 0,
      ...(this.leaving !== 0 && { leaving: this.leaving }),
      // `squash` compresses the face vertically on landing
      stretch: { x: 1 + 0.16 * this.squash, y: 1 - 0.26 * this.squash },
      texture: this.texture,
      back: this.backTexture,
      tint,
      alpha: this.opacity,
      fade: (1 - 0.45 * this.chillAmt) * (1 - this.vanishAmt) * (1 - PENDING_TAP_FADE * this.pendingTapAmt),
      glow: this.glowAmt > 0 ? { color: this.glowColor, amount: this.glowAmt } : undefined,
      flash: this.flashAmt,
      highlight: haloOf(this.highlightSpec),
      chrome: this.chrome,
    };
  }

  /** The pose, for whoever is about to draw it: the change counts as drawn. */
  takePose(): CardPose {
    // Still moving ⇒ stay stale, so the frame that brings it to rest is painted too.
    this.stale = this.moving;
    this.drawnElsewhere = true;
    return this.pose();
  }

  /** Draw the card's pose through `proj`, and bring its hit area in step. */
  render(proj: Projector): void {
    this.ownView.apply(this.takePose(), proj);
    this.drawnElsewhere = false;

    // Hit-test the *resting* footprint, not the lifted/enlarged visual: a hovered
    // hand card grows 1.6× for legibility, but if its hit area grew too it would
    // blanket its neighbours — they'd stop receiving pointerover, so the hover could
    // never move on and the card would sit stuck on top. Your own hand lives in
    // screen space with an identity projector, so its resting rect is just
    // texW·scale about the settled centre. Every other card is hit where it is drawn.
    if (this.inScreenHand) {
      const b = this.hitBounds();
      this.view.hitArea = new Rectangle(b.left, b.top, b.width, b.height);
    } else if (this.view.hitArea !== null) {
      this.view.hitArea = null;
    }
  }

  /** A card in your own hand. Opponents' hands are zone 'hand' too, but lie on
   *  the felt in world coordinates. */
  private get inScreenHand(): boolean {
    return this.placement.zone === 'hand' && this.space === 'screen';
  }

  /** The resting (un-lifted) footprint used to hit-test a card in the screen-space
   *  hand, so the visual hover-enlarge never grows the clickable area over its
   *  neighbours. Other cards, opponents' hand cards among them, don't lift, so
   *  their hit area is simply their projected face bounds, with the limit `bounds`
   *  has. */
  hitBounds(): ScreenAnchor {
    if (this.inScreenHand) {
      const hw = (this.texW * this.current.scale) / 2;
      const hh = (this.texH * this.current.scale) / 2;
      return { left: this.current.x - hw, top: this.current.y - hh, width: hw * 2, height: hh * 2 };
    }
    return this.bounds();
  }

  /** The on-screen bounding box of the projected face as of the last `render`. For a
   *  card on the table ask the world renderer (`cardQuad`): it drew that one, and
   *  asking here throws in development. */
  bounds(): ScreenAnchor {
    if (import.meta.env.DEV && this.space === 'world' && this.drawnElsewhere) {
      throw new Error(`bounds() of table card ${this.key}: ask the world renderer's cardQuad`);
    }
    return quadBounds(this.ownView.corners);
  }

  get pos(): { x: number; y: number } {
    return { x: this.current.x, y: this.current.y };
  }

  get animating(): boolean {
    return this.duration > 0;
  }

  /** On its way to another place. `animating` is also true of a card a transition
   *  leaves where it is. */
  get travelling(): boolean {
    return this.animating && Math.hypot(this.current.x - this.target.x, this.current.y - this.target.y) > 0.01;
  }

  destroy(): void {
    this.view2d?.destroy();
  }
}

function cursorFor(clickable: boolean): 'pointer' | 'default' {
  return clickable ? 'pointer' : 'default';
}

function spotOf(p: ActorPlacement): Spot {
  const { height, yaw, pitch } = p.stance ?? LYING;
  return { x: p.x, y: p.y, rotation: p.rotation, scale: p.scale, height, yaw, pitch };
}

function sameSpot(a: Spot, b: Spot): boolean {
  return (Object.keys(a) as (keyof Spot)[]).every(k => a[k] === b[k]);
}

function sameHighlight(a: HighlightSpec | undefined, b: HighlightSpec | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.color === b.color && a.selected === b.selected && a.dim === b.dim;
}

/** The halo a view draws for an affordance. */
function haloOf(spec: HighlightSpec | undefined): HaloSpec | undefined {
  if (spec === undefined) return undefined;
  const selected = spec.selected === true;
  return {
    color: spec.color,
    width: 1,
    pulse: spec.dim === true ? RING_DIM_GAIN : selected ? RING_SELECTED_GAIN : 1,
    fill: selected ? RING_SELECTED_FILL : 0,
  };
}

const TAP_DIM = 0x8b8b8b;   // face tint for a tapped permanent (~55% brightness)
const PENDING_TAP_MS = 160;    // the shared turn of queued mana taps
const PENDING_TAP_FADE = 0.5;  // how see-through a queued tap is
const DEATH_TINT = 0x4a4640;   // grave-grey the face desaturates toward as it dies (§9)
const DEATH_TIP = 0.42;        // radians a dying card tips over as it falls to the pile
const CHILL_TINT = 0x7d9db8;   // exile's cold blue-grey (§8: "gone", never "dead")

/** Blend two packed 0xRRGGBB colours, `t` 0 ⇒ a, 1 ⇒ b (per-channel linear). */
function mixColor(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff, ag = (a >> 8) & 0xff, ab = a & 0xff;
  const br = (b >> 16) & 0xff, bg = (b >> 8) & 0xff, bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

/** Compact labels for a permanent's counters, one per kind — the buffed P/T is
 *  already on the badge, so this is the "why": `+1/+1` and `-1/-1` collapse to a
 *  signed pair, anything else (charge, loyalty, oil, …) reads as `N× name`. Empty ⇒
 *  no counter chrome. */
function counterLabels(counters: Card['counters']): string[] {
  if (counters === undefined) return [];
  return counters
    .filter(c => c.count !== 0)
    .map(c => {
      const n = c.name.toLowerCase();
      if (n === '+1/+1') return `+${c.count}/+${c.count}`;
      if (n === '-1/-1') return `−${c.count}/−${c.count}`;
      const short = c.name.length > 8 ? c.name.slice(0, 8) : c.name;
      return `${c.count}× ${short}`;
    });
}
