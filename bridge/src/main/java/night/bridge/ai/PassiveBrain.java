package night.bridge.ai;

import night.bridge.proto.Answer;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.state.Card;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Player;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Set;

/**
 * The scenario harness's do-nothing player (design §5.3): it never plays a
 * card, never attacks, never blocks, and so leaves a set-up board exactly as it
 * was built. Forced choices fall through to {@link FirstLegalMoveBrain}, with
 * two exceptions that keep a scenario deterministic:
 *
 * <ul>
 *   <li>asked for the starting player, it names the hero, whichever seat XMage asked;</li>
 *   <li>choosing cards from its own hand (the cleanup discard), it gives up the
 *       stub deck's filler before any card the scenario put there.</li>
 * </ul>
 */
public final class PassiveBrain implements Brain {

    private static final String STARTING_PLAYER = "starting player";

    private final Brain fallback = new FirstLegalMoveBrain();
    private final String heroName;
    private final Set<String> expendable;

    /**
     * @param heroName   the hero seat's display name, as game state carries it
     * @param expendable card names to discard first (the stub deck's basic land)
     */
    public PassiveBrain(String heroName, Set<String> expendable) {
        this.heroName = heroName;
        this.expendable = Set.copyOf(expendable);
    }

    @Override
    public Answer decide(GameState state, GamePrompt prompt, BrainContext ctx) {
        return switch (prompt.kind()) {
            // declare nothing / pass
            case PRIORITY -> new Answer.Confirm(prompt.combat() != null);
            case CHOOSE_TARGETS -> chooseTargets(state, prompt, ctx);
            default -> fallback.decide(state, prompt, ctx);
        };
    }

    private Answer chooseTargets(GameState state, GamePrompt prompt, BrainContext ctx) {
        List<String> candidates = prompt.candidates() == null ? List.of() : prompt.candidates();
        String message = prompt.message() == null ? "" : prompt.message();
        if (message.contains(STARTING_PLAYER) && state != null) {
            for (Player p : state.players()) {
                if (p.name().equals(heroName) && candidates.contains(p.id())) {
                    return new Answer.Picks(List.of(p.id()));
                }
            }
        }
        if (!Boolean.TRUE.equals(prompt.required()) || candidates.isEmpty()) {
            return fallback.decide(state, prompt, ctx);
        }
        // expendable hand cards first; the sort is stable, so order is otherwise XMage's
        List<String> ordered = new ArrayList<>(candidates);
        ordered.sort(Comparator.comparing(id -> !isExpendable(state, id)));
        int chosen = prompt.progress() == null ? 0 : prompt.progress().chosen();
        int max = prompt.max() == null ? 1 : prompt.max();
        int n = Math.max(1, Math.min(max - chosen, ordered.size()));
        return new Answer.Picks(List.copyOf(ordered.subList(0, n)));
    }

    private boolean isExpendable(GameState state, String id) {
        if (state == null || state.me() == null || state.me().hand() == null) {
            return false;
        }
        for (Card c : state.me().hand()) {
            if (c.id().equals(id)) {
                return expendable.contains(c.name());
            }
        }
        return false;
    }
}
