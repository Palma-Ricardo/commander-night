// The director (design §6.3) — the join between the two clocks. The bridge emits
// state at machine speed; animation has duration. The director consumes
// `(events, nextState)` steps, plays them as timed transitions, and only then
// advances the *presented* state (the older, real state the scene depicts) toward
// the *authoritative* state (the latest the core holds).
//
// Invariant (§6.3): **the director never synthesizes state.** `presented` is
// always a GameState the server actually sent — never an interpolation of two.
// Only *transforms* interpolate (in the actors); the director just decides which
// real state the scene is easing toward, and when it has arrived. That makes an
// entire class of "the board briefly showed something illegal" bug
// unrepresentable, and it makes the whole clock testable with a fake `now`.
//
// Catch-up (§6.3): XMage outruns animation, so the director scales durations down
// as the backlog grows and, past a threshold, snaps through everything but the
// newest step and animates only that last leg. Dropping animation is always legal
// (§7.1: events are advisory). `flush` (§6.4) is the same idea under a hard cap,
// for when a prompt for this seat needs the board caught up *now*.
//
// This file is Pixi-free: it drives a `DirectorSink` (the scene implements it
// with real CardActors; tests implement it with a spy). Pure clock + queue.

import type { GameEvent, GameState } from '@night/core';
import { seatOfPlayer } from '../layout/world';
import type { Size } from '../layout/types';
import {
  acrossSeat, camera, isLeftSeat, lerpPreset, seatView, TABLE_VIEW, type CameraPreset, type CameraView,
} from '../camera/camera';
import {
  blendPose, CAMERA_SWING_MS, poseOf, seatPose, slidTo, swingBetween, type CameraPose, type CameraShot,
} from '../camera/pose';
import { CameraController } from '../camera/controller';
import { stackGutterWidth } from '../layout/screen';
import { clampEye, EYE_BOUNDS } from '../render/world3d/room-bounds';
import { FREE_CENTER_MS } from '../tuning';
import { accumulateStackLinks, pruneStackLinks, type StackLinks } from './keys';
import type { Point } from '../layout/types';

/** One presented-state transition, applied to the scene over `durationMs`
 *  (0 ⇒ snap). `from` is the previously-presented state (undefined on first
 *  paint); `links` is the live stackLink map, already folded for this step. */
export interface DirectorSink {
  applyTransition(
    to: GameState,
    from: GameState | undefined,
    events: readonly GameEvent[],
    durationMs: number,
    links: StackLinks,
  ): void;
  /** Per-frame: advance actor tweens by `dtMs` and apply the interpolated camera. */
  frame(dtMs: number, shot: CameraShot): void;
}

interface Step { state: GameState; events: readonly GameEvent[] }

export const BASE_STEP_MS = 300;    // a normal move at an empty backlog
const CAMERA_MANUAL_MS = 260;       // a user-driven camera move (1–4 / compass / Esc)
// An *automatic* camera glide — a turn-change follow, or a §14 pull-back/restore.
// The camera rides its own clock, not the step's, so a turn eases in even when the
// underlying state update is a cut; a touch slower than the manual move so an
// unbidden move reads as gentle, not a yank (matches the manual picker's feel).
const CAMERA_FOLLOW_MS = 340;
const DROP_THRESHOLD = 3;           // backlog past which we snap all but the newest
const MIN_STEP_MS = 90;             // durations never scale below this while animating
const DEFAULT_FLUSH_MS = 400;       // §6.4 budgeted-flush cap
/** Screen px (see `placardRoom`). The placard goes up to 93 px under the panel without it,
 *  from 1280×720 to 1600×900. */
const PLACARD_ROOM = 104;

export interface DirectorOpts {
  viewport?: Size;
  reducedMotion?: boolean;          // prefers-reduced-motion → every move is a cut
  /** The turn a display seat is viewed with, in radians; 0 is from my side. */
  facing?: (seat: number) => number;
}

const ease = (t: number): number => 1 - (1 - t) ** 3;
/** For a swing around the table, which `ease` would begin with a lurch. */
const easeInOut = (t: number): number => t * t * (3 - 2 * t);

