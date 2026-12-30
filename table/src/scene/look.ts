// Flying the 3D table's camera: while the right mouse button is held, the pointer looks
// around, W A S D move the eye over the ground and the wheel moves it along the view. This
// is the gesture alone, free of Pixi and of the DOM: the scene tells it what the player
// does, and asks it once a frame where that takes the camera.

import { basis, sameCamera, type CameraPose, type Vec3 } from '../camera/pose';
import type { Point } from '../layout/types';
import { clampEye, type RoomBounds } from '../render/world3d/room-bounds';
import { DRAG_SLOP_PX } from '../tuning';

/** Pointer travel (px) before the held button is a look, not a right-click. */
export const LOOK_SLOP_PX = DRAG_SLOP_PX;
export const LOOK_RAD_PER_PX = 0.004;
/** How fast the keys move the eye, in table units per second. */
export const LOOK_PAN_PER_S = 1200;
/** How far a notch of the wheel moves it along the view, in table units. */
export const LOOK_WHEEL_STEP = 120;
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
  /** Where the pointer was when its travel was last taken into account. */
  private from: Point = { x: 0, y: 0 };
  /** Not yet taken by `step`: pointer travel, in px, and wheel notches, forward positive. */
  private travel: Point = { x: 0, y: 0 };
  private notches = 0;
  private readonly down = new Set<string>();

  /** The right button went down on the canvas. */
  press(p: Point): void {
    this.end();
    this.isHeld = true;
    this.from = p;
  }

  /** A pointer move. The button let go of while another is down, or outside the window,
   *  is told by no event of its own, only by `buttons`. */
  move(p: Point, buttons: number): void {
    if (!this.isHeld) return;
    if ((buttons & RIGHT_BUTTON) === 0) { this.end(); return; }
    const dx = p.x - this.from.x, dy = p.y - this.from.y;
    if (!this.hasMoved && Math.hypot(dx, dy) < LOOK_SLOP_PX) return;
    this.hasMoved = true;
    this.travel = { x: this.travel.x + dx, y: this.travel.y + dy };
    this.from = p;
  }

  /** A key went down or up, by `KeyboardEvent.code`; whether the look takes it. */
  key(code: string, down: boolean): boolean {
    if (!this.isHeld || KEYS[code] === undefined) return false;
    if (down) {
      this.down.add(code);
      this.hasMoved = true;
    } else {
      this.down.delete(code);
    }
    return true;
  }

  /** The wheel turned; whether the look takes it. */
  wheel(deltaY: number): boolean {
    if (!this.isHeld) return false;
    this.notches -= Math.sign(deltaY);
    this.hasMoved = true;
    return true;
  }

  end(): void {
    this.isHeld = false;
    this.hasMoved = false;
    this.travel = { x: 0, y: 0 };
    this.notches = 0;
    this.down.clear();
  }

  get held(): boolean { return this.isHeld; }

  /** Past the slop, or a key or the wheel was used: no longer a right-click. */
  get moved(): boolean { return this.hasMoved; }

  /** Where all that came in since the last step takes the camera from `pose`. Undefined
   *  when that is nowhere. */
  step(dtMs: number, pose: CameraPose, bounds: RoomBounds): CameraPose | undefined {
    if (!this.hasMoved) return undefined;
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
