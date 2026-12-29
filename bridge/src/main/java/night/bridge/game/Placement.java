package night.bridge.game;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;

/**
 * Where a permanent goes on its seat's board when nobody has put it anywhere: default spots and
 * Tidy. A {@link Spot} is a card's center, normalized over the board rectangle: {@code u} along
 * the rows, {@code v} from the seam side (spell rows) to the rail side (land rows).
 */
final class Placement {

    enum Row {
        SPELLS(7, 3, 0.12, 0.24),
        LANDS(9, 2, 0.90, -0.19);

        private final int columns;
        private final int rows;
        private final double firstV;
        private final double stepV;

        Row(int columns, int rows, double firstV, double stepV) {
            this.columns = columns;
            this.rows = rows;
            this.firstV = firstV;
            this.stepV = stepV;
        }

        private int capacity() {
            return columns * rows;
        }

        private Spot spot(int index, int columnCount) {
            return new Spot((index % columnCount + 0.5) / columnCount,
                    firstV + stepV * (index / columnCount));
        }
    }

    record Spot(double u, double v) {}

    /** A slot is taken by a card closer than this in both directions. */
    private static final double TAKEN_U = 0.05;
    private static final double TAKEN_V = 0.08;
    /** How far each further pass over a full grid is shifted, in both directions. */
    private static final double CASCADE = 0.02;

    private Placement() {}

    /** The grid slot at {@code index}, below the row's capacity, counted along then across. */
    static Spot slot(Row row, int index) {
        return row.spot(index, row.columns);
    }

    /** Whether a card at {@code spot} would cover, or be covered by, one of {@code occupied}. */
    static boolean taken(Spot spot, Collection<Spot> occupied) {
        return occupied.stream().anyMatch(s -> Math.abs(s.u() - spot.u()) < TAKEN_U
                && Math.abs(s.v() - spot.v()) < TAKEN_V);
    }

    /** The first free slot; on a full grid, a cascade over it. */
    static Spot defaultSpot(Row row, Collection<Spot> occupied) {
        int capacity = row.capacity();
        for (int i = 0; i < capacity; i++) {
            Spot slot = slot(row, i);
            if (!taken(slot, occupied)) {
                return slot;
            }
        }
        int n = occupied.size();
        Spot under = slot(row, n % capacity);
        double shift = CASCADE * (1 + n / capacity);
        return new Spot(Math.clamp(under.u() + shift, 0, 1), Math.clamp(under.v() + shift, 0, 1));
    }

    /** {@code count} spots in slot order, with narrower columns when the grid is too small. */
    static List<Spot> tidy(Row row, int count) {
        int columns = Math.max(row.columns, Math.ceilDiv(count, row.rows));
        List<Spot> spots = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            spots.add(row.spot(i, columns));
        }
        return spots;
    }

    /** @param types a permanent's card types as the wire names them, e.g. {@code LAND} */
    static Row rowOf(Collection<String> types) {
        return types.contains("LAND") && !types.contains("CREATURE") ? Row.LANDS : Row.SPELLS;
    }
}