export class Director {
  private readonly controller: CameraController;
  // The two independent reasons to frame the whole table for combat (§7.3): attacks
  // standing on the board, and a declaration this seat is being asked to make. Kept
  // apart so neither can clear the other's hold.
  private boardCombat = false;
  private declaringCombat = false;
  private readonly links: StackLinks = new Map();
  private viewport: Size;
  private reducedMotion: boolean;
  private rightInset = 0;                  // width the open log steals from the right (§8)
  // The stack pile steals width from the right *while it is occupied and shown*
  // (#9). Held apart from `rightInset` because only the camera reserves it: the pile
  // lays itself out against the log gutter alone, or reserving its own width would
  // walk it further left every time it changed.
  private stackSize = 0;
  private stackShown = true;

  // ── the two clocks ──
  private presentedState?: GameState;     // last *settled* real state
  private queue: Step[] = [];             // real states waiting to be presented
  private stepActive = false;
  private stepElapsed = 0;
  private stepDuration = 0;
  private pendingTarget?: GameState;       // the real state the active step eases toward

  // ── the camera tween ──
  private camFrom: CameraPreset;
  private camTo: CameraPreset;
  private camElapsed = 0;
  private camDuration = 0;

  // ── poses: what the 3D table shows in place of the preset ──
  /** The free camera. The presets go on being retargeted beneath it, unseen. */
  private free?: CameraPose;
  /** Its picture easing back from where the view it was taken from had slid it. */
  private centering?: { from: Point; elapsed: number };
  /** The view from the far side of the table, easing on the preset tween's clock: a seat there
   *  framed as the near seat across from it, or the whole table. */
  private turned?: { from: CameraPreset; to: CameraPreset; facing: number };
  /** A glide from a pose to the live view, whatever that is by then: back from the free
   *  camera, or around the table to its other side. */
  private glide?: { from: CameraPose; elapsed: number; duration: number; ease: (t: number) => number };

  constructor(private readonly sink: DirectorSink, opts: DirectorOpts = {}) {
    this.viewport = opts.viewport ?? { w: 1920, h: 1080 };
    this.reducedMotion = opts.reducedMotion ?? false;
    this.controller = new CameraController(opts.facing);
    this.camFrom = camera(TABLE_VIEW, this.viewport, this.cameraInset());
    this.camTo = this.camFrom;
  }

  // ── ingest ─────────────────────────────────────────────────────────────────

  /** Enqueue a step. Starts immediately when idle (so first paint and the
   *  caught-up case are instant); otherwise it queues and `tick` drives it. */
  present(state: GameState, events: readonly GameEvent[] = []): void {
    this.queue.push({ state, events });
    if (!this.stepActive) this.startNextStep();
  }

  // ── the frame loop ───────────────────────────────────────────────────────────

  /** Advance both clocks by `dtMs`, then paint. The sole driver of motion. */
  tick(dtMs: number): void {
    if (this.camDuration > 0) {
      this.camElapsed += dtMs;
      if (this.camElapsed >= this.camDuration) { this.camDuration = 0; this.camFrom = this.camTo; }
    }
    if (this.glide !== undefined && (this.glide.elapsed += dtMs) >= this.glide.duration) this.glide = undefined;
    this.centerFree(dtMs);
    if (this.stepActive) {
      this.stepElapsed += dtMs;
      if (this.stepElapsed >= this.stepDuration) {
        this.settle(this.pendingTarget!);
        this.startNextStep();
      }
    } else {
      this.startNextStep();
    }
    this.sink.frame(dtMs, this.cameraShot());
  }

  private settle(state: GameState): void {
    this.presentedState = state;
    pruneStackLinks(this.links, state);
    this.stepActive = false;
    this.pendingTarget = undefined;
  }

  private startNextStep(): void {
    if (this.queue.length === 0) { this.stepActive = false; return; }
    // Catch-up (§6.3): a deep backlog means we fell behind — snap through
    // everything but the newest state, then animate only that last leg.
    while (this.queue.length > DROP_THRESHOLD) this.applyStep(this.queue.shift()!, 0);
    const step = this.queue.shift()!;
    this.applyStep(step, this.durationFor(step, this.queue.length));
  }

  /** Push one step to the scene at `durationMs`; a 0 duration settles instantly. */
  private applyStep(step: Step, durationMs: number): void {
    accumulateStackLinks(this.links, step.events);
    this.reframe(step.state);
    this.sink.applyTransition(step.state, this.presentedState, step.events, durationMs, this.links);
    if (durationMs > 0) {
      this.stepActive = true;
      this.stepElapsed = 0;
      this.stepDuration = durationMs;
      this.pendingTarget = step.state;
    } else {
      this.settle(step.state);
    }
  }

