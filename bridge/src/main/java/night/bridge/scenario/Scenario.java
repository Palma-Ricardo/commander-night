package night.bridge.scenario;

import java.util.List;
import java.util.Map;

/**
 * One deterministic board state (docs/plans/2026-12-12-scenario-harness.md §4):
 * which cards sit in which zone for the hero seat and each AI seat, and the
 * turn the hero's first real prompt lands on. Built by {@link ScenarioLoader}.
 *
 * @param seats       keyed by seat name, {@link #HERO} first, then {@code ai1..ai3} in order
 * @param startTurn   the hero's turn (1 = their first) whose precombat main is handed over
 * @param heuristicOpponents AI seats play the normal brain once the scenario is ready
 *                    (they are always passive while it is being set up)
 */
public record Scenario(
        String name,
        String description,
        int startTurn,
        boolean heuristicOpponents,
        Map<String, Seat> seats) {

    public static final String HERO = "hero";

    /** The zones XMage's cheat commands can fill (design §3). */
    public enum Zone {
        BATTLEFIELD("battlefield"),
        HAND("hand"),
        GRAVEYARD("graveyard"),
        EXILE("exiled"),
        LIBRARY("library"),
        COMMANDER("commander"),
        TOKENS("token");

        private final String command;

        Zone(String command) {
            this.command = command;
        }

        /** The zone word in an {@code init.txt} command line. */
        public String command() {
            return command;
        }
    }

    /**
     * @param name a card name, optionally {@code SET-Name} to pin a printing; for
     *             {@link Zone#TOKENS} an XMage token class name (e.g. {@code TreasureToken})
     */
    public record Entry(String name, int count) {
    }

    /** @param deck a deck file overriding the stub deck, or null */
    public record Seat(String deck, Map<Zone, List<Entry>> zones) {

        public List<Entry> zone(Zone zone) {
            return zones.getOrDefault(zone, List.of());
        }
    }

    /** AI seat names in seating order ({@code ai1}, {@code ai2}, …). */
    public List<String> aiSeats() {
        return seats.keySet().stream().filter(s -> !HERO.equals(s)).toList();
    }
}
