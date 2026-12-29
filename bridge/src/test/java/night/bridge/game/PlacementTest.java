package night.bridge.game;

import night.bridge.game.Placement.Row;
import night.bridge.game.Placement.Spot;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PlacementTest {

    private static final double EPS = 1e-9;

    private static void assertSpot(double u, double v, Spot actual) {
        assertEquals(u, actual.u(), EPS, "u of " + actual);
        assertEquals(v, actual.v(), EPS, "v of " + actual);
    }

    private static void assertOnMat(Spot s) {
        assertTrue(s.u() >= 0 && s.u() <= 1 && s.v() >= 0 && s.v() <= 1, "off the mat: " + s);
    }

    /** Places {@code count} cards one after another, as a seat's permanents arrive. */
    private static List<Spot> place(Row row, int count) {
        List<Spot> spots = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            spots.add(Placement.defaultSpot(row, spots));
        }
        return spots;
    }

    @Test
    void spellSlotsAreSevenColumnsFromTheSeamSide() {
        assertSpot(0.5 / 7, 0.12, Placement.slot(Row.SPELLS, 0));
        assertSpot(6.5 / 7, 0.12, Placement.slot(Row.SPELLS, 6));
        assertSpot(0.5 / 7, 0.36, Placement.slot(Row.SPELLS, 7));
    }

    @Test
    void landSlotsAreNineColumnsFromTheRailSide() {
        assertSpot(0.5 / 9, 0.90, Placement.slot(Row.LANDS, 0));
        assertSpot(0.5 / 9, 0.71, Placement.slot(Row.LANDS, 9));
    }

    @Test
    void anEmptyMatGivesTheFirstSlot() {
        assertEquals(Placement.slot(Row.SPELLS, 0), Placement.defaultSpot(Row.SPELLS, List.of()));
        assertEquals(Placement.slot(Row.LANDS, 0), Placement.defaultSpot(Row.LANDS, List.of()));
    }

    @Test
    void anOccupiedSlotIsSkipped() {
        List<Spot> occupied = List.of(Placement.slot(Row.SPELLS, 0), Placement.slot(Row.SPELLS, 2));
        assertEquals(Placement.slot(Row.SPELLS, 1), Placement.defaultSpot(Row.SPELLS, occupied));
    }

    @Test
    void aCardTakesASlotOnlyWhenCloseInBothDirections() {
        Spot first = Placement.slot(Row.SPELLS, 0);
        Spot second = Placement.slot(Row.SPELLS, 1);
        Spot near = new Spot(first.u() + 0.04, first.v() + 0.07);
        Spot farInU = new Spot(first.u() + 0.06, first.v());
        Spot farInV = new Spot(first.u(), first.v() + 0.09);

        assertEquals(second, Placement.defaultSpot(Row.SPELLS, List.of(near)));
        assertEquals(first, Placement.defaultSpot(Row.SPELLS, List.of(farInU)));
        assertEquals(first, Placement.defaultSpot(Row.SPELLS, List.of(farInV)));
    }

    @Test
    void aLandDoesNotBlockTheFirstSpellSlot() {
        List<Spot> occupied = List.of(Placement.slot(Row.LANDS, 0));
        assertEquals(Placement.slot(Row.SPELLS, 0), Placement.defaultSpot(Row.SPELLS, occupied));
    }

    @Test
    void aFullGridCascadesOverItself() {
        List<Spot> spots = place(Row.SPELLS, 23);
        // 21 cards down: n / capacity is 1, so two steps of 0.02.
        assertSpot(0.5 / 7 + 0.04, 0.16, spots.get(21));
        assertSpot(1.5 / 7 + 0.04, 0.16, spots.get(22));
    }

    @Test
    void manyCardsStayOnTheMat() {
        for (Row row : Row.values()) {
            place(row, 200).forEach(PlacementTest::assertOnMat);
        }
        // The last land of 200 is shifted past the rail edge and clamped to it.
        assertEquals(1.0, place(Row.LANDS, 200).get(199).v(), EPS);
    }

    @Test
    void tidyWithinTheGridUsesTheFirstSlots() {
        List<Spot> expected = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            expected.add(Placement.slot(Row.LANDS, i));
        }
        assertEquals(expected, Placement.tidy(Row.LANDS, 5));
        assertEquals(List.of(), Placement.tidy(Row.LANDS, 0));
    }

    @Test
    void tidyPastTheGridSqueezesTheColumns() {
        List<Spot> spots = Placement.tidy(Row.SPELLS, 30);
        assertEquals(30, spots.size());
        assertEquals(30, new HashSet<>(spots).size());
        spots.forEach(PlacementTest::assertOnMat);
        for (int r = 0; r < 3; r++) {
            double v = Placement.slot(Row.SPELLS, r * 7).v();
            assertEquals(10, spots.stream().filter(s -> s.v() == v).count(), "row " + r);
        }
        assertSpot(0.05, 0.12, spots.get(0));
        assertSpot(0.05, 0.36, spots.get(10));
        assertSpot(0.95, 0.60, spots.get(29));
    }

    @Test
    void onlyNonCreatureLandsGoInTheLandRows() {
        assertEquals(Row.LANDS, Placement.rowOf(List.of("LAND")));
        assertEquals(Row.LANDS, Placement.rowOf(List.of("ARTIFACT", "LAND")));
        assertEquals(Row.SPELLS, Placement.rowOf(List.of("LAND", "CREATURE")));
        assertEquals(Row.SPELLS, Placement.rowOf(List.of("ARTIFACT")));
    }
}