  /** Snap-vs-animate (§7.1) plus backlog scaling. Snap when there is nothing to
   *  animate *from* (first paint), across a game change, when the transition
   *  carries no events (the advisory-fallback = teleport), or under reduced
   *  motion. Otherwise ease, scaled down by the pending backlog. */
  private durationFor(step: Step, backlog: number): number {
    const from = this.presentedState;
    if (from === undefined || from.gameId !== step.state.gameId) return 0;
    if (step.events.length === 0 || this.reducedMotion) return 0;
    return Math.max(MIN_STEP_MS, Math.round(BASE_STEP_MS / (1 + backlog)));
  }

  // ── camera (design §7.3 — camera moves are the director's) ───────────────────

  private reframe(state: GameState): void {
    const newGame = this.presentedState !== undefined && this.presentedState.gameId !== state.gameId;
    // Where the last game's free camera was left is nothing to this one, whose view may be
    // the same and so need no move below.
    if (newGame) this.setFreePose(undefined);
    const before = this.controller.view(), side = this.controller.side();
    this.controller.syncActive(seatOfPlayer(state, state.turn.activePlayerId));
    this.boardCombat = (state.combat?.length ?? 0) > 0;   // attacks on the board
    this.controller.setCombat(this.boardCombat || this.declaringCombat);
    const after = this.controller.view();
    // The pile filling or emptying re-frames the same view (#9): the table slides
    // clear of the stack while a spell is on it, and spreads back when it resolves.
    const inset = this.cameraInset() + this.placardRoom();
    this.stackSize = state.stack.length;
    const gutterMoved = this.cameraInset() + this.placardRoom() !== inset;
    // The whole table can change sides: the turn may pass while it is shown.
    if (sameView(before, after) && this.controller.side() === side && !gutterMoved) return;
    // The camera glides on its own clock (§7.3, CAMERA_FOLLOW_MS), decoupled from the
    // step animation: a turn change eases in even when the state step itself is a cut
    // (an eventless advisory update, or a snap while a deep backlog catches up). Only
    // a genuine discontinuity cuts the camera too — the first paint, a new game, or
    // reduced motion.
    const hardCut = this.reducedMotion || this.presentedState === undefined || newGame;
    this.moveCameraTo(after, hardCut ? 0 : CAMERA_FOLLOW_MS);
  }

  /** Everything the camera must frame *beside* rather than under: the open log's
   *  gutter and, while it is occupied and shown, the stack pile (§8, screen.ts). */
  private cameraInset(): number {
    return this.rightInset + (this.stackShown ? stackGutterWidth(this.viewport, this.stackSize) : 0);
  }

  /** What a view of a left seat leaves free beside the open log on top of that, for the
   *  placard that slides toward the viewport panel there. The pile on the screen, while it
   *  is shown, has made more room than this already. */
  private placardRoom(): number {
    return this.stackSize > 0 && !this.stackShown && this.rightInset > 0 ? PLACARD_ROOM : 0;
  }

  /** All of that, for `view`. */
  private insetOf(view: CameraView): number {
    return this.cameraInset() + (view.kind === 'seat' && isLeftSeat(view.seat) ? this.placardRoom() : 0);
  }

  private framed(view: CameraView): CameraPreset {
    return camera(view, this.viewport, this.insetOf(view));
  }

  /** Retarget the camera, tweening from its current interpolated preset. A 0
   *  duration (or reduced motion, or a game/first change) cuts. */
  private moveCameraTo(view: CameraView, durationMs: number): void {
    const to = this.framed(view);
    const wasTurned = this.turned !== undefined;
    if (durationMs <= 0 || this.reducedMotion) {
      this.turned = this.turnedTo(view, true);
      this.glide = undefined;
      this.camFrom = to; this.camTo = to; this.camDuration = 0; this.camElapsed = 0;
      return;
    }
    const shown = this.lookFrom();
    this.turned = this.turnedTo(view, false);
    this.camFrom = this.cameraPreset();
    this.camTo = to;
    this.camDuration = durationMs;
    this.camElapsed = 0;
    // To the other side of the table or back. A move on one side is the presets' own, also
    // beneath a glide that is under way.
    if (this.free === undefined && wasTurned !== (this.turned !== undefined)) this.glideFrom(shown, durationMs);
  }

