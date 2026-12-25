package night.bridge.ai;

import night.bridge.ai.ManaSolver.Mana;
import night.bridge.proto.Answer;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.state.Color;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Player;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static night.bridge.ai.Boards.ME;
import static night.bridge.ai.Boards.OPP;
import static night.bridge.ai.Boards.artifact;
import static night.bridge.ai.Boards.commander;
import static night.bridge.ai.Boards.creature;
import static night.bridge.ai.Boards.creatureCard;
import static night.bridge.ai.Boards.emptyPool;
import static night.bridge.ai.Boards.land;
import static night.bridge.ai.Boards.seat;
import static night.bridge.ai.Boards.state;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * The Java port of the table client's auto-mana solver, and the brain's use of
 * it: one click per ask, the right source for each pip, retire-and-replan on a
 * click that didn't land, and the pre-cast affordability veto.
 */
class ManaSolverTest {

    private final HeuristicBrain brain = new HeuristicBrain();
    private final BrainContext ctx = new BrainContext();

    @Test
    void splitsManaIntoTheColorsTheCostNeeds() {
        HeuristicBrain brain = new HeuristicBrain();
        BrainContext ctx = new BrainContext();
        GameState s = Boards.state(List.of(), Boards.seat(Boards.ME, 40, Boards.emptyPool(),
                List.of(), List.of(), List.of()));
        List<GamePrompt.Among> rows = new java.util.ArrayList<>();
        for (String color : List.of("W", "U", "B", "R", "G")) {
            rows.add(new GamePrompt.Among(String.valueOf(rows.size()), color, 0, 2, 0));
        }
        GamePrompt split = GamePrompt.distribute(2, "Distribute mana among colors", 2, 2, rows, false);

        brain.decide(s, payMana("{3}{U}{R}", "source"), ctx);
        assertEquals(List.of(0L, 1L, 0L, 1L, 0L), amounts(brain.decide(s, split, ctx)));
        // outside a payment any legal split will do
        assertEquals(List.of(2L, 0L, 0L, 0L, 0L), amounts(brain.decide(s, split, ctx)));
    }

    private static List<Long> amounts(Answer answer) {
        return ((Answer.Distribution) answer).amounts().stream()
                .map(Answer.Distribution.Share::amount).toList();
    }

    @Test
    void parsesHybridPhyrexianAndGeneric() {
        ManaSolver.Pips pips = ManaSolver.parse("{2}{G}{W/U}{B/P}", false);
        assertEquals(2, pips.generic());
        assertEquals(List.of(Set.of(Mana.G), Set.of(Mana.W, Mana.U), Set.of(Mana.B)), pips.colored());
        assertNull(ManaSolver.parse("{S}", false));
        assertNull(ManaSolver.parse("{X}{R}", false));
        assertEquals(1, ManaSolver.parse("{X}{R}", true).colored().size());
    }

    @Test
    void readsBasicsDualsAnyColorAndSolRing() {
        assertEquals(List.of(List.of(Mana.G)), ManaSolver.production(List.of("Forest"), List.of(), List.of()));
        assertEquals(List.of(List.of(Mana.C, Mana.C)),
                ManaSolver.production(List.of(), List.of("{T}: Add {C}{C}."), List.of()));
        assertEquals(5, ManaSolver.production(List.of(),
                List.of("{T}: Add one mana of any color."), List.of()).size());
        assertEquals(List.of(List.of(Mana.B), List.of(Mana.G)), ManaSolver.production(List.of(),
                List.of("{T}: Add one mana of any color in your commander's color identity."),
                List.of(Mana.B, Mana.G)));
        assertNull(ManaSolver.production(List.of(), List.of("{T}, Sacrifice: Add {G}."), List.of()));
        assertEquals(List.of(List.of(Mana.C), List.of(Mana.B), List.of(Mana.R)),
                ManaSolver.production(List.of(), List.of("{T}: Add {C}.",
                        "{T}: Add {B} or {R}. {this} deals 1 damage to you."), List.of()),
                "a painland's colored line has a trailing sentence");
    }

    /** The fizzle we saw: a Forest spent on {1} leaves nothing for {G}. Colored pips come first. */
    @Test
    void payingGenericLeavesTheOnlyGreenSourceForTheGreenPip() {
        GameState s = state(List.of(), seat(ME, 40, emptyPool(),
                List.of(land("forest", ME, "Forest"), land("island", ME, "Island")),
                List.of(), List.of()));
        Answer a = brain.decide(s, payMana("{1}{G}", "forest", "island"), ctx);
        assertEquals(new Answer.Pick("forest"), a);
    }

