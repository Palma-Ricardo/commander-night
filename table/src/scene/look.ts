// Flying the 3D table's camera: while the right mouse button is held, the pointer turns the
// view about the point of the table it looks at, W A S D move the eye over the ground and the wheel moves it along the view. This
// is the gesture alone, free of Pixi and of the DOM: the scene tells it what the player
// does, and asks it once a frame where that takes the camera.

import {
  basis, eyeSeeing, orbitPivot, sameCamera, see, turnBetween, type CameraPose, type Seen, type Vec3,
} from '../camera/pose';
import type { Point, Size } from '../layout/types';
import { clampEye, type RoomBounds } from '../render/world3d/room-bounds';
import { DRAG_SLOP_PX } from '../tuning';

/** The pointer travel (px) up to which the held button is still a right-click. */
export const LOOK_SLOP_PX = DRAG_SLOP_PX;
export const LOOK_RAD_PER_PX = 0.004;
/** How fast the keys move the eye, in table units per second. */
export const LOOK_PAN_PER_S = 1200;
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

/** Halvings that find where the felt stops the eye, to well under a pixel. */
const FLOOR_STEPS = 40;

/** What `step` has to know besides the pose. */
export interface LookRoom { bounds: RoomBounds; viewport: Size }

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
   *  reported only now. */
  end(): void {
    this.drop();
    this.isHeld = false;
    this.isSpent = false;
  }

  /** The camera was sent elsewhere. Until the button is up the look moves it no more, but
   *  still takes its keys and the wheel, and is no right-click. */
  spend(): void {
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

  /** Where all that came in since the last step takes the camera from `pose`. Undefined
   *  when that is nowhere. */
  step(dtMs: number, pose: CameraPose, room: LookRoom): CameraPose | undefined {
    if (!this.active) return undefined;
    const { travel, notches } = this;
    this.travel = { x: 0, y: 0 };
    this.notches = 0;
    const next = travel.x === 0 && travel.y === 0 ? { ...pose } : this.turn(pose, travel, room);
    const { eye } = next;
    const to = this.moveEye(next, notches * LOOK_WHEEL_STEP, dtMs);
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

  private moveEye(pose: CameraPose, dolly: number, dtMs: number): Vec3 {
    const { forward } = basis(pose);
    let right = 0, ahead = 0;
    for (const code of this.down) {
      right += KEYS[code]!.right;
      ahead += KEYS[code]!.ahead;
    }
    const pan = LOOK_PAN_PER_S * dtMs / 1000 / (Math.hypot(right, ahead) || 1);
    const sin = Math.sin(pose.yaw), cos = Math.cos(pose.yaw);
    return {
      x: pose.eye.x + dolly * forward.x + pan * (right * cos - ahead * sin),
      y: pose.eye.y + dolly * forward.y,
      z: pose.eye.z + dolly * forward.z - pan * (right * sin + ahead * cos),
    };
  }
}