  /** The framing of `view` if it is seen from the far side: eased to from the one now, or
   *  at once when there is none. */
  private turnedTo(view: CameraView, cut: boolean): Director['turned'] {
    const facing = this.controller.side();
    if (facing === 0) return undefined;
    const to = this.framed(view.kind === 'seat' ? seatView(acrossSeat(view.seat)) : view);
    return { from: cut || this.turned === undefined ? to : this.eased(this.turned), to, facing };
  }

  private glideFrom(from: CameraPose, durationMs: number): void {
    const turn = swingBetween(from.yaw, this.turned?.facing ?? 0);
    this.glide = Math.abs(turn) > Math.PI / 2
      ? { from, elapsed: 0, duration: CAMERA_SWING_MS, ease: easeInOut }
      : { from, elapsed: 0, duration: durationMs, ease };
  }

  /** A tween on the preset clock, now. */
  private eased({ from, to }: { from: CameraPreset; to: CameraPreset }): CameraPreset {
    if (this.camDuration <= 0) return to;
    return lerpPreset(from, to, ease(Math.min(1, this.camElapsed / this.camDuration)));
  }

  /** The camera preset the scene should apply this frame (interpolated). */
  cameraPreset(): CameraPreset {
    return this.eased({ from: this.camFrom, to: this.camTo });
  }

  /** What the scene should hand its world renderer this frame. */
  cameraShot(): CameraShot {
    const preset = this.cameraPreset();
    const pose = this.free ?? this.glidePose() ?? this.turnedPose();
    return pose === undefined ? { preset } : { preset, pose };
  }

  private turnedPose(): CameraPose | undefined {
    return this.turned && seatPose(this.eased(this.turned), this.viewport, this.turned.facing);
  }

  private glidePose(): CameraPose | undefined {
    if (this.glide === undefined) return undefined;
    const { from, elapsed, duration, ease: eased } = this.glide;
    return blendPose(from, this.turnedPose() ?? poseOf(this.cameraPreset(), this.viewport), eased(elapsed / duration));
  }

  /** The pose on the screen now, a preset's too: where the free camera takes over. */
  lookFrom(): CameraPose {
    const { preset, pose } = this.cameraShot();
    return pose ?? poseOf(preset, this.viewport);
  }

  /** Show the table from this pose until the camera is released or sent to a view. With
   *  none, cut back to the view beneath it, pinned or followed as it was. */
  setFreePose(pose: CameraPose | undefined): void {
    if (this.free === undefined || pose === undefined) this.centering = undefined;   // another flight
    this.free = pose;
    this.glide = undefined;
  }

  /** A view slides its picture to make room for the panels. In a camera that is turned freely
   *  that draws a door's foot wider than its top, so the slide goes. The eye moves to make up
   *  for it (`slidTo`), as far as the room lets it. */
  private centerFree(dtMs: number): void {
    const { free } = this;
    if (free === undefined || (free.viewOffset.x === 0 && free.viewOffset.y === 0)) return;
    this.centering ??= { from: free.viewOffset, elapsed: 0 };
    const { from } = this.centering;
    const elapsed = this.centering.elapsed += dtMs;
    const over = this.reducedMotion || elapsed >= FREE_CENTER_MS;
    const left = 1 - ease(elapsed / FREE_CENTER_MS);
    const pose = slidTo(free, this.viewport, over ? { x: 0, y: 0 } : { x: from.x * left, y: from.y * left });
    this.free = { ...pose, eye: clampEye(pose.eye, EYE_BOUNDS) };
  }

  isFree(): boolean { return this.free !== undefined; }

  /** The free camera views no seat in particular, so nobody is dimmed. */
  cameraView(): CameraView { return this.isFree() ? TABLE_VIEW : this.controller.view(); }
  isFollowing(): boolean { return !this.isFree() && this.controller.isFollowing(); }

