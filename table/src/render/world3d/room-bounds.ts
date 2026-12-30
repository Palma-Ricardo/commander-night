// The size of the room around the 3D table, in table units (y up from the felt), and where
// in it the free camera's eye may be. Numbers only, so the main bundle can have them.

import type { Vec3 } from '../../camera/pose';

export interface RoomBounds { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }

/** The walls, the floor and the ceiling. */
export const ROOM = { floorY: -1000, ceilingY: 2612, minX: -2942, maxX: 5458, minZ: -3382, maxZ: 5018 } as const;

/** The wood under the felt: how high its top and its underside are, and how far it reaches
 *  past the felt all round. The top is just below the felt, so the two never share a depth. */
export const TABLE_BODY = { top: -2, bottom: -62, rim: 14 } as const;

/** Clear of the walls, always above the felt, and below the ceiling and its lamp. */
export const EYE_BOUNDS: RoomBounds = { minX: -2742, maxX: 5258, minY: 80, maxY: 1850, minZ: -3182, maxZ: 4818 };

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

/** The nearest point in `bounds`. */
export function clampEye(eye: Vec3, bounds: RoomBounds): Vec3 {
  return {
    x: clamp(eye.x, bounds.minX, bounds.maxX),
    y: clamp(eye.y, bounds.minY, bounds.maxY),
    z: clamp(eye.z, bounds.minZ, bounds.maxZ),
  };
}
