package night.bridge.ai;

import night.bridge.proto.Answer;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.GamePrompt.Combat;
import night.bridge.proto.GamePrompt.PlayableAction;
import night.bridge.proto.state.Card;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Phase;
import night.bridge.proto.state.Player;
import night.bridge.proto.state.Step;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** The scenario harness's do-nothing player: it must leave a built board alone. */
class PassiveBrainTest {

    private final PassiveBrain brain = new PassiveBrain("Ricardo", Set.of("Forest"));
    private final BrainContext ctx = new BrainContext();

    @Test
    void passesPriorityEvenWithPlayableCards() {
        GamePrompt p = GamePrompt.priority(1, "Play spells and abilities",
                Map.of("land", List.of(new PlayableAction(PlayableAction.PLAY, "Play"))));
        assertEquals(new Answer.Confirm(false), brain.decide(state(), p, ctx));
    }

    @Test
    void declaresNoAttackersOrBlockers() {
        GamePrompt p = GamePrompt.priority(1, "Select attackers", Map.of(),
                new Combat(Combat.ATTACKERS, List.of("bear1", "bear2"), List.of(), null));
        assertEquals(new Answer.Confirm(true), brain.decide(state(), p, ctx));
    }

    @Test
    void namesTheHeroAsStartingPlayerWhicheverSeatIsAsked() {
        GamePrompt p = GamePrompt.chooseTargets(1, "Select a starting player",
                List.of("p-ai", "p-hero"), 1, 1, true, null, null, null);
        assertEquals(new Answer.Picks(List.of("p-hero")), brain.decide(state(), p, ctx));
    }

    @Test
    void discardsStubLandsBeforeScenarioCards() {
        GamePrompt p = GamePrompt.chooseTargets(1, "Select a card to discard",
                List.of("spell", "forest1", "forest2"), 2, 2, true, "hand", null, null);
        GameState state = state(card("spell", "Counterspell"), card("forest1", "Forest"),
                card("forest2", "Forest"));
        assertEquals(new Answer.Picks(List.of("forest1", "forest2")), brain.decide(state, p, ctx));
    }

    @Test
    void keepsEveryHand() {
        assertEquals(new Answer.Confirm(false), brain.decide(state(),
                GamePrompt.confirm(1, "Mulligan for free, draw another 7 cards?", "Yes", "No"), ctx));
    }

    private static GameState state(Card... hand) {
        return new GameState("g", GameState.Status.ACTIVE, true,
                new GameState.Turn(1, Phase.PRECOMBAT_MAIN, Step.PRE_MAIN, "p-ai", "p-ai"),
                List.of(player("p-ai", "AI 1"), player("p-hero", "Ricardo")),
                List.of(), null, null, null, new GameState.Me("p-ai", List.of(hand), null));
    }

    private static Player player(String id, String name) {
        return new Player(id, name, true, 40, null, new Player.ManaPool(0, 0, 0, 0, 0, 0),
                90, 7, List.of(), List.of(), List.of(), List.of(), null, null, null, null);
    }

    private static Card card(String id, String name) {
        return new Card(id, name, "SET", "1", null, 0, List.of(), List.of(), List.of(),
                List.of(), List.of(), null, null, null, null, null, null, null, null, null);
    }
}