  /** A combat declaration is pending for this seat (attackers or blockers). Frames
   *  the whole table while following, exactly like declared attackers do — the
   *  board flag alone can't cover this, because at the moment you are *choosing*
   *  attackers nothing is declared yet and `state.combat` is still empty. Your own
   *  combat therefore opened with the lens on your own quadrant, hiding the very
   *  players you were picking between (Issues.txt #7). On a far seat's turn it is the
   *  table from their side, also when I am asked to block. */
  setDeclaringCombat(active: boolean): void {
    if (active === this.declaringCombat) return;
    this.declaringCombat = active;
    const before = this.controller.view();
    this.controller.setCombat(this.boardCombat || active);
    const after = this.controller.view();
    if (!sameView(before, after)) this.moveCameraTo(after, CAMERA_FOLLOW_MS);
  }

  focusSeat(seat: number): void { this.controller.focus(seatView(seat)); this.goToView(); }
  showTable(): void { this.controller.focus(TABLE_VIEW); this.goToView(); }
  releaseCamera(): void { this.controller.release(); this.goToView(); }

  /** Glide to the view just asked for, from the free camera if that is on. */
  private goToView(): void {
    const { free } = this;
    this.free = undefined;
    this.moveCameraTo(this.controller.view(), CAMERA_MANUAL_MS);
    if (free !== undefined && !this.reducedMotion) this.glideFrom(free, CAMERA_MANUAL_MS);
  }

  /** §14: keep the objects a prompt names in shot — pull back to the whole table
   *  while any is off-screen, and ease back to the pinned/followed view once they're
   *  visible again (or the prompt clears). The pull-back and the restore both glide;
   *  each interrupts an in-flight move smoothly (moveCameraTo eases from the live
   *  interpolated preset). Returns true if it moved the camera. */
  keepVisible(points: Point[]): boolean {
    if (!this.controller.keepVisible(points, this.viewport, view => this.insetOf(view))) return false;
    this.moveCameraTo(this.controller.view(), CAMERA_FOLLOW_MS);
    return true;
  }

  setViewport(size: Size): void {
    this.viewport = size;
    // A resize is not an animation — re-frame the current view as a cut.
    this.moveCameraTo(this.controller.view(), 0);
  }

  /** The log panel opened/closed/resized (§8): reserve its gutter so no seat frames
   *  under it. Re-frames as a cut, like a resize; ignored if unchanged. */
  setRightInset(px: number): void {
    const next = Math.max(0, Math.round(px));
    if (next === this.rightInset) return;
    this.rightInset = next;
    this.moveCameraTo(this.controller.view(), 0);
  }

  /** The stack pile was hidden or shown: glide into the room it gives back, or make
   *  room for it. */
  setStackShown(shown: boolean): void {
    if (shown === this.stackShown) return;
    this.stackShown = shown;
    if (this.stackSize > 0) this.moveCameraTo(this.controller.view(), CAMERA_FOLLOW_MS);
  }

  setReducedMotion(on: boolean): void { this.reducedMotion = on; }

  // ── §6.4 budgeted flush (wired to a this-seat prompt at T3) ──────────────────

  /** Compress remaining animation into `budgetMs`: snap through all but the
   *  newest queued state, then cap the last/in-flight step to the budget. The
   *  prompt dock never waits on this — it renders against authoritative state —
   *  but board affordances need the scene caught up, so this bounds the wait. */
  flush(budgetMs: number = DEFAULT_FLUSH_MS): void {
    if (this.queue.length > 0) {
      while (this.queue.length > 1) this.applyStep(this.queue.shift()!, 0);
      this.applyStep(this.queue.shift()!, Math.min(budgetMs, BASE_STEP_MS));
    } else if (this.stepActive) {
      this.stepDuration = Math.min(this.stepDuration, this.stepElapsed + budgetMs);
    }
  }

  // ── introspection (tests + the §12 harness) ──────────────────────────────────

  /** The real state the scene currently depicts (last settled). */
  get presented(): GameState | undefined { return this.presentedState; }

  /** The latest real state the core has handed us — the follow target. */
  get authoritative(): GameState | undefined {
    return this.queue.at(-1)?.state ?? this.pendingTarget ?? this.presentedState;
  }

  /** Pending states not yet presented (excludes the one currently animating). */
  get queueDepth(): number { return this.queue.length; }

  /** True when presented has caught up to authoritative and nothing is animating. */
  get settled(): boolean { return !this.stepActive && this.queue.length === 0; }
}

function sameView(a: CameraView, b: CameraView): boolean {
  return a.kind === 'table' ? b.kind === 'table' : b.kind === 'seat' && a.seat === b.seat;
}
