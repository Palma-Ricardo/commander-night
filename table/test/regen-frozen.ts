// Writes test/frozen-numbers.ts from the current camera. Run it by hand, from `table/`, when the
// table's size or the framing of a view is changed on purpose, and look at the table before the
// new numbers are kept (`npm run e2e:parity` takes the pictures). The suite never runs it:
//
//   node --input-type=module -e "import('vite').then(v => v.runnerImport('./test/regen-frozen.ts'))"

import { writeFileSync } from 'node:fs';
import { camera, lerpPreset, seatView, TABLE_VIEW, type CameraPreset } from '../src/camera/camera';
import { poseOf, project, seatPose, type CameraPose } from '../src/camera/pose';
import { matchedPose } from '../src/camera/stance';
import type { Size } from '../src/layout/types';
import { MIDDLE, WORLD } from '../src/layout/world';

const VIEWS = [['the table', TABLE_VIEW], ...[0, 1, 2, 3].map(s => [`seat ${s}`, seatView(s)] as const)] as const;
const size = (w: number, h: number): Size => ({ w, h });

/** Where the preset puts a table point, on the screen. */
const seen = (preset: CameraPreset, vp: Size, x: number, y: number): [number, number] => {
  const at = project(poseOf(preset, vp), vp, { x, y: 0, z: y })!;
  return [at.x, at.y];
};
/** The far edge's left and right end and y, then the near edge's. */
const felt = (preset: CameraPreset, vp: Size): number[] => {
  const [farL, farY] = seen(preset, vp, 0, 0), [farR] = seen(preset, vp, WORLD.w, 0);
  const [nearL, nearY] = seen(preset, vp, 0, WORLD.h), [nearR] = seen(preset, vp, WORLD.w, WORLD.h);
  return [farL, farR, farY, nearL, nearR, nearY];
};
const corners = (preset: CameraPreset, vp: Size): [number, number][] =>
  ([[0, 0], [WORLD.w, 0], [WORLD.w, WORLD.h], [0, WORLD.h], [MIDDLE.x, MIDDLE.y]] as const)
    .map(([x, y]) => seen(preset, vp, x, y));

const HD = size(1920, 1080), VP = size(1600, 900);
const partway = lerpPreset(camera(TABLE_VIEW, HD), camera(seatView(2), HD), 0.4);
/** A card of the hand's size at (800, 690) on the screen, held up to the camera. */
const held = (pose: CameraPose): number[] => {
  const card = matchedPose(pose, VP, { x: 800, y: 690, rotation: 0, scale: 198 * 0.9 / 280 }, { w: 200, h: 280 });
  return [card.x, card.stance.height, card.y, card.scale];
};
const mine = camera(seatView(0), VP);

const rows = (list: readonly unknown[]): string => list.map(row => `    ${JSON.stringify(row)},\n`).join('');
const bySize = (sizes: readonly Size[], of: (preset: CameraPreset, vp: Size) => unknown): string =>
  sizes.map(vp => `  '${vp.w}x${vp.h}': [\n${rows(VIEWS.map(([, view]) => of(camera(view, vp), vp)))}  ],\n`).join('');

writeFileSync(new URL('./frozen-numbers.ts', import.meta.url), `// Written by regen-frozen.ts from the camera as it was then. Do not edit it by hand.
//
// Up to the larger table these numbers came from the 2D table's own projection, which shared no
// code with the 3D camera's. That check could not outlive the old size: now they only show that
// the camera has not changed since they were written, and that renderers agree with it.

/** The felt on the screen, in the whole table's view and then seats 0 to 3's: its far edge's left
 *  and right end and y, then its near edge's. */
export const FROZEN = {
${bySize([VP, size(1280, 720)], felt)}} as const;

/** In the same views, [x, y] on the screen of the felt's corners, from its top left clockwise,
 *  and its center. Only the last size has the compact layout. */
export const FRAMING = {
${bySize([HD, size(1280, 720), size(1560, 720), size(844, 390)], corners)}} as const;

/** The felt, as in \`FROZEN\`, 0.4 of the way from the whole table to seat 2 at 1920×1080. */
export const PARTWAY = ${JSON.stringify(felt(partway, HD))} as const;

/** x, height, y and scale of a hand card at (800, 690) of 1600×900, held up to the camera. */
export const HELD = {
  table: ${JSON.stringify(held(poseOf(camera(TABLE_VIEW, VP), VP)))},
  seat: ${JSON.stringify(held(poseOf(mine, VP)))},
  farSeat: ${JSON.stringify(held(seatPose(mine, VP, Math.PI)))},
} as const;
`);
