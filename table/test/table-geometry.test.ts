// The table's size (docs/plans/2026-12-30-expanded-client-followups.md, Round 2): a mat holds
// 16 by 8 cards, a gap four cards deep parts the near mats from the far ones, and the room
// and the camera are as large as that needs.

import { spotOf } from '@night/core/state/grid';
import { describe, expect, it, vi } from 'vitest';
import { FillGradient, RenderTexture, type GenerateTextureOptions, type Renderer } from 'pixi.js';
import { camera, rectVisible, seatView, TABLE_VIEW } from '../src/camera/camera';
import { FAR, poseOf, seatPose } from '../src/camera/pose';
import { boardRect, spotToWorld } from '../src/layout/board-rect';
import type { Point, Rect } from '../src/layout/types';
import {
  BOARD_COLS, BOARD_ROWS, CARD_H, CARD_W, CELL_H, CELL_W, CENTER_GAP, gapRect, layoutWorld, MIDDLE,
  opponentHandHalfWidth, OPP_HAND_SCALE, PILE_FOOTPRINT, RAIL, seatLayouts, TABLE_GROWTH, TILE_H, TILE_W, WORLD,
  TAP_ANGLE, type SeatLayout,
} from '../src/layout/world';
import { WORLD_HAND } from '../src/layout/world-hand';
import { worldToSeatPoint } from '../src/layout/seat-point';
import { bakeFelt } from '../src/render/world/felt';
import { clampEye, EYE_BOUNDS, ROOM, SHADE_Y } from '../src/render/world3d/room-bounds';
import { boxOf, FURNITURE } from '../src/render/world3d/room-models';
import { LOOK_PAN_PER_S, LOOK_WHEEL_STEP } from '../src/scene/look';
import { ORBIT_REACH } from '../src/tuning';
import { fourSeats, mkCreature, mkLand, mkPerm, mkPlayer, mkState } from './helpers';
import { standInCanvas } from './scene-harness';

standInCanvas();

const seats = seatLayouts(fourSeats());
const [you, next, across, last] = seats as [SeatLayout, SeatLayout, SeatLayout, SeatLayout];
/** The place of grid point (i, j). */
const at = (seat: SeatLayout, i: number, j: number): Point =>
  spotToWorld(seats, { seat: seat.player.id, ...spotOf(i, j) })!;
const apart = (a: Rect, b: Rect): boolean =>
  a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

