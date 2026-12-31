package night.bridge.game;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.stream.IntStream;

/**
 * The grid that spots lie on, and where a permanent goes on its seat's board when nobody has put
 * it anywhere: default spots and Tidy (protocol §10.2). A {@link Spot} is a card's center,
 * normalized over the board rectangle: {@code u} along the rows, {@code v} from the table's
 * center to the rail. The client has the same arithmetic (packages/core/src/state/grid.ts), and
 * docs/protocol/samples/grid.json is tested against both.
 */
final class Placement {

    /** The board and a card's cell on it, in tiles. */
    private static final int COLS = 80;
    private static final int ROWS = 32;
    private static final int CELL_COLS = 5;
    private static final int CELL_ROWS = 4;
    private static final int LAST_I = COLS - CELL_COLS;
    private static final int LAST_J = ROWS - CELL_ROWS;
    /** How many cells there are in a row. */
    private static final int ROW_CELLS = COLS / CELL_COLS;

    /** Which rows of cells a card goes to by default: the permanents' at the gap, or the lands' at the rail. */
    enum Row {
        SPELLS(6),
        LANDS(2);

        private final int rows;

        Row(int rows) {
            this.rows = rows;
        }

        private int capacity() {
            return rows * ROW_CELLS;
        }

        /** The {@code j} of the {@code n}th row: lands count from the rail, the others from the gap. */
        private int j(int n) {
            return fromFirst(CELL_ROWS * n);
        }

        /** Every {@code j} in these rows of cells: that of each row, then those a tile further on, and so on. */
        private int[] tileRows() {
            int span = CELL_ROWS * (rows - 1);   // from the first row to the last
            return IntStream.range(0, CELL_ROWS)
                    .flatMap(shift -> IntStream.iterate(shift, tiles -> tiles <= span, tiles -> tiles + CELL_ROWS))
                    .map(this::fromFirst).toArray();
        }

        /** The {@code j} that is {@code tiles} past the first row's, away from the edge the rows start at. */
        private int fromFirst(int tiles) {
            return this == LANDS ? LAST_J - tiles : tiles;
        }
    }

    record Spot(double u, double v) {}

    /** A grid point: the tile in the first corner of a card's cell. */
    record Cell(int i, int j) {}

    private Placement() {}

    /** The card's center when its cell starts at tile ({@code i}, {@code j}). */
    static Spot spotOf(int i, int j) {
        return new Spot((2 * i + 5) / 160.0, (j + 2) / 32.0);
    }

    static Spot spotOf(Cell cell) {
        return spotOf(cell.i(), cell.j());
    }

    /** The grid point nearest to a spot; halfway between two, the larger. */
    static Cell cellOf(Spot spot) {
        return new Cell(Math.clamp((int) Math.floor(spot.u() * 80 - 2.5 + 0.5), 0, LAST_I),
                Math.clamp((int) Math.floor(spot.v() * 32 - 2 + 0.5), 0, LAST_J));
    }

    /** The spot on the grid nearest to ({@code u}, {@code v}). */
    static Spot snap(double u, double v) {
        return spotOf(cellOf(new Spot(u, v)));
    }

    /**
     * Where the card at {@code index} of its rows goes: along each row, then on to the next. Past
     * the last cell it starts over, each round one tile further along both ways.
     */
    static Cell defaultCell(int index, Row row) {
        int round = index / row.capacity();
        int cell = index % row.capacity();
        return new Cell(Math.min(CELL_COLS * (cell % ROW_CELLS) + round, LAST_I),
                Math.min(row.j(cell / ROW_CELLS) + round, LAST_J));
    }

    /** Whether the cell of a card at {@code spot} shares a tile with that of one of {@code occupied}. */
    static boolean taken(Spot spot, Collection<Spot> occupied) {
        Cell cell = cellOf(spot);
        return occupied.stream().map(Placement::cellOf).anyMatch(other ->
                Math.abs(other.i() - cell.i()) < CELL_COLS && Math.abs(other.j() - cell.j()) < CELL_ROWS);
    }

    /**
     * The first free cell of {@code row}. When there is none, the card goes over the others, but not
     * exactly where one lies while a spot is left.
     *
     * @param down     how many cards of this kind lie on the board already
     * @param occupied the spots of all of the seat's cards
     */
    static Spot defaultSpot(Row row, int down, Collection<Spot> occupied) {
        int capacity = row.capacity();
        for (int n = 0; n < capacity; n++) {
            Spot spot = spotOf(defaultCell(n, row));
            if (!taken(spot, occupied)) {
                return spot;
            }
        }
        // cards that were moved can cover every cell before there is one for each
        int n = down < capacity ? down + capacity : down;
        int last = capacity * (LAST_I + 1) - 1;   // by this round every cell is in the last column
        while (n < last && occupied.contains(spotOf(defaultCell(n, row)))) {
            n++;
        }
        return spotOf(defaultCell(n, row));
    }

    /**
     * {@code count} spots along each row, then on to the next. When the rows are too short the
     * cards lie closer together, by whole tiles; past one tile apart, they start again one tile row
     * further in, until every grid point of the rows has a card.
     */
    static List<Spot> tidy(Row row, int count) {
        int step = CELL_COLS;
        while (step > 1 && count > row.rows * columns(step)) {
            step--;
        }
        int columns = columns(step);
        int[] tileRows = row.tileRows();
        List<Spot> spots = new ArrayList<>(count);
        for (int n = 0; n < count; n++) {
            spots.add(spotOf(n % columns * step, tileRows[n / columns % tileRows.length]));
        }
        return spots;
    }

    /** How many cards fit in a row, {@code step} tiles apart. */
    private static int columns(int step) {
        return LAST_I / step + 1;
    }

    /** @param types a permanent's card types as the wire names them, e.g. {@code LAND} */
    static Row rowOf(Collection<String> types) {
        return types.contains("LAND") && !types.contains("CREATURE") ? Row.LANDS : Row.SPELLS;
    }
}
