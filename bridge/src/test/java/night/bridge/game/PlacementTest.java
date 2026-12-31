package night.bridge.game;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import night.bridge.game.Placement.Cell;
import night.bridge.game.Placement.Row;
import night.bridge.game.Placement.Spot;
import org.junit.jupiter.api.Test;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** The grid of protocol §10.2. Spots are compared exactly: the client computes the same doubles. */
class PlacementTest {

    /** A spot on the grid, and its cell inside the rows {@code firstJ} to {@code lastJ}. */
    private static void assertOnGrid(Spot spot, int firstJ, int lastJ) {
        assertEquals(spot, Placement.snap(spot.u(), spot.v()), "off the grid");
        Cell cell = Placement.cellOf(spot);
        assertTrue(cell.i() >= 0 && cell.i() <= 75, "off the board: " + cell);
        assertTrue(cell.j() >= firstJ && cell.j() <= lastJ, "off its rows: " + cell);
    }

    /** Places {@code count} cards of one kind one after another, as a seat's permanents arrive. */
    private static List<Spot> place(Row row, int count) {
        List<Spot> spots = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            spots.add(Placement.defaultSpot(row, i, spots));
        }
        return spots;
    }

    private static Spot cell(int index, Row row) {
        return Placement.spotOf(Placement.defaultCell(index, row));
    }

    /** The client asserts the same file, in packages/core/test/grid.test.ts. */
    @Test
    void theGridIsTheOneTheClientHas() throws Exception {
        JsonNode grid = new ObjectMapper()
                .readTree(Path.of("..", "docs", "protocol", "samples", "grid.json").toFile());
        for (JsonNode n : grid.get("spots")) {
            assertEquals(new Spot(n.get("u").asDouble(), n.get("v").asDouble()),
                    Placement.spotOf(n.get("i").asInt(), n.get("j").asInt()), n.toString());
        }
        for (JsonNode n : grid.get("snap")) {
            assertEquals(Placement.spotOf(n.get("i").asInt(), n.get("j").asInt()),
                    Placement.snap(n.get("u").asDouble(), n.get("v").asDouble()), n.toString());
        }
        for (JsonNode n : grid.get("defaultCells")) {
            assertEquals(new Cell(n.get("i").asInt(), n.get("j").asInt()), Placement.defaultCell(
                    n.get("index").asInt(), n.get("lands").asBoolean() ? Row.LANDS : Row.SPELLS), n.toString());
        }
        assertEquals(List.of(10, 15, 18), List.of(
                grid.get("spots").size(), grid.get("snap").size(), grid.get("defaultCells").size()));
    }

    @Test
    void everyGridPointSnapsToItself() {
        for (int i = 0; i <= 75; i++) {
            for (int j = 0; j <= 28; j++) {
                Spot spot = Placement.spotOf(i, j);
                assertEquals(spot, Placement.snap(spot.u(), spot.v()));
            }
        }
    }

    @Test
    void permanentsFillSixRowsFromTheGap() {
        List<Spot> expected = new ArrayList<>();
        for (int n = 0; n < 96; n++) {
            expected.add(Placement.spotOf(5 * (n % 16), 4 * (n / 16)));
        }
        assertEquals(expected, place(Row.SPELLS, 96));
        assertEquals(96, new HashSet<>(expected).size());
    }

    @Test
    void landsFillTwoRowsFromTheRail() {
        List<Spot> expected = new ArrayList<>();
        for (int n = 0; n < 32; n++) {
            expected.add(Placement.spotOf(5 * (n % 16), n < 16 ? 28 : 24));
        }
        assertEquals(expected, place(Row.LANDS, 32));
    }

    @Test
    void aFullBoardIsLaidOverShiftedByATilePerRound() {
        List<Spot> spots = place(Row.SPELLS, 300);
        assertEquals(Placement.spotOf(1, 1), spots.get(96));
        assertEquals(Placement.spotOf(5 * (299 % 96 % 16) + 3, 4 * (299 % 96 / 16) + 3), spots.get(299));
        spots.forEach(s -> assertOnGrid(s, 0, 28));
        place(Row.LANDS, 300).forEach(s -> assertOnGrid(s, 24, 28));
    }

    /** Fewer cards than cells can still overlap every cell, when players have moved them. */
    @Test
    void aBoardFilledByFewerCardsIsLaidOverShiftedToo() {
        List<Spot> astride = new ArrayList<>();
        for (int i = 3; i <= 75; i += 8) {
            astride.add(Placement.spotOf(i, 26));
        }
        assertEquals(10, astride.size());
        assertEquals(Placement.spotOf(16, 28), Placement.defaultSpot(Row.LANDS, 3, astride));
    }

    /** A card leaves a full board and another arrives: the count is what it was before the last. */
    @Test
    void aCardOnAFullBoardNeverLiesExactlyOnAnother() {
        List<Spot> spells = place(Row.SPELLS, 97);
        assertEquals(Placement.spotOf(1, 1), spells.removeLast());
        spells.set(0, Placement.spotOf(1, 1));
        assertEquals(96, spells.size());
        assertEquals(Placement.spotOf(6, 1), Placement.defaultSpot(Row.SPELLS, 96, spells));

        // shifted, the 16th cell at the rail is clamped back to where it was
        List<Spot> lands = place(Row.LANDS, 47);
        assertEquals(cell(15, Row.LANDS), cell(47, Row.LANDS));
        assertEquals(Placement.spotOf(1, 25), Placement.defaultSpot(Row.LANDS, 47, lands));
        assertEquals(100, new HashSet<>(place(Row.LANDS, 100)).size());
    }

    @Test
    void aCardLiesOnAnotherWhenEverySpotOfItsRowsIsOccupied() {
        List<Spot> all = new ArrayList<>();
        for (int i = 0; i <= 75; i++) {
            for (int j = 0; j <= 28; j++) {
                all.add(Placement.spotOf(i, j));
            }
        }
        assertEquals(Placement.spotOf(75, 28), Placement.defaultSpot(Row.LANDS, 40, all));
        assertEquals(Placement.spotOf(75, 28), Placement.defaultSpot(Row.SPELLS, 100, all));
    }

    @Test
    void aCellIsTakenWhenAnotherOverlapsItsTiles() {
        assertEquals(cell(2, Row.SPELLS), Placement.defaultSpot(Row.SPELLS, 1, List.of(Placement.spotOf(4, 3))),
                "it lies over the first two");
        assertEquals(cell(0, Row.SPELLS), Placement.defaultSpot(Row.SPELLS, 1, List.of(Placement.spotOf(5, 3))));
        assertEquals(cell(0, Row.SPELLS), Placement.defaultSpot(Row.SPELLS, 1, List.of(Placement.spotOf(4, 4))));
        assertFalse(Placement.taken(Placement.spotOf(10, 10), List.of()));
    }

    @Test
    void tidyWithinTheRowsUsesTheFirstCells() {
        assertEquals(place(Row.LANDS, 32), Placement.tidy(Row.LANDS, 32));
        assertEquals(place(Row.SPELLS, 96), Placement.tidy(Row.SPELLS, 96));
        assertEquals(List.of(), Placement.tidy(Row.LANDS, 0));
    }

    @Test
    void tidyOfMoreCardsNarrowsTheColumnsByWholeTiles() {
        // 3 tiles apart is the widest step with 40 lands in 2 rows: 26 columns.
        List<Spot> lands = Placement.tidy(Row.LANDS, 40);
        assertEquals(40, new HashSet<>(lands).size());
        assertEquals(List.of(Placement.spotOf(0, 28), Placement.spotOf(3, 28), Placement.spotOf(75, 28),
                Placement.spotOf(0, 24)), List.of(lands.get(0), lands.get(1), lands.get(25), lands.get(26)));
        lands.forEach(s -> assertOnGrid(s, 24, 28));

        // 2 tiles apart for 200 permanents in 6 rows: 38 columns.
        List<Spot> spells = Placement.tidy(Row.SPELLS, 200);
        assertEquals(200, new HashSet<>(spells).size());
        assertEquals(List.of(Placement.spotOf(74, 0), Placement.spotOf(0, 4)),
                List.of(spells.get(37), spells.get(38)));
        spells.forEach(s -> assertOnGrid(s, 0, 20));
    }

    /** One tile apart is the closest they get in a row, so past that the tile rows between fill. */
    @Test
    void tidyOfMoreThanTheRowsHoldFillsTheTileRowsBetween() {
        List<Spot> lands = Placement.tidy(Row.LANDS, 200);
        assertEquals(List.of(Placement.spotOf(75, 24), Placement.spotOf(0, 27)), lands.subList(151, 153));
        lands.forEach(s -> assertOnGrid(s, 24, 28));
        assertEquals(200, new HashSet<>(lands).size());

        List<Spot> spells = Placement.tidy(Row.SPELLS, 500);
        assertEquals(List.of(Placement.spotOf(75, 20), Placement.spotOf(0, 1)), spells.subList(455, 457));
        spells.forEach(s -> assertOnGrid(s, 0, 20));
        assertEquals(500, new HashSet<>(spells).size());
    }

    /** As many as there are grid points in the rows; past that they repeat. */
    @Test
    void tidyKeepsCardsApartUntilTheGridPointsRunOut() {
        assertEquals(380, new HashSet<>(Placement.tidy(Row.LANDS, 380)).size());
        assertEquals(1596, new HashSet<>(Placement.tidy(Row.SPELLS, 1596)).size());
        List<Spot> over = Placement.tidy(Row.LANDS, 381);
        assertEquals(over.getFirst(), over.getLast());
        over.forEach(s -> assertOnGrid(s, 24, 28));
    }

    @Test
    void onlyNonCreatureLandsGoInTheLandRows() {
        assertEquals(Row.LANDS, Placement.rowOf(List.of("LAND")));
        assertEquals(Row.LANDS, Placement.rowOf(List.of("ARTIFACT", "LAND")));
        assertEquals(Row.SPELLS, Placement.rowOf(List.of("LAND", "CREATURE")));
        assertEquals(Row.SPELLS, Placement.rowOf(List.of("ARTIFACT")));
    }
}
