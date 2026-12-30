// Flying the 3D table's camera: while the right mouse button is held, the pointer turns the
// view about the point of the table it looks at, W A S D move the eye over the ground and the
// wheel moves it along the view. This is the gesture alone, free of Pixi and of the DOM: the
// scene tells it what the player does, and asks it once a frame where that takes the camera.

import {
  basis, eyeSeeing, orbitPivot, sameCamera, see, turnBetween, type CameraPose, type Seen, type Vec3,
} from '../camera/pose';
import type { Point, Size } from '../layout/types';
import { clampEye, type RoomBounds } from '../render/world3d/room-bounds';
import { DRAG_SLOP_PX, PAN_OVERSHOOT, PAN_RISE_MS, PAN_SETTLE_MS } from '../tuning';

/** The pointer travel (px) up to which the held button is still a right-click. */
export const LOOK_SLOP_PX = DRAG_SLOP_PX;
export const LOOK_RAD_PER_PX = 0.004;
/** How fast the keys move the eye once it has got going, in table units per second. */
export const LOOK_PAN_PER_S = 2000;
/** How far a notch of the wheel moves it along the view, in table units. */
export const LOOK_WHEEL_STEP = 120;
/** The px a classic wheel scrolls by in one notch. A finer wheel or a trackpad sends less. */
const NOTCH_PX = 100;
/** Px per unit of `WheelEvent.deltaY` in each `deltaMode`: px, lines, and pages, which are
 *  taken as three notches and not as the height of anything. */
const WHEEL_PX = [1, 33, 300];
export const LOOK_PITCH_MIN = -89 * Math.PI / 180;
export const LOOK_PITCH_MAX = 45 * Math.PI / 180;

const clampPitch = (pitch: number): number => Math.min(LOOK_PITCH_MAX, Math.max(LOOK_PITCH_MIN, pitch));

/** The right button's bit in `PointerEvent.buttons`. */
const RIGHT_BUTTON = 2;

/** What each key does, by its place on the keyboard: steps to the right and ahead. */
const KEYS: Readonly<Record<string, { right: number; ahead: number }>> = {
  KeyW: { right: 0, ahead: 1 },
  KeyA: { right: -1, ahead: 0 },
  KeyS: { right: 0, ahead: -1 },
  KeyD: { right: 1, ahead: 0 },
};

// Coming to rest is a damped spring about the resting point: what is left of the way shrinks as
// e^(-decay·s)·cos(swing·s), s in seconds. A cosine crosses zero, comes back, and is at zero
// again after three quarters of its period, which is where the movement ends.
const REST_SWING = 1.5 * Math.PI / (PAN_SETTLE_MS / 1000);
/** Decay over swing for the most it goes past zero to be `PAN_OVERSHOOT`, which is
 *  e^(-r·(π - atan r)) / √(1 + r²) for a ratio r: solved by putting r back in. */
const REST_RATIO = (() => {
  let r = 1;
  for (let i = 0; i < 50; i++) r = -Math.log(PAN_OVERSHOOT * Math.hypot(1, r)) / (Math.PI - Math.atan(r));
  return r;
})();
const REST_DECAY = REST_RATIO * REST_SWING;

/** `ms` into coming to rest from a speed of 1 per second: how far it has gone, and its speed. */
function resting(ms: number): { far: number; speed: number } {
  if (ms >= PAN_SETTLE_MS) return { far: 1 / REST_DECAY, speed: 0 };
  const s = ms / 1000, left = Math.exp(-REST_DECAY * s);
  const cos = Math.cos(REST_SWING * s), sin = Math.sin(REST_SWING * s);
  return { far: (1 - left * cos) / REST_DECAY, speed: left * (cos + sin / REST_RATIO) };
}

/** A way or a speed over the ground. */
interface Ground { x: number; z: number }
const STILL: Ground = { x: 0, z: 0 };
const isStill = (g: Ground): boolean => g.x === 0 && g.z === 0;

/** Halvings that find where the felt stops the eye, to well under a pixel. */
const FLOOR_STEPS = 40;

/** What `step` has to know besides the pose. Under reduced motion the keys move the eye at
 *  one speed, and it stops dead. */
export interface LookRoom { bounds: RoomBounds; viewport: Size; reducedMotion: boolean }

/** The point the view turns about, and where the camera has it: turning keeps both, so the
 *  point stays in its place on the screen. */
interface Orbit { pivot: Vec3; seen: Seen }

/** The eye that has the pivot where `orbit` says. If that is past a wall or the ceiling, it
 *  is as far toward the pivot as brings it back: it slides along them as the view turns. */
