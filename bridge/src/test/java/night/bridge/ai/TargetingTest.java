package night.bridge.ai;

import night.bridge.proto.Answer;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.state.Card;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.StackItem;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static night.bridge.ai.Boards.ME;
import static night.bridge.ai.Boards.OPP;
import static night.bridge.ai.Boards.artifact;
import static night.bridge.ai.Boards.creature;
import static night.bridge.ai.Boards.emptyPool;
import static night.bridge.ai.Boards.land;
import static night.bridge.ai.Boards.seat;
import static night.bridge.ai.Boards.spell;
import static night.bridge.ai.Boards.stackSpell;
import static night.bridge.ai.Boards.state;
import static night.bridge.ai.Boards.token;
import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * Targeting by the source's effect (the ask's {@code for}), and the priority
 * guards that keep the AI from answering its own spells.
 */
class TargetingTest {

    private static final String THIRD = "p3";

    private final HeuristicBrain brain = new HeuristicBrain();
    private final BrainContext ctx = new BrainContext();

    // ---- the bugs seen at the table ----

    /** "Destroyed its own artifact": removal goes at the opponent's artifact. */
    @Test
    void artifactRemovalHitsTheOpponentsArtifact() {
        Card shatter = spell("shatter", "{1}{R}", 2, "INSTANT", "Destroy target artifact.");
        GameState s = state(List.of(), List.of(stackSpell("shatter", ME, shatter)),
                seat(ME, 40, emptyPool(), List.of(artifact("myRock", ME, 2)), List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(artifact("theirRock", OPP, 2)), List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of("theirRock")),
                brain.decide(s, target("Select a permanent", "shatter", true, "myRock", "theirRock"), ctx));
    }

    /** "Countered its own spell": with its own spell on top, it passes instead of casting. */
    @Test
    void passesWhenItsOwnSpellIsOnTop() {
        Card bear = spell("bear", "{1}{G}", 2, "CREATURE");
        Card counter = spell("counterspell", "{U}{U}", 2, "INSTANT", "Counter target spell.");
        GameState s = state(List.of(counter), List.of(stackSpell("bear-stack", ME, bear)),
                seat(ME, 40, emptyPool(), List.of(land("i1", ME, "Island"), land("i2", ME, "Island")),
                        List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(), List.of(), List.of()));
        assertEquals(new Answer.Confirm(false), brain.decide(s, castable("counterspell"), ctx));
    }

    @Test
    void counterspellTargetsOnlyAnOpponentsSpell() {
        Card mine = spell("mine", "{2}", 2, "SORCERY");
        Card theirs = spell("theirs", "{3}", 3, "SORCERY");
        Card counter = spell("counterspell", "{U}{U}", 2, "INSTANT", "Counter target spell.");
        GameState s = state(List.of(), List.of(stackSpell("mine-s", ME, mine), stackSpell("theirs-s", OPP, theirs),
                        stackSpell("cs-s", ME, counter)),
                seat(ME, 40, emptyPool(), List.of(), List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(), List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of("theirs-s")),
                brain.decide(s, target("Select a spell", "cs-s", true, "mine-s", "theirs-s"), ctx));
    }

    @Test
    void doesNotCastRemovalWithNoOpposingTarget() {
        Card shatter = spell("shatter", "{1}{R}", 2, "INSTANT", "Destroy target artifact.");
        GameState s = state(List.of(shatter),
                seat(ME, 40, emptyPool(), List.of(artifact("myRock", ME, 2), land("m1", ME, "Mountain"),
                        land("m2", ME, "Mountain")), List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(creature("bear", OPP, 2, 2)), List.of(), List.of()));
        assertEquals(new Answer.Confirm(false), brain.decide(s, castable("shatter"), ctx));
    }

    @Test
    void castsRemovalWhenAnOpposingTargetExists() {
        Card shatter = spell("shatter", "{1}{R}", 2, "INSTANT", "Destroy target artifact.");
        GameState s = state(List.of(shatter),
                seat(ME, 40, emptyPool(), List.of(land("m1", ME, "Mountain"), land("m2", ME, "Mountain")),
                        List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(artifact("theirRock", OPP, 2)), List.of(), List.of()));
        assertEquals(new Answer.Pick("shatter"), brain.decide(s, castable("shatter"), ctx));
    }

