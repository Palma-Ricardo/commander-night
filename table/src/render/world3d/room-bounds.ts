// The size of the room around the 3D table, in table units (y up from the felt), and where
// in it the free camera's eye may be. Numbers only, so the main bundle can have them.

import { EYE_DISTANCE, type Vec3 } from '../../camera/pose';
import { WORLD } from '../../layout/world';

export interface RoomBounds { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }

/** The box around the table that reaches `x` past its ends and `z` past its long sides. */
const around = (x: number, z: number) => ({ minX: -x, maxX: WORLD.w + x, minZ: -z, maxZ: WORLD.h + z });

/** How high the eye may be: over a preset's, which is less than `EYE_DISTANCE` up. */
const EYE_TOP = Math.ceil(EYE_DISTANCE) + 350;
/** Where the shade of the lamp under the ceiling begins, a little over the highest eye. */
export const SHADE_Y = EYE_TOP + 118;
/** The walls, the floor and the ceiling, which is as far over the shade as the lamp is high. */
export const ROOM = { floorY: -1000, ceilingY: SHADE_Y + 644, ...around(2942, 3382) } as const;

/** The wood under the felt: how high its top and its underside are, and how far it reaches
 *  past the felt all round. The top is just below the felt, so the two never share a depth. */
export const TABLE_BODY = { top: -2, bottom: -62, rim: 14 } as const;

/** Clear of the walls, always above the felt, and below the ceiling and its lamp. */
export const EYE_BOUNDS: RoomBounds = { minY: 80, maxY: EYE_TOP, ...around(2742, 3182) };

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

/** The nearest point in `bounds`. */
export function clampEye(eye: Vec3, bounds: RoomBounds): Vec3 {
  return {
    x: clamp(eye.x, bounds.minX, bounds.maxX),
    y: clamp(eye.y, bounds.minY, bounds.maxY),
    z: clamp(eye.z, bounds.minZ, bounds.maxZ),
  };
}
