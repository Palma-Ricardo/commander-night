package night.bridge.translate;

import night.bridge.proto.LogEntry;
import night.bridge.proto.state.Card;
import night.bridge.proto.state.CommandObject;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Phase;
import night.bridge.proto.state.Player;
import night.bridge.proto.state.StackItem;
import night.bridge.proto.state.Step;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

/**
 * Who controls each stack item (protocol §6). The states are in the shapes
 * {@link ViewTranslator} makes them: a spell never has a controller, an ability
 * has one only while its source is on a battlefield, and a spell's card carries
 * the spell's own id, not the id the card had in the zone it left.
 */
class StackControllersTest {

    private static final String ME = "p1";
    private static final String BOB = "p2";
    private static final String CAT = "p3";

    @Test
    void aSpellFromHandIsItsCasters() {
        GameState prev = state(BOB, List.of(), seat(ME).hand(7), seat(BOB).hand(5), seat(CAT));
        GameState next = state(BOB, List.of(spell("s1", "Bolt")), seat(ME).hand(7), seat(BOB).hand(4), seat(CAT));
        assertEquals(BOB, only(StackControllers.fill(prev, next, List.of())));
    }

    @Test
    void anAnswerToAnotherPlayersSpellIsItsOwnCasters() {
        StackItem bolt = controlled(spell("s1", "Bolt"), BOB);
        GameState prev = state(CAT, List.of(bolt), seat(ME), seat(BOB), seat(CAT).hand(3));
        GameState next = state(CAT, List.of(spell("s1", "Bolt"), spell("s2", "Counterspell")),
                seat(ME), seat(BOB), seat(CAT).hand(2));
        assertEquals(List.of(BOB, CAT), controllers(StackControllers.fill(prev, next, List.of())));
    }

    @Test
    void aSpellFromTheCommandZoneIsItsCasters() {
        GameState prev = state(CAT, List.of(controlled(spell("s0", "Bolt"), BOB)),
                seat(ME), seat(BOB), seat(CAT).command(commander("c1", "Atraxa")));
        GameState next = state(CAT, List.of(spell("s0", "Bolt"), spell("s1", "Atraxa")),
                seat(ME), seat(BOB), seat(CAT));
        assertEquals(List.of(BOB, CAT), controllers(StackControllers.fill(prev, next, List.of())));
    }

    @Test
    void aSpellFromAGraveyardIsItsCastersInAnswerAndOnAnEmptyStack() {
        StackItem bolt = controlled(spell("s0", "Bolt"), BOB);
        for (List<StackItem> under : List.of(List.<StackItem>of(), List.of(bolt))) {
            GameState prev = state(CAT, under, seat(ME), seat(BOB), seat(CAT).graveyard(card("g1", "Think Twice")));
            GameState next = state(CAT, plus(under, spell("s1", "Think Twice")), seat(ME), seat(BOB), seat(CAT));
            assertEquals(CAT, controllers(StackControllers.fill(prev, next, List.of())).getLast());
        }
        // from someone else's graveyard, on an empty stack: whoever may act casts it, not the card's owner
        GameState prev = state(CAT, List.of(), seat(ME), seat(BOB).graveyard(card("g1", "Think Twice")), seat(CAT));
        GameState next = state(CAT, List.of(spell("s1", "Think Twice")), seat(ME), seat(BOB), seat(CAT));
        assertEquals(CAT, only(StackControllers.fill(prev, next, List.of())));
    }

