// The 3D camera must put every table point on the same pixel as the 2D
// projection (camera/camera.ts), or switching renderers would move the table.

import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { camera, lerpPreset, seatView, TABLE_VIEW, worldToScreen, type CameraPreset } from '../src/camera/camera';
import { poseOf, project } from '../src/camera/pose';
import type { Point, Size } from '../src/layout/types';
import { WORLD } from '../src/layout/world';
import { CardActor } from '../src/render/CardActor';
import { CardView2D } from '../src/render/CardView2D';
import { camera3d, tableToWorld3d } from '../src/render/world3d/camera3d';

const VIEWPORTS: readonly Size[] = [{ w: 1920, h: 1080 }, { w: 1600, h: 900 }, { w: 1280, h: 720 }];
const VIEWS = [TABLE_VIEW, seatView(0), seatView(1), seatView(2), seatView(3)];
const STEPS = [0, 0.25, 0.5, 0.75, 1];
/** A 5×5 grid over the table: the four corners, the center and 20 more. */
const POINTS: readonly Point[] = STEPS.flatMap(u => STEPS.map(v => ({ x: u * WORLD.w, y: v * WORLD.h })));

const through3d = (preset: CameraPreset, vp: Size, p: Point, height?: number): Point =>
  project(poseOf(preset, vp), vp, tableToWorld3d(p, height))!;

const gap = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

describe('a preset seen in 3D', () => {
  it('projects the whole table and every seat view onto the 2D pixels', () => {
    for (const vp of VIEWPORTS) {
      for (const view of VIEWS) {
        const preset = camera(view, vp);
        for (const p of POINTS) {
          expect(gap(through3d(preset, vp, p), worldToScreen(preset, p)),
            `${JSON.stringify(view)} @ ${vp.w}x${vp.h}, (${p.x}, ${p.y})`).toBeLessThan(0.5);
        }
      }
    }
  });

  it('stays on the 2D pixels partway through a camera move', () => {
    const vp = VIEWPORTS[0]!;
    const preset = lerpPreset(camera(TABLE_VIEW, vp), camera(seatView(2), vp), 0.4);
    for (const p of POINTS) expect(gap(through3d(preset, vp, p), worldToScreen(preset, p))).toBeLessThan(0.5);
  });

  it('keeps table x to the right, table y toward the viewer and height upward', () => {
    expect(tableToWorld3d({ x: 10, y: 20 })).toEqual({ x: 10, y: 0, z: 20 });
    expect(tableToWorld3d({ x: 10, y: 20 }, 5)).toEqual({ x: 10, y: 5, z: 20 });
    const vp = VIEWPORTS[0]!;
    const { eye } = poseOf(camera(TABLE_VIEW, vp), vp);
    const target = { x: WORLD.w / 2, y: 0, z: WORLD.h / 2 };
    expect(eye.y).toBeGreaterThan(0);
    expect(eye.z).toBeGreaterThan(target.z);
    expect(Math.hypot(eye.x - target.x, eye.y - target.y, eye.z - target.z)).toBeCloseTo(1500, 6);
  });

  it('gives the vertical field of view in radians and the slide in fractions of the viewport', () => {
    const vp = { w: 1600, h: 900 };
    const { fovY, viewOffset } = poseOf({ x: 100, y: 50, scale: 0.3, tilt: 0.2 }, vp);
    expect(fovY).toBeCloseTo(2 * Math.atan(900 / (2 * 1500 * 0.3)), 10);
    expect(viewOffset.x).toBeCloseTo((WORLD.w / 2 * 0.3 + 100) / 1600 - 0.5, 10);
    expect(viewOffset.y).toBeCloseTo((WORLD.h / 2 * 0.3 + 50) / 900 - 0.5, 10);
  });

  // 2D lifts a card by sliding it toward the far edge *on the table plane*, so
  // parity means the same slide in 3D, not a height above the felt.
  it.each([['upright', 0], ['tapped', Math.PI / 2]])('a lifted %s card matches 2D when the lift is a slide on the table, not a height', (_, rotation) => {
    const LIFT = 90;
    const vp = VIEWPORTS[0]!;
    const preset = camera(TABLE_VIEW, vp);
    const texture = new Texture({ source: new TextureSource({ width: 200, height: 280 }) });
    const actor = new CardActor('k', 'id', texture);
    actor.snapTo({ x: 600, y: 700, rotation, scale: 0.5, zone: 'battlefield', faceUp: true });
    const view = new CardView2D(texture);
    view.apply({ ...actor.pose(), lift: LIFT },
      { toScreen: p => worldToScreen(preset, p), scaleAt: () => preset.scale });

    const center = { x: 600, y: 700 - LIFT };
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
      .map(([sx, sy]) => [sx! * 50, sy! * 70] as const)
      .map(([x, y]) => ({
        x: center.x + x * Math.cos(rotation) - y * Math.sin(rotation),
        y: center.y + x * Math.sin(rotation) + y * Math.cos(rotation),
      }));
    corners.forEach((c, i) => expect(gap(through3d(preset, vp, c), view.corners[i]!)).toBeLessThan(1));

    // A physical height of the same size reads far lower on screen.
    const raised = through3d(preset, vp, { x: 600, y: 700 }, LIFT);
    expect(gap(raised, worldToScreen(preset, center))).toBeGreaterThan(20);
    view.destroy();
  });
});

describe('camera3d', () => {
  it('is the preset’s pose, aimed at the table center', () => {
    const vp = VIEWPORTS[1]!;
    const preset = camera(seatView(1), vp);
    const { eye, fovY, viewOffset } = poseOf(preset, vp);
    expect(camera3d(preset, vp))
      .toEqual({ position: eye, target: { x: WORLD.w / 2, y: 0, z: WORLD.h / 2 }, fovY, viewOffset });
  });
});
