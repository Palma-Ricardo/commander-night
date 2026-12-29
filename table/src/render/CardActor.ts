// CardActor (design §6.1). One persistent actor per object, keyed by the stable
// UUID (§3), living in a single flat scene — NOT inside a zone container, so it
// can animate from one zone to another. Holds a current transform and a
// duration-based tween toward a target; the director (§6.3) assigns the tween's
// duration per step and advances its own clock in lockstep, so an actor's motion
// completes exactly when the director advances `presented` — no exponential
// chase, so snap (duration 0) and burst-compression are both exact.
//
// Perspective (T4): the card face is a PerspectiveMesh, not a Sprite. The actor's
// transform (x, y, rotation, scale) still lives in its own *space* (world for the
// felt, screen for the hand) — the tween, `pos`, and the §12 harness all read it
// unchanged. Rendering is a separate per-frame step: `render(proj)` takes the
// scene's projector, maps the card's four space-corners to the screen, and sets
// them on the mesh, so a world card keystones with the tilted felt while the hand
// (an identity projector) stays an upright rectangle. The affordance ring
// keystones with the face; the P/T / tap / count chrome billboards upright at the
// projected centre so it stays legible on a leaned card.

import { Container, Graphics, GraphicsPath, PerspectiveMesh, Rectangle, Text, TextStyle, type Texture } from 'pixi.js';
import type { Card } from '@night/core';
import { FREE_TREE } from './free';
import { identityColor } from './textures';
import { richText } from './richtext';
import { TAP_ANGLE } from '../layout/world';
import type { ActorPlacement, ActorSpace, Point, Transform } from '../layout/types';
import type { HighlightSpec, Projector, ScreenAnchor } from '../scene/interaction';

// Re-exported for existing importers; the definitions live in the Pixi-free
// layout/types (and scene/interaction) so those tiers stay headless.
export type { ActorPlacement, Transform } from '../layout/types';
export type { HighlightSpec } from '../scene/interaction';

const TWO_PI = Math.PI * 2;
const FACE_VERTS = 8;          // mesh grid per axis — smooth keystone, cheap at card size

// The affordance highlight (§7), as a **glow** rather than a ring — Issues.txt #2,
// from the 2026-07-26 night: "all highlighter is too large … we seem to have two
// highlighter effects". There was only ever one spec, but it painted two things
// that read separately: a translucent fill over the pad band *and* a heavy stroke
// centred on the same rectangle, so a selected card wore a coloured band with a
// hard bright outline sitting half on top of it. Folded cells made it worse —
// every member of a stack of Treasures drew its own outline three px apart, so a
// pile looked double-ruled.
//
// Now it is one graded halo: concentric bands hugging the card, each dimmer and
// wider than the last, so the edge dissolves into the felt instead of ending. The
// card is drawn *over* the halo (the highlight sits behind the face), so it can
// bloom inward past the card edge without touching the art. Bands are fractions
// of the card's own native size, so an art box, a hand card and a strip card all
// wear a proportionally identical glow.
//
// pad = how far the band's centre-line sits outside the face; width = how thick.
// Contiguous spans (pad ± width/2) make the falloff read as continuous.
const RING_BANDS: readonly { pad: number; width: number; alpha: number }[] = [
  { pad: 0.070, width: 0.060, alpha: 0.14 },   // outer haze
  { pad: 0.038, width: 0.044, alpha: 0.30 },   // body
  { pad: 0.016, width: 0.024, alpha: 0.68 },   // the bright core, tight to the edge
];
// A picked target glows harder and carries a wash in the band, so "chosen" reads
// across the table without a second kind of mark.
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