    @Test
    void genericPrefersColorlessThenLeastFlexible() {
        GameState s = state(List.of(), seat(ME, 40, emptyPool(),
                List.of(land("tower", ME, null, "{T}: Add one mana of any color."),
                        land("wastes", ME, null, "{T}: Add {C}."),
                        land("mountain", ME, "Mountain")),
                List.of(), List.of()));
        assertEquals(new Answer.Pick("wastes"),
                brain.decide(s, payMana("{1}", "tower", "mountain", "wastes"), ctx));
    }

    @Test
    void floatingPoolIsSpentFirst() {
        GameState s = state(List.of(), seat(ME, 40, new Player.ManaPool(0, 0, 0, 0, 1, 0),
                List.of(land("forest", ME, "Forest")), List.of(), List.of()));
        assertEquals(new Answer.Mana("G"), brain.decide(s, payMana("{G}", "forest"), ctx));
    }

    @Test
    void creaturesAreLastResortSources() {
        GameState s = state(List.of(), seat(ME, 40, emptyPool(),
                List.of(creature("elf", ME, 1, 1, "{T}: Add {G}."), land("forest", ME, "Forest")),
                List.of(), List.of()));
        assertEquals(new Answer.Pick("forest"), brain.decide(s, payMana("{G}", "elf", "forest"), ctx));
    }

    @Test
    void aClickThatDidNotLandIsRetiredAndTheNextSourceTried() {
        GameState s = state(List.of(), seat(ME, 40, emptyPool(),
                List.of(land("forest1", ME, "Forest"), land("forest2", ME, "Forest")),
                List.of(), List.of()));
        Answer first = brain.decide(s, payMana("{G}", "forest1", "forest2"), ctx);
        Answer second = brain.decide(s, payMana("{G}", "forest1", "forest2"), ctx);  // same cost: no progress
        assertInstanceOf(Answer.Pick.class, first);
        assertInstanceOf(Answer.Pick.class, second);
        assertFalse(first.equals(second), "the retired source must not be clicked again");
    }

    @Test
    void standsDownToTheBaselineWhenItCannotCover() {
        GameState s = state(List.of(), seat(ME, 40, emptyPool(),
                List.of(land("island", ME, "Island")), List.of(), List.of()));
        // only an Island for {G}: the planner can't cover, the baseline rotates through sources
        assertEquals(new Answer.Pick("island"), brain.decide(s, payMana("{G}", "island"), ctx));
    }

    @Test
    void sourceWithAReservedAbilityIsHeldOut() {
        assertTrue(ManaSolver.hasReservedAbility(List.of("{T}: Add {G}.",
                "{2}{G}{G}: Shifting Woodland becomes a copy of target permanent card in your graveyard.")));
        assertFalse(ManaSolver.hasReservedAbility(List.of("{T}: Add {C}.", "{T}, Pay 1 life: Add {U} or {B}.")));
    }

    @Test
    void aSourceWithAReservedAbilityIsTappedOnlyAsALastResort() {
        var village = land("village", ME, null, "{T}: Add {G}.",
                "{1}{G}: Treetop Village becomes a 3/3 green Ape creature with trample until end of turn.");
        GameState onlyVillage = state(List.of(), seat(ME, 40, emptyPool(), List.of(village), List.of(), List.of()));
        assertEquals(new Answer.Pick("village"), brain.decide(onlyVillage, payMana("{G}", "village"), ctx));

        GameState both = state(List.of(), seat(ME, 40, emptyPool(),
                List.of(village, land("forest", ME, "Forest")), List.of(), List.of()));
        assertEquals(new Answer.Pick("forest"),
                new HeuristicBrain().decide(both, payMana("{G}", "village", "forest"), new BrainContext()));
    }

    @Test
    void commandTowerIsReadableEvenWhenTheCommanderIsNotVisible() {
        var tower = land("tower", ME, null,
                "{T}: Add one mana of any color in your commander's color identity.");
        GameState s = state(List.of(), seat(ME, 40, emptyPool(), List.of(tower), List.of(), List.of()));
        assertEquals(new Answer.Pick("tower"), brain.decide(s, payMana("{U}", "tower"), ctx));
    }

    @Test
    void commanderColorsFallBackToTheManaCost() {
        var me = seat(ME, 40, emptyPool(), List.of(), List.of(),
                List.of(commander("cmdr", "{1}{B}{G}", 3, 3, 3, 0)));
        assertEquals(List.of(Mana.B, Mana.G), ManaSolver.commanderColors(me));
    }