function eyeAround({ pivot, seen }: Orbit, turn: { yaw: number; pitch: number }, bounds: RoomBounds): Vec3 {
  const eye = eyeSeeing(turn, pivot, seen);
  const x = eye.x - pivot.x, y = eye.y - pivot.y, z = eye.z - pivot.z;
  const part = (by: number, min: number, max: number): number => by > max ? max / by : by < min ? min / by : 1;
  const t = Math.min(
    part(x, bounds.minX - pivot.x, bounds.maxX - pivot.x),
    part(z, bounds.minZ - pivot.z, bounds.maxZ - pivot.z),
    part(y, -Infinity, bounds.maxY - pivot.y));
  return { x: pivot.x + t * x, y: pivot.y + t * y, z: pivot.z + t * z };
}

export class LookGesture {
  private isHeld = false;
  private hasMoved = false;
  /** The camera was sent elsewhere while the button is still down: it does no more. */
  private isSpent = false;
  /** Where the pointer was when its travel was last taken into account. */
  private from: Point = { x: 0, y: 0 };
  /** Not yet taken by `step`: pointer travel, in px, and wheel notches, forward positive. */
  private travel: Point = { x: 0, y: 0 };
  private notches = 0;
  private readonly down = new Set<string>();
  /** How fast the eye goes over the ground now, per second. */
  private velocity = STILL;
  /** It is coming to rest: from which velocity, and for how long already. */
  private rest?: { from: Ground; ms: number };
  /** From the first turn of the view until the button is up. */
  private orbit?: Orbit;

  /** The right button went down on the canvas. */
  press(p: Point): void {
    this.clear();
    this.isHeld = true;
    this.from = p;
  }

  /** A pointer move. The button let go of while another is down, or outside the window,
   *  is told by no event of its own, only by `buttons`. */
  move(p: Point, buttons: number): void {
    if (!this.isHeld) return;
    if ((buttons & RIGHT_BUTTON) === 0) { this.end(); return; }
    if (this.isSpent) return;
    const dx = p.x - this.from.x, dy = p.y - this.from.y;
    if (!this.hasMoved && Math.hypot(dx, dy) <= LOOK_SLOP_PX) return;
    this.hasMoved = true;
    this.travel = { x: this.travel.x + dx, y: this.travel.y + dy };
    this.from = p;
  }

  /** A key went down or up, by `KeyboardEvent.code`; whether the look takes it. */
  key(code: string, down: boolean): boolean {
    if (!this.isHeld || KEYS[code] === undefined) return false;
    if (!down) {
      this.down.delete(code);
    } else if (!this.isSpent) {
      this.down.add(code);
      this.hasMoved = true;
    }
    return true;
  }

  /** The wheel turned, by a `WheelEvent`'s delta and mode; whether the look takes it. */
  wheel(delta: number, mode = 0): boolean {
    if (!this.isHeld) return false;
    if (this.isSpent) return true;
    this.notches -= delta * (WHEEL_PX[mode] ?? 1) / NOTCH_PX;
    this.hasMoved = true;
    return true;
  }

  /** The button is up. `moved` still says what its press came to, for a right-click that is
   *  reported only now. The eye stops at once if a key is still down, but one that is coming to
   *  rest goes on to do so. */
  end(): void {
    if (!this.settling) this.halt();
    this.drop();
    this.isHeld = false;
    this.isSpent = false;
  }

  /** The camera was sent elsewhere. Until the button is up the look moves it no more, but
   *  still takes its keys and the wheel, and is no right-click. */
  spend(): void {
    this.halt();
    if (!this.isHeld) return;
    this.drop();
    this.isSpent = true;
    this.hasMoved = true;
  }

  /** Another press begins, so the last look is forgotten. */
  clear(): void {
    this.end();
    this.hasMoved = false;
  }

  private halt(): void {
    this.velocity = STILL;
    this.rest = undefined;
  }

  /** Forget what `step` has not taken, and what the view turned about. */
  private drop(): void {
    this.travel = { x: 0, y: 0 };
    this.notches = 0;
    this.down.clear();
    this.orbit = undefined;
  }

  /** The button is down and the look not spent, though it may yet be a right-click. */
  get held(): boolean { return this.isHeld && !this.isSpent; }

  /** Past the slop, or a key or the wheel was used: no right-click. */
  get moved(): boolean { return this.hasMoved; }

  /** It is moving the camera now. */
  get active(): boolean { return this.held && this.hasMoved; }

  /** The keys are up and the eye is not at rest yet, whether or not the button is still down. */
  get settling(): boolean { return this.rest !== undefined || (this.down.size === 0 && !isStill(this.velocity)); }

