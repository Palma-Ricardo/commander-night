// The grid that card spots lie on (protocol §10.2). Spots are compared exactly: the bridge
// computes the same doubles.

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cellOf, defaultCell, GRID, snap, spotOf } from '../src/state/grid';

interface Point { i: number; j: number }
interface Shared {
  spots: (Point & { u: number; v: number })[];
  snap: (Point & { u: number; v: number })[];
  defaultCells: (Point & { index: number; lands: boolean })[];
}
/** The bridge asserts the same file, in PlacementTest. */
const shared = JSON.parse(fs.readFileSync(
  new URL('../../../docs/protocol/samples/grid.json', import.meta.url), 'utf8')) as Shared;

describe('the grid', () => {
  it('is 80 by 32 tiles, and a cell 5 by 4', () => {
    expect(GRID).toEqual({ cols: 80, rows: 32, cellCols: 5, cellRows: 4 });
  });

  it('is the one the bridge has', () => {
    expect([shared.spots.length, shared.snap.length, shared.defaultCells.length]).toEqual([10, 15, 18]);
    for (const { i, j, u, v } of shared.spots) expect(spotOf(i, j)).toStrictEqual({ u, v });
    for (const { i, j, u, v } of shared.snap) expect(snap(u, v), `${u}, ${v}`).toStrictEqual(spotOf(i, j));
    for (const { index, lands, i, j } of shared.defaultCells) {
      expect(defaultCell(index, lands), `${index} ${lands}`).toStrictEqual({ i, j });
    }
  });

  it('snaps each of its points to itself', () => {
    for (let i = 0; i <= 75; i++) {
      for (let j = 0; j <= 28; j++) {
        const { u, v } = spotOf(i, j);
        expect(snap(u, v)).toStrictEqual({ u, v });
        expect(cellOf(u, v)).toStrictEqual({ i, j });
      }
    }
  });
});

describe('the default cells', () => {
  it('are 96 for permanents, 16 a row from the gap, and 32 for lands, from the rail', () => {
    for (let n = 0; n < 96; n++) expect(defaultCell(n, false)).toEqual({ i: 5 * (n % 16), j: 4 * Math.floor(n / 16) });
    for (let n = 0; n < 32; n++) expect(defaultCell(n, true)).toEqual({ i: 5 * (n % 16), j: n < 16 ? 28 : 24 });
  });
});