    /** Live-found: the baseline took "{C}" from a painland's ability picker and starved {R}. */
    @Test
    void picksThePainlandAbilityThatMakesTheNeededColor() {
        var forge = land("forge", ME, null, "{T}: Add {C}.",
                "{T}: Add {R} or {W}. Battlefield Forge deals 1 damage to you.");
        GameState s = state(List.of(), seat(ME, 40, emptyPool(), List.of(forge), List.of(), List.of()));
        assertEquals(new Answer.Pick("forge"), brain.decide(s, payMana("{R}", "forge"), ctx));
        GamePrompt picker = GamePrompt.chooseAbility(2, "Choose mana ability", List.of(
                GamePrompt.Option.byId("a-c", "1. {T}: Add {C}."),
                GamePrompt.Option.byId("a-r", "2. {T}: Add {R}. Battlefield Forge deals 1 damage to you."),
                GamePrompt.Option.byId("a-w", "3. {T}: Add {W}. Battlefield Forge deals 1 damage to you.")));
        assertEquals(new Answer.Pick("a-r"), brain.decide(s, picker, ctx));
    }

    @Test
    void anAbilityPickerOutsideAPaymentGoesToTheBaseline() {
        GameState s = state(List.of(), seat(ME, 40, emptyPool(), List.of(), List.of(), List.of()));
        GamePrompt picker = GamePrompt.chooseAbility(2, "Choose", List.of(
                GamePrompt.Option.byId("cast", "1. Cast Far"), GamePrompt.Option.byId("other", "2. Cast Away")));
        assertEquals(new Answer.Pick("cast"), brain.decide(s, picker, ctx));
    }

    @Test
    void canAffordChecksColorsNotJustCount() {
        GameState s = state(List.of(), seat(ME, 40, emptyPool(),
                List.of(land("i1", ME, "Island"), land("i2", ME, "Island"), land("i3", ME, "Island")),
                List.of(), List.of()));
        assertFalse(ManaSolver.canAfford(s, "{1}{G}", 0, List.of()));
        assertTrue(ManaSolver.canAfford(s, "{2}{U}", 0, List.of()));
        assertFalse(ManaSolver.canAfford(s, "{2}{U}", 2, List.of()), "commander tax counts");
        assertTrue(ManaSolver.canAfford(s, "{4}{G}", 0, List.of("Convoke")), "cost reducers aren't modeled");
    }

    @Test
    void unreadableManaSourceIsTrusted() {
        GameState s = state(List.of(), seat(ME, 40, emptyPool(),
                List.of(artifact("weird", ME, 3, "{T}: Add {C} for each artifact you control.")),
                List.of(), List.of()));
        assertTrue(ManaSolver.canAfford(s, "{3}", 0, List.of()));
    }

    @Test
    void doesNotStartACastItCannotPayFor() {
        var hand = List.of(creatureCard("bear", "{1}{G}", 2, 2, 2));
        GameState s = state(hand, seat(ME, 40, emptyPool(),
                List.of(land("i1", ME, "Island"), land("i2", ME, "Island")), List.of(), List.of()));
        GamePrompt p = GamePrompt.priority(1, "main", Map.of("bear",
                List.of(new GamePrompt.PlayableAction(GamePrompt.PlayableAction.CAST, "Cast bear"))));
        assertEquals(new Answer.Confirm(false), brain.decide(s, p, ctx));
    }

    @Test
    void castsItsCommanderAheadOfOtherSpells() {
        var hand = List.of(creatureCard("bear", "{1}{G}", 2, 2, 2));
        var lands = List.of(land("f1", ME, "Forest"), land("f2", ME, "Forest"), land("f3", ME, "Forest"));
        GameState s = state(hand, seat(ME, 40, emptyPool(), lands, List.of(),
                List.of(commander("cmdr", "{2}{G}", 3, 3, 3, 0, Color.G))),
                seat(OPP, 40, emptyPool(), List.of(), List.of(), List.of()));
        GamePrompt p = GamePrompt.priority(1, "main", Map.of(
                "bear", List.of(new GamePrompt.PlayableAction(GamePrompt.PlayableAction.CAST, "Cast bear")),
                "cmdr", List.of(new GamePrompt.PlayableAction(GamePrompt.PlayableAction.CAST, "Cast cmdr"))));
        assertEquals(new Answer.Pick("cmdr"), brain.decide(s, p, ctx));
    }

    @Test
    void skipsTheCommanderWhenTaxMakesItUnaffordable() {
        var lands = List.of(land("f1", ME, "Forest"), land("f2", ME, "Forest"), land("f3", ME, "Forest"));
        GameState s = state(List.of(), seat(ME, 40, emptyPool(), lands, List.of(),
                List.of(commander("cmdr", "{2}{G}", 3, 3, 3, 1, Color.G))));
        GamePrompt p = GamePrompt.priority(1, "main", Map.of(
                "cmdr", List.of(new GamePrompt.PlayableAction(GamePrompt.PlayableAction.CAST, "Cast cmdr"))));
        assertEquals(new Answer.Confirm(false), brain.decide(s, p, ctx));
    }

    private static GamePrompt payMana(String remaining, String... sources) {
        return GamePrompt.payMana(1, "Pay " + remaining, remaining, List.of(sources), true);
    }
}
