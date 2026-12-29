package night.bridge.game;

import night.bridge.game.TableSpots.Perm;
import night.bridge.proto.CardSpot;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** The per-game position table (protocol §10.2). */
class TableSpotsTest {

    private final TableSpots table = new TableSpots();

    @Test
    void ensureFillsEachRowsSlotsInOrder() {
        assertEquals(List.of(
                        at("bear", "a", Placement.Row.SPELLS, 0),
                        at("plains", "a", Placement.Row.LANDS, 0),
                        at("elf", "a", Placement.Row.SPELLS, 1),
                        at("island", "a", Placement.Row.LANDS, 1)),
                table.ensure("a", List.of(creature("bear"), land("plains"), creature("elf"), land("island"))));
    }

    @Test
    void ensureAssignsOnlyWhatIsNew() {
        table.ensure("a", List.of(creature("bear")));
        assertEquals(List.of(), table.ensure("a", List.of(creature("bear"))));
        assertEquals(List.of(at("elf", "a", Placement.Row.SPELLS, 1)),
                table.ensure("a", List.of(creature("bear"), creature("elf"))));
    }

    @Test
    void theSlotOfACardThatLeftIsFree() {
        table.ensure("a", List.of(creature("bear"), creature("elf")));
        assertEquals(List.of(at("wolf", "a", Placement.Row.SPELLS, 0)),
                table.ensure("a", List.of(creature("elf"), creature("wolf"))));
    }

    @Test
    void aCardUnderAnotherSeatIsReassignedThere() {
        table.ensure("a", List.of(creature("bear"), creature("elf")));
        table.ensure("b", List.of(creature("wolf")));
        CardSpot stolen = at("elf", "b", Placement.Row.SPELLS, 1);
        assertEquals(List.of(stolen), table.ensure("b", List.of(creature("wolf"), creature("elf"))));
        assertEquals(Optional.of(stolen), table.spot("elf"));
        assertEquals(3, table.snapshot().size(), "one spot per card");
    }

    @Test
    void anAttachedPermanentGetsNoSpot() {
        Perm aura = new Perm("aura", List.of("ENCHANTMENT"), true);
        assertEquals(List.of(at("bear", "a", Placement.Row.SPELLS, 0)),
                table.ensure("a", List.of(aura, creature("bear"))));
        assertEquals(List.of(at("bear", "a", Placement.Row.SPELLS, 0)),
                table.tidy("a", List.of(aura, creature("bear"))));
        assertEquals(1, table.snapshot().size());
    }

    @Test
    void moveChangesTheSnapshot() {
        table.ensure("a", List.of(creature("bear")));
        CardSpot moved = new CardSpot("bear", "a", 0.3, 0.7);
        assertEquals(Optional.of(moved), table.move("a", "bear", 0.3, 0.7));
        assertEquals(List.of(moved), table.snapshot());
        assertEquals(List.of(), table.ensure("a", List.of(creature("bear"))), "a moved card stays put");
    }

    @Test
    void onlyTheHoldingSeatMovesACard() {
        table.ensure("a", List.of(creature("bear")));
        List<CardSpot> before = table.snapshot();
        assertEquals(Optional.empty(), table.move("b", "bear", 0.3, 0.7));
        assertEquals(Optional.empty(), table.move("a", "unknown", 0.3, 0.7));
        assertEquals(before, table.snapshot());
    }

    @Test
    void tidyReturnsScatteredCardsToTheGridInBattlefieldOrder() {
        List<Perm> board = List.of(land("plains"), creature("bear"), creature("elf"));
        table.ensure("a", board);
        table.ensure("b", List.of(creature("wolf")));
        table.move("a", "bear", 0.9, 0.9);
        table.move("a", "plains", 0.1, 0.1);
        table.move("b", "wolf", 0.4, 0.4);
        List<CardSpot> grid = List.of(
                at("bear", "a", Placement.Row.SPELLS, 0),
                at("elf", "a", Placement.Row.SPELLS, 1),
                at("plains", "a", Placement.Row.LANDS, 0));
        assertEquals(grid, table.tidy("a", board));
        assertEquals(Stream.concat(grid.stream(), Stream.of(new CardSpot("wolf", "b", 0.4, 0.4)))
                .collect(Collectors.toSet()), Set.copyOf(table.snapshot()));
    }

    @Test
    void aCardThatComesBackKeepsItsSpotIfItIsStillFree() {
        table.ensure("a", List.of(creature("bear"), creature("elf")));
        table.move("a", "bear", 0.3, 0.7);
        table.ensure("a", List.of(creature("elf")));
        assertEquals(List.of(), table.ensure("a", List.of(creature("elf"), creature("bear"))));
        assertEquals(Optional.of(new CardSpot("bear", "a", 0.3, 0.7)), table.spot("bear"));
    }

