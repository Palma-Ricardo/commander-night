// The grid that card spots lie on (protocol §10.2). A spot is a card's center over its
// seat's board, `u` along the rows and `v` from the table's center to the rail; the board
// is 80 by 32 tiles, and a card's cell 5 by 4 of them. The bridge has the same arithmetic
// (Placement.java), down to the last bit, and docs/protocol/samples/grid.json is tested
// against both.

export const GRID = { cols: 80, rows: 32, cellCols: 5, cellRows: 4 } as const;

/** A grid point: the tile in the first corner of a card's cell. */
export interface Cell { i: number; j: number }

const LAST_I = GRID.cols - GRID.cellCols;
const LAST_J = GRID.rows - GRID.cellRows;
/** How many cells there are in a row, and how many rows. */
const ROW_CELLS = GRID.cols / GRID.cellCols;
const CELL_ROWS = GRID.rows / GRID.cellRows;
/** Of those rows, how many at the rail are for lands. The others are for the rest. */
const LAND_ROWS = 2;

/** The card's center when its cell starts at tile (i, j). */
export function spotOf(i: number, j: number): { u: number; v: number } {
  return { u: (2 * i + 5) / 160, v: (j + 2) / 32 };
}

/** The grid point nearest to a spot; halfway between two, the larger. */
export function cellOf(u: number, v: number): Cell {
  return {
    i: clamp(Math.floor(u * 80 - 2.5 + 0.5), LAST_I),
    j: clamp(Math.floor(v * 32 - 2 + 0.5), LAST_J),
  };
}

/** The spot on the grid nearest to (u, v). */
export function snap(u: number, v: number): { u: number; v: number } {
  const { i, j } = cellOf(u, v);
  return spotOf(i, j);
}

/** How many default cells there are for lands, or for everything else. */
export const defaultCells = (lands: boolean): number => ROW_CELLS * (lands ? LAND_ROWS : CELL_ROWS - LAND_ROWS);

/** Where the card at `index` of its rows goes: along each row, then on to the next, from the
 *  gap, and lands from the rail. Past the last cell it starts over, each round one tile
 *  further along both ways. */
export function defaultCell(index: number, lands: boolean): Cell {
  const round = Math.floor(index / defaultCells(lands));
  const cell = index % defaultCells(lands);
  const down = GRID.cellRows * Math.floor(cell / ROW_CELLS);
  return {
    i: Math.min(GRID.cellCols * (cell % ROW_CELLS) + round, LAST_I),
    j: Math.min((lands ? LAST_J - down : down) + round, LAST_J),
  };
}

function clamp(n: number, last: number): number {
  return Math.min(Math.max(n, 0), last);
}
