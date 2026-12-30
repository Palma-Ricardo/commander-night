// Flying the 3D table's camera: while the right mouse button is held, the pointer looks
// around, W A S D move the eye over the ground and the wheel moves it along the view. This
// is the gesture alone, free of Pixi and of the DOM: the scene tells it what the player
// does, and asks it once a frame where that takes the camera.

import { basis, sameCamera, type CameraPose, type Vec3 } from '../camera/pose';
import type { Point } from '../layout/types';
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

/** The right button's bit in `PointerEvent.buttons`. */
const RIGHT_BUTTON = 2;

/** What each key does, by its place on the keyboard: steps to the right and ahead. */
const KEYS: Readonly<Record<string, { right: number; ahead: number }>> = {
  KeyW: { right: 0, ahead: 1 },
  KeyA: { right: -1, ahead: 0 },
  KeyS: { right: 0, ahead: -1 },
  KeyD: { right: 1, ahead: 0 },
};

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
  /** Keys pressed during a look and not let go of since. */
  private readonly taken = new Set<string>();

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

  /** A key went down or up, by `KeyboardEvent.code`; whether the look takes it. One still
   *  down when the look ends goes on repeating: those are the look's too, or a held A
   *  would answer the prompt. */
  key(code: string, down: boolean, repeat = false): boolean {
    if (KEYS[code] === undefined) return false;
    if (!down) this.taken.delete(code);
    if (!this.isHeld) return down && repeat && this.taken.has(code);
    if (down) this.taken.add(code);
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

  /** Forget what `step` has not taken. */
  private drop(): void {
    this.travel = { x: 0, y: 0 };
    this.notches = 0;
    this.down.clear();
  }

  /** The button is down and the look not spent, though it may yet be a right-click. */
  get held(): boolean { return this.isHeld && !this.isSpent; }

  /** Past the slop, or a key or the wheel was used: no right-click. */
  get moved(): boolean { return this.hasMoved; }

  /** It is moving the camera now. */
  get active(): boolean { return this.held && this.hasMoved; }

  /** Where all that came in since the last step takes the camera from `pose`. Undefined
   *  when that is nowhere. */
  step(dtMs: number, pose: CameraPose, bounds: RoomBounds): CameraPose | undefined {
    if (!this.active) return undefined;
    const { travel, notches } = this;
    this.travel = { x: 0, y: 0 };
    this.notches = 0;
    const yaw = pose.yaw - travel.x * LOOK_RAD_PER_PX;
    const pitch = Math.min(LOOK_PITCH_MAX, Math.max(LOOK_PITCH_MIN, pose.pitch - travel.y * LOOK_RAD_PER_PX));
    const next = { ...pose, yaw, pitch };
    next.eye = clampEye(this.moveEye(next, notches * LOOK_WHEEL_STEP, dtMs), bounds);
    return sameCamera(next, pose) ? undefined : next;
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
