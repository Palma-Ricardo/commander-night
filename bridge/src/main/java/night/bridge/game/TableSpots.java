package night.bridge.game;

import night.bridge.game.Placement.Row;
import night.bridge.game.Placement.Spot;
import night.bridge.proto.CardSpot;

import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Where every battlefield card of one game lies (protocol §10.2). Every seat's pump reads and
 * writes this table, so it is guarded by its own lock, and nothing here calls out while holding
 * it. A card keeps its entry for the whole game, so one that leaves and comes back under the
 * same seat finds its old spot.
 */
final class TableSpots {

    /** One battlefield permanent as placement sees it; an attached one follows its host and has no spot. */
    record Perm(String id, Collection<String> types, boolean attached) {
    }

    private final Object lock = new Object();
    private final Map<String, CardSpot> spots = new LinkedHashMap<>();

    /**
     * Gives a default spot to each of {@code seat}'s unattached permanents that has none, or whose
     * spot is on another seat. {@code battlefield} is all of that seat's permanents.
     *
     * @return the newly assigned spots
     */
    List<CardSpot> ensure(String seat, List<Perm> battlefield) {
        synchronized (lock) {
            Map<Row, List<Spot>> occupied = new EnumMap<>(Row.class);
            for (Row row : Row.values()) {
                occupied.put(row, new ArrayList<>());
            }
            List<Perm> homeless = new ArrayList<>();
            for (Perm perm : battlefield) {
                if (perm.attached()) {
                    continue;
                }
                CardSpot spot = spots.get(perm.id());
                if (spot == null || !spot.seat().equals(seat)) {
                    homeless.add(perm);
                } else {
                    occupied.get(Placement.rowOf(perm.types())).add(new Spot(spot.u(), spot.v()));
                }
            }
            List<CardSpot> assigned = new ArrayList<>();
            for (Perm perm : homeless) {
                Row row = Placement.rowOf(perm.types());
                Spot spot = Placement.defaultSpot(row, occupied.get(row));
                occupied.get(row).add(spot);
                assigned.add(put(perm.id(), seat, spot.u(), spot.v()));
            }
            return assigned;
        }
    }

    /** Moves {@code card}; empty if it has no spot on {@code seat}. */
    Optional<CardSpot> move(String seat, String card, double u, double v) {
        synchronized (lock) {
            CardSpot held = spots.get(card);
            return held == null || !held.seat().equals(seat)
                    ? Optional.empty() : Optional.of(put(card, seat, u, v));
        }
    }

    /** Lays {@code seat}'s unattached permanents out on the grid, each row in battlefield order. */
    List<CardSpot> tidy(String seat, List<Perm> battlefield) {
        synchronized (lock) {
            List<CardSpot> tidied = new ArrayList<>();
            for (Row row : Row.values()) {
                List<Perm> cards = battlefield.stream()
                        .filter(p -> !p.attached() && Placement.rowOf(p.types()) == row).toList();
                List<Spot> grid = Placement.tidy(row, cards.size());
                for (int i = 0; i < cards.size(); i++) {
                    tidied.add(put(cards.get(i).id(), seat, grid.get(i).u(), grid.get(i).v()));
                }
            }
            return tidied;
        }
    }

    Optional<CardSpot> spot(String card) {
        synchronized (lock) {
            return Optional.ofNullable(spots.get(card));
        }
    }

    List<CardSpot> snapshot() {
        synchronized (lock) {
            return List.copyOf(spots.values());
        }
    }

    /** Callers hold the lock. */
    private CardSpot put(String card, String seat, double u, double v) {
        CardSpot spot = new CardSpot(card, seat, u, v);
        spots.put(card, spot);
        return spot;
    }
}