    @Test
    void castsAnEquipmentWithNoCreatureToEquip() {
        Card shrieker = new Card("shrieker", "Fireshrieker", "SET", "1", "{3}", 3, List.of("ARTIFACT"),
                List.of("Equipment"), List.of(), List.of(), List.of("Equipped creature has double strike.",
                "Equip {2} ({2}: Attach to target creature you control. Equip only as a sorcery.)"),
                null, null, null, null, null, null, null, null, null);
        GameState s = state(List.of(shrieker),
                seat(ME, 40, emptyPool(), List.of(land("w1", ME, "Wastes", "{T}: Add {C}."),
                        land("w2", ME, null, "{T}: Add {C}."), land("w3", ME, null, "{T}: Add {C}.")),
                        List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(), List.of(), List.of()));
        assertEquals(new Answer.Pick("shrieker"), brain.decide(s, castable("shrieker"), ctx));
    }

    /** Live-found: mid-cast, the spell is on the stack under a new id; the ask names its hand id. */
    @Test
    void resolvesASpellMidCastByTheIdItHadInHand() {
        Card shatter = spell("shatter-hand", "{1}{R}", 2, "INSTANT", "Destroy target artifact.");
        var me = seat(ME, 40, emptyPool(), List.of(artifact("myRock", ME, 2)), List.of(), List.of());
        var opp = seat(OPP, 40, emptyPool(), List.of(artifact("theirRock", OPP, 2)), List.of(), List.of());
        brain.decide(state(List.of(shatter), me, opp), castable("shatter-hand"), ctx);   // seen in hand
        GameState midCast = state(List.of(), List.of(stackSpell("shatter-stack", ME,
                spell("shatter-stack", "{1}{R}", 2, "INSTANT", "Destroy target artifact."))), me, opp);
        assertEquals(new Answer.Picks(List.of("theirRock")),
                brain.decide(midCast, target("Select a permanent", "shatter-hand", true, "myRock", "theirRock"), ctx));
    }

    /** Live-found loop: a re-pick un-chooses in XMage, so a repeated ask must not get the same id. */
    @Test
    void neverRepicksAndWalksTheCandidatesWhenAPickIsRejected() {
        GameState s = state(List.of(), seat(ME, 40, emptyPool(), List.of(), List.of(), List.of()));
        GamePrompt ask = target("Select a nonland card with mana value 3 or less", null, true, "c1", "c2");
        assertEquals(new Answer.Picks(List.of("c1")), brain.decide(s, ask, ctx));
        // re-asked: c1 was rejected (or more are wanted) — try the untouched c2
        assertEquals(new Answer.Picks(List.of("c2")), brain.decide(s, ask, ctx));
        assertEquals(new Answer.Confirm(true), brain.decide(s, ask, ctx), "every candidate tried: done");
        // XMage asking again after "done" is a fresh ask (another trigger), not a loop
        assertEquals(new Answer.Picks(List.of("c1")), brain.decide(s, ask, ctx));
    }

    @Test
    void readsLiveFoundTextsWithTheRightPolarity() {
        assertEquals(Targeting.Polarity.HELPFUL, Targeting.polarity(new Targeting.Source(ME,
                List.of("Enchant creature", "Enchanted creature gets +2/+0 and can't be blocked."), true)));
        assertEquals(Targeting.Polarity.HARMFUL, Targeting.polarity(new Targeting.Source(ME,
                List.of("Destroy target artifact or creature. It can't be regenerated."), false)));
        assertEquals(Targeting.Polarity.HARMFUL, Targeting.polarity(new Targeting.Source(ME,
                List.of("Enchant creature", "Enchanted creature can't attack or block."), true)));
    }

    // ---- side and value ----

    @Test
    void removalTakesTheOpponentsBestCreature() {
        Card murder = spell("murder", "{1}{B}{B}", 3, "INSTANT", "Destroy target creature.");
        GameState s = state(List.of(), List.of(stackSpell("murder", ME, murder)),
                seat(ME, 40, emptyPool(), List.of(creature("mine", ME, 5, 5)), List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(creature("small", OPP, 1, 1), creature("big", OPP, 4, 4)),
                        List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of("big")),
                brain.decide(s, target("Select a creature", "murder", true, "mine", "small", "big"), ctx));
    }

    @Test
    void pumpGoesOnMyBestCreature() {
        Card growth = spell("growth", "{G}", 1, "INSTANT", "Target creature gets +3/+3 until end of turn.");
        GameState s = state(List.of(), List.of(stackSpell("growth", ME, growth)),
                seat(ME, 40, emptyPool(), List.of(creature("small", ME, 1, 1), creature("big", ME, 3, 3)),
                        List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(creature("theirs", OPP, 5, 5)), List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of("big")),
                brain.decide(s, target("Select a creature", "growth", true, "small", "big", "theirs"), ctx));
    }