describe('a mat\u2019s board', () => {
  it('is 16 by 8 cells of 5 by 4 tiles', () => {
    expect([CELL_W, CELL_H, TILE_W, TILE_H, BOARD_COLS, BOARD_ROWS]).toEqual([140, 128, 28, 32, 16, 8]);
    for (const seat of seats) expect(boardRect(seat)).toMatchObject({ w: 2240, h: 1024 });
  });

  it.each(seats.map(s => [s.display, s] as const))('fits 16 cards in a row and 8 rows at seat %i', (_, seat) => {
    const board = boardRect(seat);
    const row = Array.from({ length: BOARD_COLS }, (_, c) => at(seat, 5 * c, 0));
    row.slice(1).forEach((p, c) =>
      expect(Math.abs(p.x - row[c]!.x) - CARD_W).toBeCloseTo(CELL_W - CARD_W, 9));
    const column = Array.from({ length: BOARD_ROWS }, (_, r) => at(seat, 0, 4 * r));
    column.slice(1).forEach((p, r) =>
      expect(Math.abs(p.y - column[r]!.y) - CARD_H).toBeCloseTo(CELL_H - CARD_H, 9));
    for (const { x, y } of [...row, ...column]) {
      expect(x - CARD_W / 2).toBeGreaterThanOrEqual(board.x);
      expect(x + CARD_W / 2).toBeLessThanOrEqual(board.x + board.w);
      expect(y - CARD_H / 2).toBeGreaterThanOrEqual(board.y);
      expect(y + CARD_H / 2).toBeLessThanOrEqual(board.y + board.h);
    }
  });

  it('is filled from the gap by permanents and from the rail by lands, all of one size', () => {
    const battlefield = [
      ...Array.from({ length: 96 }, (_, i) => mkPerm('p1', mkCreature(`C${i}`))),
      ...Array.from({ length: 32 }, (_, i) => mkPerm('p1', mkLand(`L${i}`))),
    ];
    const state = mkState([mkPlayer('p1', 'You', { human: true, battlefield })], 'p1');
    const cards = layoutWorld(state, {}).filter(p => p.placement.zone === 'battlefield');
    expect(new Set(cards.map(c => c.placement.scale)).size).toBe(1);
    cards.forEach(({ placement: { x, y } }, n) => {
      const lands = n >= 96, i = lands ? n - 96 : n, row = Math.floor(i / BOARD_COLS);
      const want = at(you, 5 * (i % BOARD_COLS), 4 * (lands ? BOARD_ROWS - 1 - row : row));
      expect(x).toBeCloseTo(want.x, 9);
      expect(y).toBeCloseTo(want.y, 9);
    });
  });

  it('has the piles, the nameplate and the opponent\u2019s hand outside it', () => {
    for (const seat of seats) {
      const board = boardRect(seat);
      expect(apart(seat.nameplate, board)).toBe(true);
      const { w, h } = PILE_FOOTPRINT;
      for (const { x, y } of Object.values(seat.piles)) {
        expect(apart({ x: x - w / 2, y: y - h / 2, w, h }, board)).toBe(true);
      }
      const half = opponentHandHalfWidth(seat.player.handSize), tall = 280 * OPP_HAND_SCALE;
      expect(apart({ x: seat.handFan.x - half, y: seat.handFan.y - tall / 2, w: 2 * half, h: tall }, board)).toBe(true);
    }
    expect(WORLD_HAND.z).toBeGreaterThan(WORLD.h);
  });

  it('keeps a card in its last row off the nameplate, tapped too, wherever in the row it is', () => {
    const [cos, sin] = [Math.cos(TAP_ANGLE), Math.sin(TAP_ANGLE)];
    const [w, h] = [CARD_W * cos + CARD_H * sin, CARD_W * sin + CARD_H * cos];
    for (const seat of seats) {
      for (let i = 0; i <= 75; i++) {
        const { x, y } = at(seat, i, 28);
        expect(apart({ x: x - w / 2, y: y - h / 2, w, h }, seat.nameplate), `seat ${seat.display}, ${i}`).toBe(true);
      }
    }
  });

  it('of a far seat is a near one\u2019s, turned about the table\u2019s center', () => {
    for (const [near, far] of [[you, across], [last, next]] as const) {
      for (const [i, j] of [[0, 0], [31, 9], [75, 28]] as const) {
        const a = at(near, i, j), b = at(far, i, j);
        expect(a.x + b.x).toBeCloseTo(WORLD.w, 9);
        expect(a.y + b.y).toBeCloseTo(WORLD.h, 9);
      }
    }
  });
});

describe('between the mats', () => {
  it('is a gap of four cells from the near boards to the far ones, as wide as the table', () => {
    expect(CENTER_GAP).toBe(4 * CELL_H);
    for (const [near, far] of [[you, next], [last, across]] as const) {
      const f = boardRect(far);
      expect(boardRect(near).y - (f.y + f.h)).toBe(CENTER_GAP);
      expect(gapRect()).toEqual({ x: 0, y: f.y + f.h, w: WORLD.w, h: CENTER_GAP });
    }
    expect(MIDDLE).toEqual({ x: WORLD.w / 2, y: WORLD.h / 2 });
  });

  it('leaves the innermost cards of a left and a right mat 180 apart', () => {
    for (const [left, right] of [[you, last], [next, across]] as const) {
      expect(at(right, 75, 0).x - at(left, 75, 0).x - CARD_W).toBeCloseTo(180, 9);
    }
  });

  it('is still somebody\u2019s place for a ping', () => {
    const owner = (dx: number, dy: number): string | undefined =>
      worldToSeatPoint(seats, { x: MIDDLE.x + dx, y: MIDDLE.y + dy })?.seat;
    const x = MIDDLE.x - RAIL - 1, y = CENTER_GAP / 2 - 1;
    expect([owner(-x, y), owner(-x, -y), owner(x, -y), owner(x, y)]).toEqual(seats.map(s => s.player.id));
  });
});