    /** While an item resolves, XMage's priority holder is only the last player who passed. */
    @Test
    void aCopyBelongsToWhoeverControlsTheItemThatMadeIt() {
        StackItem bolt = controlled(spell("s1", "Bolt"), CAT);
        StackItem storm = controlled(ability("a1", "gone", "Grapeshot"), BOB);
        GameState prev = state(ME, List.of(bolt, storm), seat(ME), seat(BOB), seat(CAT));
        // still resolving: the trigger is under its copy
        GameState during = state(ME, List.of(spell("s1", "Bolt"), ability("a1", "gone", "Grapeshot"),
                spell("s2", "Bolt")), seat(ME), seat(BOB), seat(CAT));
        assertEquals(List.of(CAT, BOB, BOB), controllers(StackControllers.fill(prev, during, List.of())));
        // resolved: the trigger has left, and both copies stay
        GameState after = state(ME, List.of(spell("s1", "Bolt"), spell("s2", "Bolt"), spell("s3", "Bolt")),
                seat(ME), seat(BOB), seat(CAT));
        assertEquals(List.of(CAT, BOB, BOB), controllers(StackControllers.fill(prev, after, List.of())));
    }

    @Test
    void aSpellCastWhileATriggerResolvesIsTheTriggersControllers() {
        // cascade: the card came off the library, so no zone of the last player to pass lost one
        GameState prev = state(ME, List.of(controlled(ability("a1", "x", "Bloodbraid Elf"), BOB)),
                seat(ME), seat(BOB), seat(CAT));
        GameState next = state(ME, List.of(ability("a1", "x", "Bloodbraid Elf"), spell("s1", "Bolt")),
                seat(ME), seat(BOB), seat(CAT));
        assertEquals(List.of(BOB, BOB), controllers(StackControllers.fill(prev, next, List.of())));
    }

    @Test
    void aCastLineThatIsAlreadyInNamesTheCaster() {
        GameState prev = state(ME, List.of(), seat(ME), seat(BOB), seat(CAT));
        GameState next = state(ME, List.of(spell("s1", "Bolt")), seat(ME), seat(BOB), seat(CAT));
        assertEquals(CAT, only(StackControllers.fill(prev, next, List.of(
                log("Bob casts Shock [abc] from hand", ref("h0", "Shock")),
                log("Cat casts Bolt [def] targeting Bob from hand", ref("h1", "Bolt"))))));
        assertEquals(CAT, only(StackControllers.fill(null, next, List.of(
                log("Cat casts Bolt [def] from hand", ref("h1", "Bolt"))))), "with no state before it");
    }

    @Test
    void theCastLineOfOneSpellIsNotTakenForAnAnswerOfTheSameName() {
        GameState prev = state(CAT, List.of(controlled(spell("s1", "Bolt"), BOB)),
                seat(ME), seat(BOB), seat(CAT).hand(3));
        GameState next = state(CAT, List.of(spell("s1", "Bolt"), spell("s2", "Bolt")),
                seat(ME), seat(BOB), seat(CAT).hand(2));
        assertEquals(List.of(BOB, CAT), controllers(StackControllers.fill(prev, next, List.of(
                log("Bob casts Bolt [abc] from hand", ref("h1", "Bolt"))))));
    }

    @Test
    void theCastLineCorrectsASpellFirstTakenForAnothers() {
        // Cat answers Bob's spell off the top of a library: no zone of Cat's lost a card
        GameState prev = state(CAT, List.of(controlled(spell("s1", "Shock"), BOB)), seat(ME), seat(BOB), seat(CAT));
        GameState next = state(CAT, List.of(spell("s1", "Shock"), spell("s2", "Bolt")), seat(ME), seat(BOB), seat(CAT));
        GameState first = StackControllers.fill(prev, next, List.of());
        assertEquals(List.of(BOB, BOB), controllers(first), "taken for the item under it");
        List<LogEntry> line = List.of(log("Cat casts Bolt [def] from library", ref("h1", "Bolt")));
        GameState corrected = StackControllers.fill(first, next, line);
        assertEquals(List.of(BOB, CAT), controllers(corrected));
        assertEquals(List.of(BOB, CAT), controllers(StackControllers.fill(corrected, next, List.of())), "and it stays");
    }

