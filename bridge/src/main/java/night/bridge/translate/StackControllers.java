package night.bridge.translate;

import night.bridge.proto.LogEntry;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Player;
import night.bridge.proto.state.StackItem;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/**
 * Names the controller of each stack item (protocol §6). XMage's stack views carry
 * none: a spell arrives as a plain card, and {@link ViewTranslator} can place an
 * ability only while its source is on a battlefield. So the answer is worked out
 * once, when an item first shows, and copied from state to state after that:
 * priority moves on and sources die while the item waits. Only a cast line that comes
 * later changes it.
 *
 * <p>For a new spell, XMage's priority holder is the caster. The cast line can't do
 * that job alone, because XMage logs it when the costs are paid, after the spell has
 * been on the stack for a few states. The one time the holder is someone else is
 * while an item resolves (a copy, cascade), when it is just the last player to pass:
 * then the spell goes to the controller of the item that was on top.
 *
 * <p>A pure function of the two states and the log between them: the memory is
 * {@code prev} itself, which the seat's pump already owns.
 */
public final class StackControllers {

    private static final String CASTS = " casts ";
    private static final String TRIGGERS = " - Ability triggers:";

    /** {@code next} with its stack's controllers filled in. {@code prev} (null for a
     *  seat's first state) is the state this returned last; {@code logs} the lines since. */
    public static GameState fill(GameState prev, GameState next, List<LogEntry> logs) {
        if (next.stack().isEmpty()) {
            return next;
        }
        List<StackItem> stack = new ArrayList<>();   // bottom → top, so an item sees those under it
        for (StackItem item : next.stack()) {
            StackItem before = prev == null ? null : onStack(prev, item.id());
            String known = before == null ? null : before.controllerId();
            String controller = item.kind() == StackItem.Kind.SPELL ? ofSpell(prev, next, item, before == null, known, logs)
                    : known != null ? known
                    : item.controllerId() != null ? item.controllerId()
                    : ofAbility(prev, next, stack, item, logs);
            stack.add(new StackItem(item.id(), controller, item.kind(), item.card(), item.text(), item.targets()));
        }
        return new GameState(next.gameId(), next.status(), next.rollbackTurnsAllowed(), next.turn(),
                next.players(), stack, next.combat(), next.revealed(), next.lookedAt(), next.me());
    }

    /** The cast line outranks what is known: it corrects a spell that was first taken for another player's. */
    private static String ofSpell(GameState prev, GameState next, StackItem item, boolean isNew, String known,
                                  List<LogEntry> logs) {
        // With another spell of the same name there, now or before, a line may be about that one.
        boolean unique = !hasTwin(next, item) && (prev == null || !hasTwin(prev, item));
        String caster = unique ? speaker(next, item, CASTS, logs) : null;
        if (caster != null) {
            return caster;
        }
        if (known != null || prev == null || !isNew) {
            return known;
        }
        String holder = next.turn().priorityPlayerId();
        return prev.stack().isEmpty() || gaveUpACard(prev, next, holder)
                ? holder : prev.stack().getLast().controllerId();
    }

    private static String ofAbility(GameState prev, GameState next, List<StackItem> under, StackItem item,
                                    List<LogEntry> logs) {
        if (item.card() == null) {
            return null;
        }
        String source = item.card().id();
        if (prev != null) {
            for (Player p : prev.players()) {        // sacrificed as a cost, or it died on the way
                if (p.battlefield().stream().anyMatch(perm -> source.equals(perm.id()))) {
                    return p.id();
                }
            }
        }
        String controller = speaker(next, item, TRIGGERS, logs);
        if (controller != null) {
            return controller;
        }
        for (StackItem spell : under) {              // a storm or cascade trigger: its source is the spell,
            if (spell.kind() == StackItem.Kind.SPELL && sameName(spell, item)) {      // which has another id here
                return spell.controllerId();
            }
        }
        for (Player p : next.players()) {
            if (openCards(p).contains(source)) {
                return p.id();
            }
        }
        return next.me() != null && next.me().hand().stream().anyMatch(c -> source.equals(c.id()))
                ? next.me().playerId() : null;
    }

    private static boolean hasTwin(GameState state, StackItem item) {
        return state.stack().stream().anyMatch(i ->
                i.kind() == StackItem.Kind.SPELL && !i.id().equals(item.id()) && sameName(i, item));
    }

    private static boolean sameName(StackItem a, StackItem b) {
        return a.card() != null && b.card() != null && Objects.equals(a.card().name(), b.card().name());
    }

    /** The player whose log line, "{@code <name><verb> … <the item's card> …}", is the newest. */
    private static String speaker(GameState state, StackItem item, String verb, List<LogEntry> logs) {
        if (item.card() == null) {
            return null;
        }
        for (LogEntry line : logs.reversed()) {
            if (line.kind() != LogEntry.Kind.GAME || line.refs() == null || line.refs().isEmpty()) {
                continue;
            }
            LogEntry.Ref subject = line.refs().getFirst();
            if (!subject.objectId().equals(item.card().id()) && !Objects.equals(subject.name(), item.card().name())) {
                continue;
            }
            for (Player p : state.players()) {
                if (line.text().startsWith(p.name() + verb)) {
                    return p.id();
                }
            }
        }
        return null;
    }

    /** Whether a card left the player's hand, graveyard, exile or command zone, as casting it makes it do. */
    private static boolean gaveUpACard(GameState prev, GameState next, String playerId) {
        Player before = player(prev, playerId);
        Player after = player(next, playerId);
        if (before == null || after == null) {
            return false;
        }
        return after.handSize() < before.handSize() || !openCards(after).containsAll(openCards(before));
    }

    /** The ids in a player's graveyard, exile and command zone. */
    private static Set<String> openCards(Player p) {
        Set<String> ids = new HashSet<>();
        p.graveyard().forEach(c -> ids.add(c.id()));
        p.exile().forEach(c -> ids.add(c.id()));
        p.commandZone().forEach(c -> ids.add(c.id()));
        return ids;
    }

    private static Player player(GameState state, String id) {
        for (Player p : state.players()) {
            if (p.id().equals(id)) {
                return p;
            }
        }
        return null;
    }

    private static StackItem onStack(GameState state, String id) {
        for (StackItem item : state.stack()) {
            if (item.id().equals(id)) {
                return item;
            }
        }
        return null;
    }
}