  /** Where all that came in since the last step takes the camera from `pose`. Undefined
   *  when that is nowhere. */
  step(dtMs: number, pose: CameraPose, room: LookRoom): CameraPose | undefined {
    if (!this.active && !this.settling) return undefined;
    const { travel, notches } = this;
    this.travel = { x: 0, y: 0 };
    this.notches = 0;
    const next = travel.x === 0 && travel.y === 0 ? { ...pose } : this.turn(pose, travel, room);
    const { eye } = next;
    const to = this.moveEye(next, notches * LOOK_WHEEL_STEP, this.pan(next.yaw, dtMs, room.reducedMotion));
    next.eye = clampEye(to, room.bounds);
    // The keys and the wheel move the eye and not the pivot.
    if (this.orbit !== undefined && (to.x !== eye.x || to.y !== eye.y || to.z !== eye.z)) {
      this.orbit.seen = see(next, this.orbit.pivot);
    }
    return sameCamera(next, pose) ? undefined : next;
  }

  /** `pose` turned by the pointer's travel, about the pivot. The eye goes no lower than its
   *  bounds: the pitch ends where it would. */
  private turn(pose: CameraPose, travel: Point, { bounds, viewport }: LookRoom): CameraPose {
    if (this.orbit === undefined) {
      const pivot = orbitPivot(pose, viewport);
      this.orbit = { pivot, seen: see(pose, pivot) };
    }
    const { orbit } = this;
    const yaw = pose.yaw - travel.x * LOOK_RAD_PER_PX;
    let pitch = clampPitch(pose.pitch - travel.y * LOOK_RAD_PER_PX);
    if (yaw === pose.yaw && pitch === pose.pitch) return { ...pose };
    const eyeAt = (at: number): Vec3 => eyeAround(orbit, { yaw, pitch: at }, bounds);
    if (eyeAt(pitch).y < bounds.minY) {
      // The eye is highest where the pivot is straight below it, and falls all the way from there.
      let low = pitch;
      let high = pitch + turnBetween(pitch + Math.atan2(orbit.seen.above, orbit.seen.depth), -Math.PI / 2);
      for (let i = 0; i < FLOOR_STEPS; i++) {
        const mid = (low + high) / 2;
        if (eyeAt(mid).y < bounds.minY) low = mid; else high = mid;
      }
      pitch = clampPitch(high);
    }
    return { ...pose, yaw, pitch, eye: eyeAt(pitch) };
  }

  private moveEye({ eye, ...turn }: CameraPose, dolly: number, pan: Ground): Vec3 {
    const { forward } = basis(turn);
    return {
      x: eye.x + dolly * forward.x + pan.x,
      y: eye.y + dolly * forward.y,
      z: eye.z + dolly * forward.z + pan.z,
    };
  }

  /** How far over the ground the keys take the eye in this step. */
  private pan(yaw: number, dtMs: number, reducedMotion: boolean): Ground {
    let right = 0, ahead = 0;
    for (const code of this.down) {
      right += KEYS[code]!.right;
      ahead += KEYS[code]!.ahead;
    }
    if (right === 0 && ahead === 0) return this.comeToRest(dtMs);
    this.rest = undefined;
    const speed = LOOK_PAN_PER_S / Math.hypot(right, ahead);
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const full = { x: speed * (right * cos - ahead * sin), z: -speed * (right * sin + ahead * cos) };
    if (reducedMotion) {
      this.velocity = STILL;
      return { x: full.x * dtMs / 1000, z: full.z * dtMs / 1000 };
    }
    // The velocity changes evenly until it is the full one, perhaps within this step.
    const from = this.velocity;
    const change = { x: full.x - from.x, z: full.z - from.z };
    const rise = Math.hypot(change.x, change.z) / LOOK_PAN_PER_S * PAN_RISE_MS;
    const rising = Math.min(dtMs, rise);
    const part = rise === 0 ? 1 : rising / rise;
    const to = { x: from.x + part * change.x, z: from.z + part * change.z };
    this.velocity = to;
    const way = (a: number, b: number): number => ((a + b) / 2 * rising + b * (dtMs - rising)) / 1000;
    return { x: way(from.x, to.x), z: way(from.z, to.z) };
  }

  private comeToRest(dtMs: number): Ground {
    if (this.rest === undefined && isStill(this.velocity)) return STILL;
    const { from, ms } = this.rest ?? { from: this.velocity, ms: 0 };
    const now = resting(ms), then = resting(ms + dtMs);
    const over = ms + dtMs >= PAN_SETTLE_MS;
    this.rest = over ? undefined : { from, ms: ms + dtMs };
    this.velocity = over ? STILL : { x: from.x * then.speed, z: from.z * then.speed };
    const far = then.far - now.far;
    return { x: from.x * far, z: from.z * far };
  }
}
