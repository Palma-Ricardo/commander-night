package night.bridge.ai;

import night.bridge.proto.state.Card;
import night.bridge.proto.state.Color;
import night.bridge.proto.state.CommandObject;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Phase;
import night.bridge.proto.state.Player;
import night.bridge.proto.state.StackItem;
import night.bridge.proto.state.Step;

import java.util.List;

/** Terse board builders for the targeting and mana tests. ME = "p1", opponent = "p2". */
final class Boards {

    static final String ME = "p1";
    static final String OPP = "p2";

    private Boards() {
    }

    static Player seat(String id, int life, Player.ManaPool pool, List<Permanent> board,
                       List<Card> graveyard, List<CommandObject> commandZone) {
        return new Player(id, id, true, life, null, pool, 90, 0, board, graveyard, List.of(),
                commandZone, List.of(), null, null, null);
    }

    static Player.ManaPool emptyPool() {
        return new Player.ManaPool(0, 0, 0, 0, 0, 0);
    }

    /** My main phase, my priority, empty stack. */
    static GameState state(List<Card> hand, Player me, Player... opponents) {
        return state(hand, List.of(), me, opponents);
    }

    static GameState state(List<Card> hand, List<StackItem> stack, Player me, Player... opponents) {
        List<Player> players = new java.util.ArrayList<>();
        players.add(me);
        players.addAll(List.of(opponents));
        return new GameState("g", GameState.Status.ACTIVE, true,
                new GameState.Turn(3, Phase.PRECOMBAT_MAIN, Step.PRE_MAIN, ME, ME),
                players, stack, null, null, null, new GameState.Me(ME, hand, null));
    }

    static Permanent land(String id, String controller, String subtype, String... text) {
        return new Permanent(id, id, "SET", "1", null, 0, List.of("LAND"),
                subtype == null ? List.of() : List.of(subtype), List.of(), List.of(), List.of(text),
                null, null, null, null, null, null, null, controller, false,
                null, null, null, null, null, null, null, null, null);
    }

    static Permanent artifact(String id, String controller, int manaValue, String... text) {
        return new Permanent(id, id, "SET", "1", null, manaValue, List.of("ARTIFACT"), List.of(),
                List.of(), List.of(), List.of(text), null, null, null, null, null, null, null,
                controller, false, null, null, null, null, null, null, null, null, null);
    }

    static Permanent creature(String id, String controller, int power, int toughness, String... text) {
        return new Permanent(id, id, "SET", "1", null, 2, List.of("CREATURE"), List.of(),
                List.of(), List.of(), List.of(text), String.valueOf(power), String.valueOf(toughness),
                null, null, null, null, null, controller, false,
                null, null, null, null, null, null, null, null, null);
    }

    static Permanent token(String id, String controller, int power, int toughness) {
        return new Permanent(id, id, "SET", "1", null, 0, List.of("CREATURE"), List.of(),
                List.of(), List.of(), List.of(), String.valueOf(power), String.valueOf(toughness),
                null, null, null, true, null, controller, false,
                null, null, null, null, null, null, null, null, null);
    }

    static Card spell(String id, String manaCost, int manaValue, String type, String... text) {
        return new Card(id, id, "SET", "1", manaCost, manaValue, List.of(type), List.of(), List.of(),
                List.of(), List.of(text), null, null, null, null, null, null, null, null, null);
    }

    static Card creatureCard(String id, String manaCost, int manaValue, int power, int toughness) {
        return new Card(id, id, "SET", "1", manaCost, manaValue, List.of("CREATURE"), List.of(),
                List.of(), List.of(), List.of(), String.valueOf(power), String.valueOf(toughness),
                null, null, null, null, null, null, null);
    }

    static CommandObject commander(String id, String manaCost, int manaValue, int power, int toughness,
                                   int castCount, Color... colors) {
        return new CommandObject(id, id, "SET", "1", manaCost, manaValue, List.of("CREATURE"),
                List.of(), List.of("LEGENDARY"), List.of(colors), List.of(),
                String.valueOf(power), String.valueOf(toughness), null, null, null, null, null,
                CommandObject.Kind.COMMANDER, castCount);
    }

    static StackItem stackSpell(String id, String controller, Card card) {
        return new StackItem(id, controller, StackItem.Kind.SPELL, card, card.text(), List.of());
    }
}