    /** The commander dies, another creature takes its slot, and the commander is cast again. */
    @Test
    void aCardThatComesBackToATakenSpotGetsAFreshOne() {
        table.ensure("a", List.of(creature("bear"), creature("elf")));
        table.ensure("a", List.of(creature("elf"), creature("wolf")));
        List<Perm> back = List.of(creature("elf"), creature("wolf"), creature("bear"));
        assertEquals(List.of(at("bear", "a", Placement.Row.SPELLS, 2)), table.ensure("a", back));
        assertEquals(Optional.of(at("wolf", "a", Placement.Row.SPELLS, 0)), table.spot("wolf"));
        List<CardSpot> settled = table.snapshot();
        assertEquals(List.of(), table.ensure("a", back), "the next seat to see it changes nothing");
        assertEquals(settled, table.snapshot());
    }

    @Test
    void aSeatThatSeesTheReturnLateChangesNothing() {
        List<List<Perm>> views = List.of(
                List.of(creature("bear"), creature("elf")),
                List.of(creature("elf"), creature("wolf")),
                List.of(creature("elf"), creature("wolf"), creature("bear")));
        views.forEach(view -> table.ensure("a", view));
        List<CardSpot> settled = table.snapshot();
        for (List<Perm> view : views) {
            assertEquals(List.of(), table.ensure("a", view));
        }
        assertEquals(settled, table.snapshot());
    }

    @Test
    void aReturningCardYieldsToOneMovedNearItsSpotButNotToOneInTheOtherRow() {
        table.ensure("a", List.of(creature("bear"), creature("elf"), land("plains")));
        List<Perm> rest = List.of(creature("elf"), land("plains"));
        List<Perm> back = List.of(creature("elf"), land("plains"), creature("bear"));
        CardSpot bear = at("bear", "a", Placement.Row.SPELLS, 0);

        table.ensure("a", rest);
        table.move("a", "plains", bear.u(), bear.v());
        assertEquals(List.of(), table.ensure("a", back));

        table.ensure("a", rest);
        table.move("a", "elf", bear.u() + 0.04, bear.v() + 0.07);
        assertEquals(List.of(at("bear", "a", Placement.Row.SPELLS, 1)), table.ensure("a", back));
    }

    @Test
    void twoCardsThatComeBackToOneSpotAreParted() {
        table.ensure("a", List.of(creature("bear")));
        table.ensure("a", List.of(creature("wolf")));
        table.ensure("a", List.of());
        assertEquals(List.of(at("wolf", "a", Placement.Row.SPELLS, 1)),
                table.ensure("a", List.of(creature("bear"), creature("wolf"))));
    }

    @Test
    void anOverlapAPlayerMadeIsLeftAlone() {
        List<Perm> board = List.of(creature("bear"), creature("elf"));
        table.ensure("a", board);
        CardSpot bear = at("bear", "a", Placement.Row.SPELLS, 0);
        table.move("a", "elf", bear.u(), bear.v());
        List<CardSpot> before = table.snapshot();
        assertEquals(List.of(), table.ensure("a", board));
        assertEquals(before, table.snapshot());
    }

    @Test
    void racingSeatsAssignANewCardOnce() throws Exception {
        try (ExecutorService pumps = Executors.newFixedThreadPool(2)) {
            for (int round = 0; round < 200; round++) {
                TableSpots raced = new TableSpots();
                CountDownLatch ready = new CountDownLatch(2);
                Callable<List<CardSpot>> ensure = () -> {
                    ready.countDown();
                    ready.await();
                    return raced.ensure("a", List.of(creature("bear")));
                };
                List<Future<List<CardSpot>>> results = List.of(pumps.submit(ensure), pumps.submit(ensure));
                int assigned = 0;
                for (Future<List<CardSpot>> result : results) {
                    assigned += result.get(5, TimeUnit.SECONDS).size();
                }
                assertEquals(1, assigned);
                assertEquals(1, raced.snapshot().size());
            }
        }
    }

    private static Perm creature(String id) {
        return new Perm(id, List.of("CREATURE"), false);
    }

    private static Perm land(String id) {
        return new Perm(id, List.of("LAND"), false);
    }

    private static CardSpot at(String card, String seat, Placement.Row row, int slot) {
        Placement.Spot spot = Placement.slot(row, slot);
        return new CardSpot(card, seat, spot.u(), spot.v());
    }
}