    @Test
    void aCastLineCorrectsNoneOfTwoSpellsOfTheSameName() {
        List<StackItem> bolts = List.of(controlled(spell("s1", "Bolt"), BOB), controlled(spell("s2", "Bolt"), BOB));
        GameState prev = state(CAT, bolts, seat(ME), seat(BOB), seat(CAT));
        GameState next = state(CAT, List.of(spell("s1", "Bolt"), spell("s2", "Bolt")), seat(ME), seat(BOB), seat(CAT));
        assertEquals(List.of(BOB, BOB), controllers(StackControllers.fill(prev, next, List.of(
                log("Cat casts Bolt [def] from library", ref("h1", "Bolt"))))));
    }

    @Test
    void anItemKeepsItsFirstController() {
        GameState first = state(BOB, List.of(controlled(spell("s1", "Bolt"), BOB),
                        controlled(ability("a1", "perm", "Seer"), CAT)),
                seat(ME), seat(BOB), seat(CAT).battlefield(perm("perm", "Seer", CAT)));
        // priority moved on, and the ability's source died
        GameState later = state(ME, List.of(spell("s1", "Bolt"), ability("a1", "perm", "Seer")),
                seat(ME), seat(BOB), seat(CAT).graveyard(card("perm", "Seer")));
        assertEquals(List.of(BOB, CAT), controllers(StackControllers.fill(first, later, List.of())));
        // ... or changed hands
        GameState stolen = state(ME, List.of(spell("s1", "Bolt"), controlled(ability("a1", "perm", "Seer"), ME)),
                seat(ME).battlefield(perm("perm", "Seer", ME)), seat(BOB), seat(CAT));
        assertEquals(List.of(BOB, CAT), controllers(StackControllers.fill(first, stolen, List.of())));
    }

    @Test
    void anAbilityWhoseSourceWasSacrificedAsItsCost() {
        // Bob had stolen it, so it dies to Cat's graveyard
        GameState prev = state(BOB, List.of(), seat(ME), seat(BOB).battlefield(perm("perm", "Bauble", BOB)), seat(CAT));
        GameState next = state(BOB, List.of(ability("a1", "perm", "Bauble")),
                seat(ME), seat(BOB), seat(CAT).graveyard(card("perm", "Bauble")));
        assertEquals(BOB, only(StackControllers.fill(prev, next, List.of())));
    }

    @Test
    void aTriggerLineNamesTheControllerOfASourceOnNoBattlefield() {
        // XMage logs a trigger ahead of the state that shows it; the monarch is no card at all
        GameState prev = state(ME, List.of(), seat(ME), seat(BOB), seat(CAT));
        GameState next = state(ME, List.of(ability("a1", "monarch", "The Monarch")), seat(ME), seat(BOB), seat(CAT));
        assertEquals(CAT, only(StackControllers.fill(prev, next, List.of(
                log("Bob - Ability triggers: Seer [abc] - Draw a card.", ref("seer", "Seer")),
                log("Cat - Ability triggers: The Monarch - That player draws a card.", ref("monarch", "The Monarch"))))));
    }

    @Test
    void anAbilityOfASpellOnTheStackIsThatSpellsControllers() {
        GameState prev = state(BOB, List.of(), seat(ME), seat(BOB).hand(2), seat(CAT));
        GameState next = state(BOB, List.of(spell("s1", "Grapeshot"), ability("a1", "h1", "Grapeshot")),
                seat(ME), seat(BOB).hand(1), seat(CAT));
        assertEquals(List.of(BOB, BOB), controllers(StackControllers.fill(prev, next, List.of())));
    }

    @Test
    void anAbilityThatWorksFromAGraveyardIsThatPlayers() {
        GameState prev = state(ME, List.of(), seat(ME), seat(BOB), seat(CAT).graveyard(card("g1", "Scavenger")));
        GameState next = state(ME, List.of(ability("a1", "g1", "Scavenger")),
                seat(ME), seat(BOB), seat(CAT).graveyard(card("g1", "Scavenger")));
        assertEquals(CAT, only(StackControllers.fill(prev, next, List.of())));
    }