describe('the camera and the room', () => {
  const VIEWPORTS = [{ w: 1600, h: 900 }, { w: 1920, h: 1080 }];

  it.each(VIEWPORTS)('show the whole table, and the whole mat of a seat, at $w by $h', vp => {
    expect(rectVisible(camera(TABLE_VIEW, vp), { x: 0, y: 0, ...WORLD }, vp)).toBe(true);
    for (const { display, mat } of seats) expect(rectVisible(camera(seatView(display), vp), mat, vp)).toBe(true);
  });

  it.each(VIEWPORTS)('have every preset\u2019s eye within its bounds at $w by $h', vp => {
    for (const view of [TABLE_VIEW, ...[0, 1, 2, 3].map(seatView)]) {
      const preset = camera(view, vp);
      for (const { eye } of [poseOf(preset, vp), seatPose(preset, vp, Math.PI)]) {
        expect(clampEye(eye, EYE_BOUNDS)).toEqual(eye);
      }
    }
  });

  it('keep the distance from the table to the walls', () => {
    expect([-ROOM.minX, ROOM.maxX - WORLD.w, -ROOM.minZ, ROOM.maxZ - WORLD.h]).toEqual([2942, 2942, 3382, 3382]);
    const { minX, maxX, minZ, maxZ } = EYE_BOUNDS;
    expect([minX - ROOM.minX, ROOM.maxX - maxX, minZ - ROOM.minZ, ROOM.maxZ - maxZ]).toEqual([200, 200, 200, 200]);
  });

  it('have a chair at the middle of each mat’s outer edge, and a rug with its old margin', () => {
    const chairs = FURNITURE.filter(p => p.model === 'chair').map(({ x, z }) => [x, z]);
    expect(chairs).toEqual(seats.map(({ mat, corner }) => [mat.x + mat.w / 2, corner.bottom ? WORLD.h + 260 : -260]));
    const { min, max } = boxOf(FURNITURE.find(p => p.model === 'rugRectangle')!);
    [-min.x, max.x - WORLD.w, -min.z, max.z - WORLD.h].forEach((out, i) => expect(out).toBeCloseTo(i < 2 ? 940 : 470, 9));
    expect(boxOf(FURNITURE.find(p => p.model === 'lampSquareCeiling')!).min.y).toBeCloseTo(SHADE_Y, 9);
  });

  it('cross the table in the time it took before it grew', () => {
    expect(TABLE_GROWTH).toBe(WORLD.w / 2516);
    expect(WORLD.w / LOOK_PAN_PER_S).toBeCloseTo(2516 / 2000, 9);
    expect(WORLD.w / LOOK_WHEEL_STEP).toBeCloseTo(2516 / 120, 9);
    expect(ORBIT_REACH / WORLD.w).toBeCloseTo(4000 / 2516, 9);
    expect(FAR / WORLD.w).toBeCloseTo(15000 / 2516, 9);
  });
});

it('the felt\u2019s image is no wider than any GPU takes', () => {
  vi.spyOn(FillGradient.prototype, 'buildGradient').mockImplementation(() => {});   // it paints a canvas
  const generateTexture = vi.fn((options: GenerateTextureOptions) => {
    const { width, height } = options.frame!;
    return RenderTexture.create({ width, height, resolution: options.resolution });
  });
  const texture = bakeFelt({ generateTexture } as unknown as Renderer);
  expect([texture.width, texture.height]).toEqual([WORLD.w, WORLD.h]);   // still the table's size when laid on it
  expect(texture.source.pixelWidth).toBeLessThanOrEqual(4096);
  expect(texture.source.pixelWidth).toBeGreaterThan(4000);
});