    @Test
    void requiredTriggerWithOnlyMyTargetsGivesUpTheLeastCostly() {
        // e.g. an ETB "destroy target artifact" with no opposing artifacts
        Permanent source = creature("breaker", ME, 2, 2, "When this enters, destroy target artifact.");
        StackItem trigger = new StackItem("trig", ME, StackItem.Kind.ABILITY, null,
                List.of("When this enters, destroy target artifact."), List.of());
        GameState s = state(List.of(), List.of(trigger),
                seat(ME, 40, emptyPool(), List.of(source, artifact("rock", ME, 3), token("clue", ME, 0, 0)),
                        List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(), List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of("clue")),
                brain.decide(s, target("Select a permanent", "trig", true, "rock", "clue"), ctx));
    }

    @Test
    void optionalHarmWithOnlyMyTargetsIsDeclined() {
        Card hood = spell("hood", "{2}", 2, "ARTIFACT", "{T}: Exile up to one target creature.");
        GameState s = state(List.of(), List.of(stackSpell("hood", ME, hood)),
                seat(ME, 40, emptyPool(), List.of(creature("mine", ME, 2, 2)), List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(), List.of(), List.of()));
        assertEquals(new Answer.Cancel(),
                brain.decide(s, target("Select a creature", "hood", false, "mine"), ctx));
    }

    @Test
    void damageToAPlayerGoesAtTheWeakestOpponentNeverMe() {
        Card bolt = spell("bolt", "{R}", 1, "INSTANT", "Bolt deals 3 damage to target player.");
        GameState s = state(List.of(), List.of(stackSpell("bolt", ME, bolt)),
                seat(ME, 40, emptyPool(), List.of(), List.of(), List.of()),
                seat(OPP, 30, emptyPool(), List.of(), List.of(), List.of()),
                seat(THIRD, 12, emptyPool(), List.of(), List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of(THIRD)),
                brain.decide(s, target("Select a player", "bolt", true, ME, OPP, THIRD), ctx));
    }

    @Test
    void anOpponentsEdictCostsMyLeastValuableCreature() {
        Card edict = spell("edict", "{1}{B}", 2, "INSTANT", "Target player sacrifices a creature.");
        GameState s = state(List.of(), List.of(stackSpell("edict", OPP, edict)),
                seat(ME, 40, emptyPool(), List.of(creature("big", ME, 5, 5), token("goblin", ME, 1, 1)),
                        List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(), List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of("goblin")),
                brain.decide(s, target("Select a creature", "edict", true, "big", "goblin"), ctx));
    }

    @Test
    void discardGivesUpTheLeastValuableCard() {
        Card big = spell("big", "{5}{G}", 6, "SORCERY");
        Card cheap = spell("cheap", "{G}", 1, "INSTANT");
        GameState s = state(List.of(big, cheap),
                seat(ME, 40, emptyPool(), List.of(), List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of("cheap")),
                brain.decide(s, target("Select a card to discard", null, true, "big", "cheap"), ctx));
    }

    @Test
    void fightPicksMyBestCreatureForTheYouControlHalf() {
        Card fight = spell("fight", "{1}{G}", 2, "SORCERY",
                "Target creature you control fights target creature you don't control.");
        GameState s = state(List.of(), List.of(stackSpell("fight", ME, fight)),
                seat(ME, 40, emptyPool(), List.of(creature("small", ME, 1, 1), creature("big", ME, 6, 6)),
                        List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(creature("theirs", OPP, 3, 3)), List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of("big")),
                brain.decide(s, target("Select a creature", "fight", true, "small", "big"), ctx));
    }

    @Test
    void unknownSourceFallsBackToTheBaseline() {
        GameState s = state(List.of(),
                seat(ME, 40, emptyPool(), List.of(creature("a", ME, 1, 1)), List.of(), List.of()),
                seat(OPP, 40, emptyPool(), List.of(creature("b", OPP, 1, 1)), List.of(), List.of()));
        assertEquals(new Answer.Picks(List.of("a")),
                brain.decide(s, target("Select a creature", null, true, "a", "b"), ctx));
    }

    private static GamePrompt target(String message, String forObject, boolean required, String... candidates) {
        return GamePrompt.chooseTargets(1, message, List.of(candidates), required ? 1 : 0, 1, required,
                null, null, null, forObject);
    }

    private static GamePrompt castable(String id) {
        return GamePrompt.priority(1, "Play spells", Map.of(id,
                List.of(new GamePrompt.PlayableAction(GamePrompt.PlayableAction.CAST, "Cast " + id))));
    }
}
