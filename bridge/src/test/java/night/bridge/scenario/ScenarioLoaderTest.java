package night.bridge.scenario;

import night.bridge.scenario.ScenarioLoader.ScenarioException;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ScenarioLoaderTest {

    private static final Predicate<String> CARDS =
            Set.of("Forest", "Patchwork Banner", "Grizzly Bears", "Llanowar Elves")::contains;

    private static Scenario parse(String yaml) {
        return ScenarioLoader.parse("demo", yaml, CARDS);
    }

    private static String problems(String yaml) {
        return assertThrows(ScenarioException.class, () -> parse(yaml)).getMessage();
    }

    @Test
    void parsesSeatsZonesAndCounts() {
        Scenario s = parse("""
                name: demo
                description: a board
                seats:
                  hero:
                    battlefield: [Forest x3, Llanowar Elves]
                    hand: [Patchwork Banner]
                    tokens: [TreasureToken x2]
                  ai1:
                    battlefield: [Grizzly Bears x2]
                  ai2: {}
                """);
        assertEquals("demo", s.name());
        assertEquals(1, s.startTurn());
        assertFalse(s.heuristicOpponents());
        assertEquals(List.of("hero", "ai1", "ai2"), List.copyOf(s.seats().keySet()));
        assertEquals(List.of("ai1", "ai2"), s.aiSeats());
        Scenario.Seat hero = s.seats().get("hero");
        assertEquals(List.of(new Scenario.Entry("Forest", 3), new Scenario.Entry("Llanowar Elves", 1)),
                hero.zone(Scenario.Zone.BATTLEFIELD));
        assertEquals(List.of(new Scenario.Entry("TreasureToken", 2)), hero.zone(Scenario.Zone.TOKENS));
        assertEquals(List.of(), hero.zone(Scenario.Zone.GRAVEYARD));
        assertNull(hero.deck());
        assertEquals(Map.of(), s.seats().get("ai2").zones());
    }

    @Test
    void readsStartTurnOpponentsAndDeck() {
        Scenario s = parse("""
                startAt: { turn: 2, step: main1 }
                opponents: heuristic
                seats:
                  hero: { deck: decks/real.dck }
                  ai1: {}
                """);
        assertEquals(2, s.startTurn());
        assertTrue(s.heuristicOpponents());
        assertEquals("decks/real.dck", s.seats().get("hero").deck());
    }

    @Test
    void acceptsASetPinnedCard() {
        Scenario s = parse("""
                seats:
                  hero: { battlefield: [XLN-Forest x2] }
                  ai1: {}
                """);
        assertEquals(List.of(new Scenario.Entry("XLN-Forest", 2)),
                s.seats().get("hero").zone(Scenario.Zone.BATTLEFIELD));
        assertEquals("Forest", ScenarioLoader.bareName("XLN-Forest", CARDS));
        assertEquals("Forest", ScenarioLoader.bareName("Forest", CARDS));
    }

    @Test
    void reportsEveryProblemAtOnce() {
        String message = problems("""
                name: other
                colour: blue
                startAt: { turn: 9, step: combat }
                opponents: aggressive
                seats:
                  hero:
                    battlefield: [Forrest, Forest x0]
                    sideboard: [Forest]
                  bob: {}
                """);
        for (String expected : List.of(
                "name 'other' does not match the file name 'demo'",
                "unknown key 'colour'",
                "startAt.turn must be 1..5, got 9",
                "startAt.step 'combat' is not supported",
                "opponents must be 'passive' or 'heuristic'",
                "hero.battlefield: unknown card 'Forrest'",
                "hero.battlefield: count of 'Forest' must be 1..99",
                "hero: unknown zone 'sideboard'",
                "seat 'bob': AI seats are named ai1..ai3 in order")) {
            assertTrue(message.contains(expected), "missing \"" + expected + "\" in: " + message);
        }
    }

    @Test
    void needsAnAiSeat() {
        assertTrue(problems("seats: { hero: {} }").contains("at least one AI seat"));
    }

    @Test
    void rejectsNamesThatAreNotPlainFileNames() {
        assertThrows(ScenarioException.class,
                () -> ScenarioLoader.load(java.nio.file.Path.of("."), "../etc/passwd", CARDS));
    }
}