    @Test
    void nothingIsClaimedWhenNothingTells() {
        // the pump's first state, as after a bridge restart: the holder now need not be the caster
        GameState next = state(BOB, List.of(spell("s1", "Bolt")), seat(ME), seat(BOB), seat(CAT));
        assertNull(only(StackControllers.fill(null, next, List.of())));
        // and an item already there unnamed is not taken for a new one
        assertNull(only(StackControllers.fill(next, next, List.of())));
    }

    // ── builders ─────────────────────────────────────────────────────────────

    private static String only(GameState s) {
        assertEquals(1, s.stack().size());
        return s.stack().getFirst().controllerId();
    }

    private static List<String> controllers(GameState s) {
        return s.stack().stream().map(StackItem::controllerId).toList();
    }

    private static List<StackItem> plus(List<StackItem> under, StackItem top) {
        return java.util.stream.Stream.concat(under.stream(), java.util.stream.Stream.of(top)).toList();
    }

    private static final class Seat {
        final String id;
        int hand;
        List<Permanent> battlefield = List.of();
        List<Card> graveyard = List.of();
        List<CommandObject> command = List.of();

        Seat(String id) {
            this.id = id;
        }

        Seat hand(int n) {
            hand = n;
            return this;
        }

        Seat battlefield(Permanent p) {
            battlefield = List.of(p);
            return this;
        }

        Seat graveyard(Card c) {
            graveyard = List.of(c);
            return this;
        }

        Seat command(CommandObject c) {
            command = List.of(c);
            return this;
        }

        Player player() {
            String name = switch (id) {
                case ME -> "Ann";
                case BOB -> "Bob";
                default -> "Cat";
            };
            return new Player(id, name, true, 40, null, new Player.ManaPool(0, 0, 0, 0, 0, 0),
                    90, hand, battlefield, graveyard, List.of(), command, null, null, null, null);
        }
    }

    private static Seat seat(String id) {
        return new Seat(id);
    }

    private static GameState state(String priority, List<StackItem> stack, Seat... seats) {
        return new GameState("g", GameState.Status.ACTIVE, false,
                new GameState.Turn(1, Phase.PRECOMBAT_MAIN, Step.PRE_MAIN, BOB, priority),
                java.util.Arrays.stream(seats).map(Seat::player).toList(), stack, null, null, null,
                new GameState.Me(ME, List.of(), null));
    }

    private static Card card(String id, String name) {
        return new Card(id, name, "SET", "1", null, 0, List.of(), List.of(), List.of(), List.of(),
                List.of(), null, null, null, null, null, null, null, null, null);
    }

    private static CommandObject commander(String id, String name) {
        return new CommandObject(id, name, "SET", "1", null, 0, List.of(), List.of(), List.of(),
                List.of(), List.of(), null, null, null, null, null, null, null,
                CommandObject.Kind.COMMANDER, 0);
    }

    private static Permanent perm(String id, String name, String controller) {
        return new Permanent(id, name, "SET", "1", null, 0, List.of(), List.of(), List.of(), List.of(),
                List.of(), null, null, null, null, null, null, null,
                controller, false, null, null, null, null, null, null, null, null, null);
    }

    private static StackItem spell(String id, String name) {
        return new StackItem(id, null, StackItem.Kind.SPELL, card(id, name), List.of(), null);
    }

    private static StackItem ability(String id, String sourceId, String name) {
        return new StackItem(id, null, StackItem.Kind.ABILITY, card(sourceId, name), List.of(), null);
    }

    private static StackItem controlled(StackItem i, String controller) {
        return new StackItem(i.id(), controller, i.kind(), i.card(), i.text(), i.targets());
    }

    private static LogEntry log(String text, LogEntry.Ref... refs) {
        // the server's own lines name no sender, so playerId is always absent
        return new LogEntry(0, "g", 0, LogEntry.Kind.GAME, null, text, List.of(refs), null);
    }

    private static LogEntry.Ref ref(String id, String name) {
        return new LogEntry.Ref(id, name);
    }
}
