package night.bridge.game;

import night.bridge.game.Placement.Row;
import night.bridge.game.Placement.Spot;
import night.bridge.proto.CardSpot;

import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Where every battlefield card of one game lies (protocol §10.2). Every seat's pump reads and
 * writes this table, so it is guarded by its own lock, and nothing here calls out while holding
 * it. A card keeps its entry for the whole game, so one that leaves and comes back under the
 * same seat finds its old spot, unless another card has taken it meanwhile.
 */
final class TableSpots {

    /** One battlefield permanent as placement sees it; an attached one follows its host and has no spot. */
    record Perm(String id, Collection<String> types, boolean attached) {
    }

    private final Object lock = new Object();
    private final Map<String, CardSpot> spots = new LinkedHashMap<>();
    /** By seat, the unattached permanents of its battlefield as {@link #ensure} last saw it. */
    private final Map<String, Set<String>> lastSeen = new HashMap<>();

    /**
     * Gives a default spot to each of {@code seat}'s unattached permanents that has none, whose
     * spot is on another seat, or that is back on the battlefield to find its spot taken. A card
     * that never left stays where it is: players may overlap cards on purpose. {@code battlefield}
     * is all of that seat's permanents.
     *
     * @return the newly assigned spots
     */
    List<CardSpot> ensure(String seat, List<Perm> battlefield) {
        synchronized (lock) {
            List<Perm> cards = battlefield.stream().filter(p -> !p.attached()).toList();
            Set<String> before = lastSeen.getOrDefault(seat, Set.of());
            lastSeen.put(seat, cards.stream().map(Perm::id).collect(Collectors.toSet()));

            Map<Row, List<Spot>> occupied = new EnumMap<>(Row.class);
            for (Row row : Row.values()) {
                occupied.put(row, new ArrayList<>());
            }
            List<Perm> arrived = new ArrayList<>();
            for (Perm perm : cards) {
                Optional<Spot> kept = keptSpot(seat, perm);
                if (kept.isPresent() && before.contains(perm.id())) {
                    occupied.get(Placement.rowOf(perm.types())).add(kept.get());
                } else {
                    arrived.add(perm);
                }
            }
            List<Perm> homeless = new ArrayList<>();
            for (Perm perm : arrived) {
                List<Spot> row = occupied.get(Placement.rowOf(perm.types()));
                Optional<Spot> kept = keptSpot(seat, perm).filter(spot -> !Placement.taken(spot, row));
                if (kept.isPresent()) {
                    row.add(kept.get());
                } else {
                    homeless.add(perm);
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

    /** The spot {@code perm} already has on {@code seat}. Callers hold the lock. */
    private Optional<Spot> keptSpot(String seat, Perm perm) {
        return Optional.ofNullable(spots.get(perm.id())).filter(spot -> spot.seat().equals(seat))
                .map(spot -> new Spot(spot.u(), spot.v()));
    }

    /** Callers hold the lock. */
    private CardSpot put(String card, String seat, double u, double v) {
        CardSpot spot = new CardSpot(card, seat, u, v);
        spots.put(card, spot);
        return spot;
    }
}