export class CardActor {
  readonly view = new Container();
  private readonly glowG = new Graphics();          // colour-identity glow, behind everything (§9 cast)
  private readonly highlight = new Graphics();      // affordance ring, behind the face
  private readonly face: PerspectiveMesh;           // the card, keystoned per frame
  private readonly flashG = new Graphics();         // white impact overlay, above the face (§9 damage)
  private readonly chrome = new Container();         // P/T badge + tap glyph, above the face
  private highlightSpec: HighlightSpec | undefined;
  private chromeSig = '';                            // guards chrome rebuilds (like highlight)
  private readonly from: Transform = { x: 0, y: 0, rotation: 0, scale: 1 };
  private readonly current: Transform = { x: 0, y: 0, rotation: 0, scale: 1 };
  private readonly target: Transform = { x: 0, y: 0, rotation: 0, scale: 1 };
  private elapsed = 0;
  private duration = 0;        // ms; 0 ⇒ settled
  // ── §9 juice channels: each decays to 0 on its own, advanced every frame ──
  private arc = 0;             // upward bow of the current tween's path (own-space units)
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
  // What `render` draws may differ from what it last drew. Every mutator raises
  // it; `render` lowers it once nothing is left in motion. A new mutator, or a new
  // juice channel (`moving`), must join in or its change is never painted.
  private stale = true;
  // The face's four screen corners from the last render (TL, TR, BR, BL), so the
  // scene can anchor a DOM hover preview to the actual projected quad (§10).
  private readonly corners: Point[] = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];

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
    this.face = new PerspectiveMesh({ texture, verticesX: FACE_VERTS, verticesY: FACE_VERTS });
    // glow behind the ring; flash over the face but under the P/T/tap chrome.
    this.view.addChild(this.glowG, this.highlight, this.face, this.flashG, this.chrome);
  }

  setTexture(texture: Texture): void {
    // Art-status changes re-set every actor's texture, nearly always to the same one.
    if (texture !== this.face.texture) {
      this.face.texture = texture;   // rebuilds geometry to the new tex dims; render() re-corners it
      this.stale = true;
    }
    this.refreshChrome();          // texture size drives badge placement; card may have changed
  }

  /** The card's native texture size (portrait table tier or the shorter art box). */
  private get texW(): number { return this.face.texture.width; }
  private get texH(): number { return this.face.texture.height; }

  /** Paint the battlefield art-box overlays (design T4): a P/T badge for creatures,
   *  a dim + tap glyph when tapped. Only battlefield, face-up cards get chrome; the
   *  hand, stack and piles stay bare full-card faces. Guarded by a signature so
   *  the common no-change transition is a cheap string compare. */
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
      ? `${card.power}/${card.toughness}` : '';
    const counters = artbox ? countersLabel(card.counters) : '';
    const count = artbox ? Math.max(1, Math.round(p.count ?? 1)) : 1;
    // A stack card's printed text box isn't always what's resolving (an ability's
    // source lists all its abilities; a modal spell lists all its modes), so we lay
    // the actual effect over the box — the ability's rules, or the chosen mode(s)
    // (§9 T4). Undefined for plain spells: the printed box already is what resolves.
    const effect = p.zone === 'stack' && p.faceUp ? p.stackEffect : undefined;
    const effectSig = effect ? `${effect.label}~${effect.lines.join('¦')}` : '';
    const sig = `${artbox}|${tapped}|${w}x${h}|${pt}|${counters}|${count}|${effectSig}`;
    if (sig === this.chromeSig) return;
    this.chromeSig = sig;

    // (face tint is applied per-frame in render — it blends the tap dim with the
    //  death ramp, so it can't be baked here.)
    for (const c of this.chrome.removeChildren()) c.destroy(FREE_TREE);
    if (effect) this.chrome.addChild(stackEffectPanel(w, h, effect.label, effect.lines));
    if (!artbox) return;
    if (pt !== '') this.chrome.addChild(ptBadge(pt, w, h, identityColor(card)));
    if (counters !== '') this.chrome.addChild(counterBadge(counters, w, h));
    if (tapped) this.chrome.addChild(tapGlyph(w, h));
    if (count > 1) this.chrome.addChild(countBadge(count, w, h));
  }

  /** Store (or clear) the affordance ring spec (§7). The ring geometry keystones
   *  with the face, so it is *drawn* in `render` from the live projected corners;
   *  here we only latch the spec and note a change. */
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

  /** The live face texture — the shatter effect (§9 counter) cuts its shards
   *  from whatever the card is showing right now. */
  get faceTexture(): Texture { return this.face.texture; }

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

  /** Jump instantly to `p` — first sight, snap steps, or the reduced-motion cut. */
  snapTo(p: ActorPlacement): void {
    this.stale = true;
    this.noteZone(p.zone);
    this.placement = p;
    Object.assign(this.target, transformOf(p));
    Object.assign(this.current, this.target);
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
    this.placement = p;
    Object.assign(this.target, transformOf(p));
    if (durationMs <= 0) { this.snapTo(p); return; }
    Object.assign(this.from, this.current);
    this.duration = durationMs;
    this.elapsed = 0;
    this.arc = arc;
    this.lastT = 0;
    this.refreshChrome();   // chrome doesn't tween — it belongs to the whole card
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

  /** Place the actor's *current* position without touching its target — used to
   *  seed a freshly-created actor at its entry origin before animating it in. */
  seedCurrent(t: Transform): void {
    Object.assign(this.current, t);
    Object.assign(this.from, t);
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
    this.current.rotation = this.from.rotation + angleDelta(this.from.rotation, this.target.rotation) * t;
    if (this.elapsed >= this.duration) { this.duration = 0; return false; }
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

  /** Project the card through `proj` and paint it: the face's four corners
   *  (keystoned in world space, an upright rect on the hand), the affordance ring
   *  around them, and the chrome billboarded upright at the projected centre. */
  render(proj: Projector): void {
    // Still moving ⇒ stay stale, so the frame that brings it to rest is painted too.
    this.stale = this.moving;
    // §9 juice folded into the geometry: `arc` bows the path up mid-tween, `squash`
    // compresses the face vertically on landing, `spin` + death `mortis` add to the
    // turn. None of these touch the settled transform — they vanish as the channels
    // decay, so `pos`, hit-testing, and the §12 harness stay on the true position.
    const sq = this.squash;
    // hand hover-lift (§9): a grown draw scale + an upward shift, bottom edge pinned.
    const { scale: drawScale, lift } = handHoverLift(this.texH, this.current.scale, this.hoverAmt);
    const hw = (this.texW * drawScale * (1 + 0.16 * sq)) / 2;
    const hh = (this.texH * drawScale * (1 - 0.26 * sq)) / 2;
    const rot = this.current.rotation + this.spin + this.mortis * DEATH_TIP
      + ease(this.pendingTapAmt) * TAP_ANGLE;
    // The lunge (§9 combat damage): a there-and-back offset, biased so the strike
    // lands fast (peak at ~LUNGE_IMPACT_AT of the duration) and the recovery eases.
    let lungeX = 0;
    let lungeY = 0;
    if (this.lungeDur > 0) {
      const f = Math.sin(Math.PI * (this.lungeT / this.lungeDur) ** 0.72);
      lungeX = this.lungeVec.x * f;
      lungeY = this.lungeVec.y * f;
    }
    const cx = this.current.x + lungeX;
    const cy = this.current.y - Math.sin(Math.PI * this.lastT) * this.arc - lift + lungeY;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    // a space-corner from unit signs (sx, sy) ∈ {−1, +1}, then rotated + placed
    const at = (sx: number, sy: number, padX = 0, padY = 0): Point => {
      const lx = sx * (hw + padX);
      const ly = sy * (hh + padY);
      return { x: cx + lx * cos - ly * sin, y: cy + lx * sin + ly * cos };
    };
    const tl = proj.toScreen(at(-1, -1));
    const tr = proj.toScreen(at(1, -1));
    const br = proj.toScreen(at(1, 1));
    const bl = proj.toScreen(at(-1, 1));
    this.face.setCorners(tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y);
    this.corners[0] = tl; this.corners[1] = tr; this.corners[2] = br; this.corners[3] = bl;

    // face tint: the tap dim, deepened toward grave-grey as death ramps, chilled
    // toward exile-blue as the cold-fade rides; the vanish channel (counter) and
    // the chill's half-fade act on alpha, chrome included.
    let tint = this.placement.tapped === true && this.placement.zone === 'battlefield' ? TAP_DIM : 0xffffff;
    if (this.mortis > 0) tint = mixColor(tint, DEATH_TINT, this.mortis);
    if (this.chillAmt > 0) tint = mixColor(tint, CHILL_TINT, this.chillAmt * 0.7);
    this.face.tint = tint;
    const fade = (1 - 0.45 * this.chillAmt) * (1 - this.vanishAmt) * (1 - PENDING_TAP_FADE * this.pendingTapAmt);
    this.face.alpha = fade;
    this.chrome.alpha = fade;

    const centre = { x: cx, y: cy };
    const screenScale = drawScale * proj.scaleAt(centre);

    // cast/colour glow: a bloom just outside the face, behind everything. Two
    // feathered rims over a fill — the single faint rim of the first pass vanished
    // against the felt (T4 review: "no glow in cast").
    this.glowG.clear();
    if (this.glowAmt > 0) {
      const rim = (padFrac: number): number[] => {
        const px = padFrac * this.texW * this.current.scale;
        const py = padFrac * this.texH * this.current.scale;
        const q0 = proj.toScreen(at(-1, -1, px, py));
        const q1 = proj.toScreen(at(1, -1, px, py));
        const q2 = proj.toScreen(at(1, 1, px, py));
        const q3 = proj.toScreen(at(-1, 1, px, py));
        return [q0.x, q0.y, q1.x, q1.y, q2.x, q2.y, q3.x, q3.y];
      };
      const inner = rim(0.14);
      this.glowG.poly(rim(0.3)).stroke({
        width: Math.max(8, 26 * screenScale), color: this.glowColor, alpha: 0.3 * this.glowAmt,
      });
      this.glowG.poly(inner).fill({ color: this.glowColor, alpha: 0.42 * this.glowAmt });
      this.glowG.poly(inner).stroke({
        width: Math.max(4, 14 * screenScale), color: this.glowColor, alpha: 0.85 * this.glowAmt,
      });
    }

    // impact flash: a white wash over the face.
    this.flashG.clear();
    if (this.flashAmt > 0) {
      this.flashG.poly([tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y])
        .fill({ color: 0xffffff, alpha: 0.7 * this.flashAmt });
    }

    // affordance glow: concentric keystoned quads just outside the face, fading
    // outward into the felt (#2). Behind the face, so none of it covers the art.
    const spec = this.highlightSpec;
    this.highlight.clear();
    if (spec !== undefined) {
      const selected = spec.selected === true;
      const gain = spec.dim === true ? RING_DIM_GAIN : selected ? RING_SELECTED_GAIN : 1;
      const ring = (padFrac: number): number[] => {
        const px = padFrac * this.texW * this.current.scale;
        const py = padFrac * this.texH * this.current.scale;
        const q0 = proj.toScreen(at(-1, -1, px, py));
        const q1 = proj.toScreen(at(1, -1, px, py));
        const q2 = proj.toScreen(at(1, 1, px, py));
        const q3 = proj.toScreen(at(-1, 1, px, py));
        return [q0.x, q0.y, q1.x, q1.y, q2.x, q2.y, q3.x, q3.y];
      };
      if (selected) {
        this.highlight.poly(ring(RING_BANDS[1]!.pad))
          .fill({ color: spec.color, alpha: RING_SELECTED_FILL });
      }
      for (const b of RING_BANDS) {
        this.highlight.poly(ring(b.pad)).stroke({
          width: Math.max(1, this.texW * b.width * screenScale),
          color: spec.color,
          alpha: Math.min(1, b.alpha * gain),
        });
      }
    }

    // chrome: billboard upright at the projected centre, sized + turned with the card
    const c = proj.toScreen(centre);
    this.chrome.position.set(c.x, c.y);
    this.chrome.rotation = rot;
    this.chrome.scale.set(screenScale);

    // Hit-test the *resting* footprint, not the lifted/enlarged visual: a hovered
    // hand card grows 1.6× for legibility, but if its hit area grew too it would
    // blanket its neighbours — they'd stop receiving pointerover, so the hover could
    // never move on and the card would sit stuck on top. Hand cards live in screen
    // space with an identity projector, so their resting rect is just texW·scale
    // about the settled centre. Other zones keep the mesh's own (projected) hit test.
    if (this.placement.zone === 'hand') {
      const b = this.hitBounds();
      this.view.hitArea = new Rectangle(b.left, b.top, b.width, b.height);
    } else if (this.view.hitArea !== null) {
      this.view.hitArea = null;
    }
  }

  /** The resting (un-lifted) footprint used to hit-test a hand card, so the visual
   *  hover-enlarge never grows the clickable area over its neighbours. Other cards
   *  don't lift, so their hit area is simply their projected face bounds. */
  hitBounds(): ScreenAnchor {
    if (this.placement.zone === 'hand') {
      const hw = (this.texW * this.current.scale) / 2;
      const hh = (this.texH * this.current.scale) / 2;
      return { left: this.current.x - hw, top: this.current.y - hh, width: hw * 2, height: hh * 2 };
    }
    return this.bounds();
  }

  /** The on-screen bounding box of the projected face, for anchoring a DOM hover
   *  preview (§10). Read from the last `render`'s corners. */
  bounds(): ScreenAnchor {
    const xs = this.corners.map(p => p.x);
    const ys = this.corners.map(p => p.y);
    const left = Math.min(...xs), top = Math.min(...ys);
    return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
  }

  get pos(): { x: number; y: number } {
    return { x: this.current.x, y: this.current.y };
  }

  get animating(): boolean {
    return this.duration > 0;
  }

  destroy(): void {
    this.view.destroy(FREE_TREE);
  }
}

function transformOf(p: ActorPlacement): Transform {
  return { x: p.x, y: p.y, rotation: p.rotation, scale: p.scale };
}

function sameHighlight(a: HighlightSpec | undefined, b: HighlightSpec | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.color === b.color && a.selected === b.selected && a.dim === b.dim;
}

// ── battlefield art-box chrome (design T4) ────────────────────────────────────

const TAP_DIM = 0x8b8b8b;   // face tint for a tapped permanent (~55% brightness)
const PENDING_TAP_MS = 160;    // the shared turn of queued mana taps
const PENDING_TAP_FADE = 0.5;  // how see-through a queued tap is
const DEATH_TINT = 0x4a4640;   // grave-grey the face desaturates toward as it dies (§9)
const DEATH_TIP = 0.42;        // radians a dying card tips over as it falls to the pile
const CHILL_TINT = 0x7d9db8;   // exile's cold blue-grey (§8: "gone", never "dead")
// Corner radius of the embossed metal chrome (P/T / counter / count plates). A
// small radius reads as bevelled brass, not a soft stadium pill (reviewed 2026-07-23).
const PLATE_RADIUS = 4;
// The stack-effect panel's text is built at the card's *logical* size (~200×280)
// but the stack's front card is projected ~2.5× larger (detail tier), so text
// rasterised at device resolution upscaled and blurred (play-test #5). Rasterise it
// this many× denser instead; the art tier already carries ~2.44× the pixels.
const STACK_TEXT_RES = 3;

/** Blend two packed 0xRRGGBB colours, `t` 0 ⇒ a, 1 ⇒ b (per-channel linear). */
function mixColor(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff, ag = (a >> 8) & 0xff, ab = a & 0xff;
  const br = (b >> 16) & 0xff, bg = (b >> 8) & 0xff, bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

/** A P/T badge pinned to the card's bottom-right corner — the same embossed cream
 *  plate as the name plate, with the colour-identity edge. Text-driven so anthem/
 *  counter swings re-render from the live card (never baked into the texture). */
function ptBadge(pt: string, w: number, h: number, edge: number): Container {
  const c = new Container();
  const label = new Text({
    text: pt,
    style: new TextStyle({ fontFamily: 'Georgia, serif', fontSize: 20, fill: 0x24252c, fontWeight: '700' }),
  });
  label.anchor.set(0.5, 0.5);
  const bw = Math.max(label.width + 18, 38), bh = label.height + 6, r = PLATE_RADIUS;
  const g = new Graphics();
  g.roundRect(-bw / 2, -bh / 2, bw, bh, r).fill(0xe1d9c0);                    // cream face
  g.moveTo(-bw / 2 + r, -bh / 2 + 1.5).lineTo(bw / 2 - r, -bh / 2 + 1.5)
    .stroke({ width: 1.5, color: 0xffffff, alpha: 0.7 });                    // top highlight
  g.moveTo(-bw / 2 + r, bh / 2 - 1.5).lineTo(bw / 2 - r, bh / 2 - 1.5)
    .stroke({ width: 1.5, color: 0x8a7f63, alpha: 0.5 });                    // bottom shadow
  g.roundRect(-bw / 2 + 0.9, -bh / 2 + 0.9, bw - 1.8, bh - 1.8, r)
    .stroke({ width: 1.75, color: edge, alpha: 1 });                         // identity edge
  label.position.set(0, -1);
  c.addChild(g, label);
  c.position.set(w / 2 - bw / 2 - 6, h / 2 - bh / 2 - 6);                     // bottom-right inset
  return c;
}

/** A panel laid over a stack card's text-box region (design §9, T4): a gilt header
 *  ("ABILITY" / "MODE") over the effect that's actually on the stack — a triggered/
 *  activated ability's own rules, or a modal spell's chosen mode(s) — so it doesn't
 *  read as the source permanent's full box or all of a modal's modes. Keeps the
 *  card's name + art above it visible. Sized to the card texture, billboarded and
 *  scaled with the face by `render`. */
function stackEffectPanel(w: number, h: number, label: string, lines: string[]): Container {
  const c = new Container();
  const panelW = w * 0.88;
  // The printed text box sits below the type line (~55% down) and runs to the
  // bottom info bar; cover that band, leaving name + art above it in the clear.
  const top = h * 0.05;
  const bottom = h * 0.46;
  const panelH = bottom - top;
  const pad = w * 0.05;

  const g = new Graphics();
  g.roundRect(-panelW / 2, top, panelW, panelH, PLATE_RADIUS).fill({ color: 0x14100c, alpha: 0.9 });
  g.roundRect(-panelW / 2 + 1.2, top + 1.2, panelW - 2.4, panelH - 2.4, PLATE_RADIUS)
    .stroke({ width: 1.5, color: 0xc9a24a, alpha: 0.92 });                    // gilt edge
  c.addChild(g);

  const header = new Text({
    resolution: STACK_TEXT_RES,
    text: label,
    style: new TextStyle({
      fontFamily: 'Georgia, serif', fontSize: Math.round(h * 0.05), fontWeight: '800',
      fill: 0xf1d792, letterSpacing: Math.round(h * 0.01),
    }),
  });
  header.anchor.set(0.5, 0);
  header.position.set(0, top + pad * 0.5);
  c.addChild(header);

  if (lines.length > 0) {
    const bodyTop = top + pad * 0.6 + header.height;
    // Mana pips, decoded entities, the chosen X, and a font scaled to fit — the
    // panel used to show raw "{G}"/"&mdash;", a literal X, and run a wall of text
    // straight off the card (Issues.txt #28). `richText` handles all four.
    const bodyW = panelW - pad * 2;
    const body = richText(lines.join('\n'), {
      fontFamily: 'Georgia, serif',
      fontSize: Math.round(h * 0.043),
      minFontSize: Math.round(h * 0.03),
      fill: 0xe8e2cf,
      lineHeightMul: 1.33,
      maxW: bodyW,
      maxH: bottom - bodyTop - pad * 0.5,
      align: 'center',
      resolution: STACK_TEXT_RES,
    });
    body.position.set(-bodyW / 2, bodyTop);
    c.addChild(body);
  }
  return c;
}

/** Compact label for a permanent's counters — the buffed P/T is already on the
 *  badge, so this is the "why": `+1/+1` and `-1/-1` collapse to a signed pair,
 *  anything else (charge, loyalty, oil, …) reads as `N× name`. Multiple kinds
 *  join on one plate. Empty ⇒ no counter chrome. */
function countersLabel(counters: Card['counters']): string {
  if (counters === undefined || counters.length === 0) return '';
  return counters
    .filter(c => c.count !== 0)
    .map(c => {
      const n = c.name.toLowerCase();
      if (n === '+1/+1') return `+${c.count}/+${c.count}`;
      if (n === '-1/-1') return `−${c.count}/−${c.count}`;
      const short = c.name.length > 8 ? c.name.slice(0, 8) : c.name;
      return `${c.count}× ${short}`;
    })
    .join('  ');
}

/** A counter plate pinned to the card's top-right — cream-on-ink like the count
 *  tally, tinted green for growth (+1/+1) and red for shrink (−1/−1) so the sign
 *  reads at a glance. Top-left holds the ×N collapse tally, so these never clash. */
function counterBadge(label: string, w: number, h: number): Container {
  const c = new Container();
  const grow = label.startsWith('+');
  const shrink = label.startsWith('−');
  const ink = grow ? 0x9be8a8 : shrink ? 0xf0a89a : 0xe1d9c0;
  const text = new Text({
    text: label,
    style: new TextStyle({ fontFamily: 'Georgia, serif', fontSize: 18, fill: ink, fontWeight: '700' }),
  });
  text.anchor.set(0.5, 0.5);
  const bw = Math.max(text.width + 14, 30), bh = text.height + 5, r = PLATE_RADIUS;
  const g = new Graphics();
  g.roundRect(-bw / 2, -bh / 2, bw, bh, r).fill({ color: 0x24252c, alpha: 0.92 });   // ink face
  g.roundRect(-bw / 2 + 0.9, -bh / 2 + 0.9, bw - 1.8, bh - 1.8, r)
    .stroke({ width: 1.5, color: ink, alpha: 0.5 });                                 // tinted edge
  text.position.set(0, -1);
  c.addChild(g, text);
  c.position.set(w / 2 - bw / 2 - 6, -h / 2 + bh / 2 + 6);                           // top-right inset
  return c;
}

/** A "×N" tally for a collapsed stack of identical permanents (basics/tokens),
 *  pinned to the card's top-left — the corner the P/T badge (bottom-right) and the
 *  tap glyph (centre) never reach. Cream-on-ink so it reads over any art. */
function countBadge(n: number, w: number, h: number): Container {
  const c = new Container();
  const label = new Text({
    text: `×${n}`,
    style: new TextStyle({ fontFamily: 'Georgia, serif', fontSize: 19, fill: 0xe1d9c0, fontWeight: '700' }),
  });
  label.anchor.set(0.5, 0.5);
  const bw = Math.max(label.width + 14, 30), bh = label.height + 5, r = PLATE_RADIUS;
  const g = new Graphics();
  g.roundRect(-bw / 2, -bh / 2, bw, bh, r).fill({ color: 0x24252c, alpha: 0.92 });   // ink face
  g.roundRect(-bw / 2 + 0.9, -bh / 2 + 0.9, bw - 1.8, bh - 1.8, r)
    .stroke({ width: 1.5, color: 0xe1d9c0, alpha: 0.5 });                            // cream edge
  label.position.set(0, -1);
  c.addChild(g, label);
  c.position.set(-w / 2 + bw / 2 + 6, -h / 2 + bh / 2 + 6);                          // top-left inset
  return c;
}

// The {T} tap mark, straight from render/assets/tap.svg (authored in a 600×600
// box). We draw only its glyph path — tinted to the felt ink and set on a dim disc
// so it reads over any card art — dropping the source's background circle. As a
// vector path it stays crisp and recolourable at any zoom.
const TAP_PATH = 'm512 353.5-216 0 79.1-56.3c-29.4-23.3-63.4-35-101.9-35-19.3 0-32.5 3.7-39.5 11-7.1 7.4-10.7 20.7-10.7 39.9 0 53.2 27.4 110 82.2 170.4l-62.3 63.1c-72.5-88.2-108.8-167.1-108.8-236.5 0-41.6 12.5-74.7 37.6-99.3 25.1-24.6 58.5-36.9 100-36.9 50.7 0 106 19.3 165.9 57.8l46.4-79.1 28.2 200.8';

/** The tap glyph: the T.svg arrow, centred on the art over a dim disc. */
function tapGlyph(w: number, h: number): Container {
  const c = new Container();
  const R = Math.min(w, h) * 0.28;
  c.addChild(new Graphics().circle(0, 0, R).fill({ color: 0x000000, alpha: 0.42 }));

  const arrow = new Graphics().path(new GraphicsPath(TAP_PATH)).fill({ color: 0xf4efe2, alpha: 0.98 });
  const b = arrow.getLocalBounds();
  arrow.pivot.set(b.x + b.width / 2, b.y + b.height / 2);   // centre the glyph's bbox
  arrow.scale.set((R * 1.35) / Math.max(b.width, b.height));
  c.addChild(arrow);
  return c;
}
