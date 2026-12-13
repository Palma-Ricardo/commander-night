package night.bridge.ai;

import night.bridge.proto.Answer;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.GamePrompt.PlayableAction;
import night.bridge.proto.state.Card;
import night.bridge.proto.state.CombatGroup;
import night.bridge.proto.state.Counter;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Phase;
import night.bridge.proto.state.Player;
import night.bridge.proto.state.Step;
import org.junit.jupiter.api.Test;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static night.bridge.ai.Boards.ME;
import static night.bridge.ai.Boards.OPP;
import static org.junit.jupiter.api.Assertions.assertEquals;

/** Activated abilities: what the brain uses, when, and how it answers the picker and targets. */
class AbilitiesTest {

    private static final String FETCH = "{T}, Pay 1 life, Sacrifice Evolving Wilds: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.";
    private static final String STONE = "{1}, {T}, Sacrifice Mind Stone: Draw a card.";
    private static final String PING = "{T}: Prodigal Pyromancer deals 1 damage to any target.";
    private static final String EQUIP = "Equip {2}";
    private static final String PLUS = "+1: Draw a card.";
    private static final String MINUS = "−3: Destroy target creature.";
    private static final String SAC_OTHER = "Sacrifice a creature: Draw a card.";
    private static final String PUMP = "{R}: Shivan Dragon gets +1/+0 until end of turn.";

    private final HeuristicBrain brain = new HeuristicBrain();
    private final BrainContext ctx = new BrainContext();

    @Test
    void cracksAFetchlandAheadOfCasting() {
        Permanent wilds = Boards.land("wilds", ME, null, FETCH);
        GameState state = at(Step.PRE_MAIN, ME, List.of(Boards.creatureCard("bear", "{1}{G}", 2, 2, 2)),
                seat(ME, wilds, forest("f1"), forest("f2")), seat(OPP));
        Map<String, List<PlayableAction>> playable = new LinkedHashMap<>();
        playable.put("bear", List.of(new PlayableAction(PlayableAction.CAST, "Cast Bear")));
        playable.put("wilds", List.of(ability(FETCH)));
        assertEquals(new Answer.Pick("wilds"), priority(state, playable));
    }

    @Test
    void drawsWithSpareManaAfterCombatNotBefore() {
        Permanent stone = Boards.artifact("stone", ME, 2, "{T}: Add {C}.", STONE);
        Player me = seat(ME, stone, forest("f1"), forest("f2"));
        Map<String, List<PlayableAction>> playable = Map.of("stone", List.of(ability(STONE)));
        assertEquals(new Answer.Confirm(false), priority(at(Step.PRE_MAIN, ME, List.of(), me, seat(OPP)), playable));
        assertEquals(new Answer.Pick("stone"), priority(at(Step.POST_MAIN, ME, List.of(), me, seat(OPP)), playable));
    }

    @Test
    void usesAnAbilityOnlyOncePerTurn() {
        Permanent stone = Boards.artifact("stone", ME, 2, STONE);
        GameState state = at(Step.POST_MAIN, ME, List.of(), seat(ME, stone, forest("f1"), forest("f2")), seat(OPP));
        Map<String, List<PlayableAction>> playable = Map.of("stone", List.of(ability(STONE)));
        assertEquals(new Answer.Pick("stone"), priority(state, playable));
        assertEquals(new Answer.Confirm(false), priority(state, playable));
    }

    @Test
    void spellsComeBeforeManaAbilities() {
        Permanent stone = Boards.artifact("stone", ME, 2, STONE);
        GameState state = at(Step.POST_MAIN, ME, List.of(Boards.creatureCard("bear", "{1}{G}", 2, 2, 2)),
                seat(ME, stone, forest("f1"), forest("f2")), seat(OPP));
        Map<String, List<PlayableAction>> playable = new LinkedHashMap<>();
        playable.put("stone", List.of(ability(STONE)));
        playable.put("bear", List.of(new PlayableAction(PlayableAction.CAST, "Cast Bear")));
        assertEquals(new Answer.Pick("bear"), priority(state, playable));
    }

    @Test
    void pingerWaitsForTheOpponentsTurnAndAimsAtThem() {
        Permanent pyro = Boards.creature("pyro", ME, 1, 1, PING);
        Player me = seat(ME, pyro);
        Player opp = seat(OPP, Boards.creature("elf", OPP, 1, 1));
        Map<String, List<PlayableAction>> playable = Map.of("pyro", List.of(ability(PING)));
        assertEquals(new Answer.Confirm(false), priority(at(Step.PRE_MAIN, ME, List.of(), me, opp), playable));

        GameState theirs = at(Step.END_TURN, OPP, List.of(), me, opp);
        assertEquals(new Answer.Pick("pyro"), priority(theirs, playable));
        GamePrompt target = GamePrompt.chooseTargets(2, "Select a target", List.of("pyro", "elf", OPP),
                1, 1, true, "battlefield", null, List.of(), "pyro");
        assertEquals(new Answer.Picks(List.of("elf")), brain.decide(theirs, target, ctx));
    }

    @Test
    void equipsTheBestCreatureInMyMainPhase() {
        Permanent sword = Boards.artifact("sword", ME, 2, EQUIP);
        GameState state = at(Step.PRE_MAIN, ME, List.of(),
                seat(ME, sword, Boards.creature("small", ME, 1, 1), Boards.creature("big", ME, 4, 4),
                        forest("f1"), forest("f2")), seat(OPP));
        assertEquals(new Answer.Pick("sword"), priority(state, Map.of("sword", List.of(ability(EQUIP)))));
        GamePrompt target = GamePrompt.chooseTargets(2, "Select creature you control", List.of("small", "big"),
                1, 1, true, "battlefield", null, List.of(), "sword");
        assertEquals(new Answer.Picks(List.of("big")), brain.decide(state, target, ctx));
    }

    @Test
    void leavesAttachedEquipmentAlone() {
        Permanent sword = attachedTo(Boards.artifact("sword", ME, 2, EQUIP), "big");
        GameState state = at(Step.PRE_MAIN, ME, List.of(),
                seat(ME, sword, Boards.creature("big", ME, 4, 4), forest("f1"), forest("f2")), seat(OPP));
        assertEquals(new Answer.Confirm(false), priority(state, Map.of("sword", List.of(ability(EQUIP)))));
    }

    @Test
    void planeswalkerPlusesWithoutATargetAndPicksItInThePicker() {
        Permanent walker = planeswalker("pw", 3, PLUS, MINUS);
        GameState state = at(Step.PRE_MAIN, ME, List.of(), seat(ME, walker), seat(OPP));
        assertEquals(new Answer.Pick("pw"), priority(state, Map.of("pw", List.of(ability(PLUS), ability(MINUS)))));
        GamePrompt picker = GamePrompt.chooseAbility(2, "Choose spell or ability to play",
                List.of(GamePrompt.Option.byId("o-minus", "1. " + MINUS), GamePrompt.Option.byId("o-plus", "2. " + PLUS)));
        assertEquals(new Answer.Pick("o-plus"), brain.decide(state, picker, ctx));
    }

    @Test
    void planeswalkerUsesRemovalWhenItSurvivesIt() {
        Permanent walker = planeswalker("pw", 4, PLUS, MINUS);
        GameState state = at(Step.PRE_MAIN, ME, List.of(), seat(ME, walker),
                seat(OPP, Boards.creature("ogre", OPP, 3, 3)));
        assertEquals(new Answer.Pick("pw"), priority(state, Map.of("pw", List.of(ability(PLUS), ability(MINUS)))));
        assertEquals(MINUS, ctx.activeAbility().rule());
    }

    @Test
    void refusesToSacrificeAnotherPermanent() {
        Permanent altar = Boards.artifact("altar", ME, 2, SAC_OTHER);
        GameState state = at(Step.POST_MAIN, ME, List.of(), seat(ME, altar, Boards.creature("c", ME, 2, 2)), seat(OPP));
        assertEquals(new Answer.Confirm(false), priority(state, Map.of("altar", List.of(ability(SAC_OTHER)))));
    }

    @Test
    void pumpsOnlyWhileInCombat() {
        Permanent dragon = Boards.creature("dragon", ME, 5, 5, "Flying", PUMP);
        Player me = seat(ME, dragon, mountain("m1"));
        Map<String, List<PlayableAction>> playable = Map.of("dragon", List.of(ability(PUMP)));
        assertEquals(new Answer.Confirm(false), priority(at(Step.PRE_MAIN, ME, List.of(), me, seat(OPP)), playable));

        GameState blocks = withCombat(at(Step.DECLARE_BLOCKERS, ME, List.of(), me, seat(OPP)),
                new CombatGroup(List.of("dragon"), OPP, List.of(), false));
        assertEquals(new Answer.Pick("dragon"), priority(blocks, playable));
    }

    @Test
    void matchesACutActionTextToTheFullRule() {
        String cut = FETCH.substring(0, 49) + "...";
        assertEquals(true, Abilities.sameRule(cut, FETCH));
        assertEquals(false, Abilities.sameRule(cut, STONE));
    }

    @Test
    void pickerMatchesTheCardNameWhereTheActionSaysThis() {
        String action = "{1}, {T}, Sacrifice {this}: Destroy target nonbas...";
        List<GamePrompt.Option> options = List.of(
                GamePrompt.Option.byId("mana", "1. {T}: Add {C}."),
                GamePrompt.Option.byId("edge", "2. {1}, {T}, Sacrifice Tectonic Edge: Destroy target nonbasic land."));
        assertEquals("edge", Abilities.pickerOption(options, action));
        String threshold = "<i>Threshold</i> &mdash; {U}, {T}, Sacrifice {thi...";
        List<GamePrompt.Option> coliseum = List.of(
                GamePrompt.Option.byId("mana", "1. {T}: Add {C}."),
                GamePrompt.Option.byId("th", "2. Threshold — {U}, {T}, Sacrifice Cephalid Coliseum: Target player draws three cards."));
        assertEquals("th", Abilities.pickerOption(coliseum, threshold));
    }

    @Test
    void anUnmatchedPickerAvoidsFloatingMana() {
        List<GamePrompt.Option> options = List.of(
                GamePrompt.Option.byId("mana", "1. {T}: Add {C}."),
                GamePrompt.Option.byId("other", "2. Something else entirely."));
        assertEquals("other", Abilities.pickerOption(options, "{2}: Unrelated rule"));
    }

    @Test
    void skipsTargetPlayerDraws() {
        String rule = "{U}, {T}, Sacrifice Cephalid Coliseum: Target player draws three cards, then discards three cards.";
        Permanent coliseum = Boards.land("col", ME, null, rule);
        GameState state = at(Step.POST_MAIN, ME, List.of(), seat(ME, coliseum, Boards.land("i1", ME, "Island")),
                seat(OPP, Boards.creature("elf", OPP, 1, 1)));
        assertEquals(new Answer.Confirm(false), priority(state, Map.of("col", List.of(ability(rule)))));
    }

    @Test
    void fetchSearchTakesALandInsteadOfFindingNothing() {
        // The "Sacrifice" in the cost once read as harmful, so every land in the library was declined.
        Permanent wilds = Boards.land("wilds", ME, null, FETCH);
        GameState state = at(Step.PRE_MAIN, ME, List.of(), seat(ME, wilds), seat(OPP));
        GamePrompt search = GamePrompt.chooseTargets(2, "Select a basic land card", List.of("lib1", "lib2"),
                1, 1, true, "library", null, List.of(), "wilds");
        Answer picked = brain.decide(state, search, ctx);
        assertEquals(true, picked instanceof Answer.Picks p && p.objectIds().size() == 1, picked.toString());
    }

    @Test
    void polarityIgnoresTheActivationCost() {
        assertEquals("Search your library for a basic land card.",
                Targeting.effectOf("{T}, Pay 1 life, Sacrifice Evolving Wilds: Search your library for a basic land card."));
        assertEquals("Destroy target creature.", Targeting.effectOf("−3: Destroy target creature."));
        assertEquals("Each opponent sacrifices a creature.", Targeting.effectOf("Each opponent sacrifices a creature."));
    }

    @Test
    void oneLoyaltyActivationPerWalkerPerTurn() {
        Permanent walker = planeswalker("pw", 3, PLUS, MINUS);
        GameState state = at(Step.PRE_MAIN, ME, List.of(), seat(ME, walker), seat(OPP));
        Map<String, List<PlayableAction>> playable = Map.of("pw", List.of(ability(PLUS), ability(MINUS)));
        assertEquals(new Answer.Pick("pw"), priority(state, playable));
        assertEquals(new Answer.Confirm(false), priority(state, playable));   // the +1 fizzled? no retry with −3
    }

    @Test
    void untapTwoTargetLandsAimsAtMyLands() {
        Permanent walker = planeswalker("pw", 3, "+1: Untap two target lands.");
        GameState state = at(Step.PRE_MAIN, ME, List.of(), seat(ME, walker, forest("f1"), forest("f2")),
                seat(OPP, Boards.land("o1", OPP, "Forest")));
        assertEquals(new Answer.Pick("pw"), priority(state, Map.of("pw", List.of(ability("+1: Untap two target lands.")))));
        GamePrompt lands = GamePrompt.chooseTargets(2, "Select lands", List.of("o1", "f1", "f2"),
                2, 2, true, "battlefield", null, List.of(), "pw");
        Answer picked = brain.decide(state, lands, ctx);
        assertEquals(true, picked instanceof Answer.Picks p && !p.objectIds().contains("o1"), picked.toString());
    }

    @Test
    void aPingerWithATargetStaysHomeFromCombat() {
        Permanent pyro = Boards.creature("pyro", ME, 1, 1, PING);
        GameState state = at(Step.DECLARE_ATTACKERS, ME, List.of(), seat(ME, pyro),
                seat(OPP, tapped(Boards.creature("elf", OPP, 1, 1))));
        GamePrompt attack = GamePrompt.priority(1, "Select attackers", Map.of(),
                new GamePrompt.Combat(GamePrompt.Combat.ATTACKERS, List.of("pyro"), List.of(), null));
        assertEquals(new Answer.Confirm(true), brain.decide(state, attack, ctx));
    }

    // ---- builders ----

    private Answer priority(GameState state, Map<String, List<PlayableAction>> playable) {
        return brain.decide(state, GamePrompt.priority(1, "Play spells and abilities", playable), ctx);
    }

    /** XMage cuts the action text to 50 characters. */
    private static PlayableAction ability(String rule) {
        return new PlayableAction(PlayableAction.ABILITY, rule.length() > 50 ? rule.substring(0, 49) + "..." : rule);
    }

    private static Permanent forest(String id) {
        return Boards.land(id, ME, "Forest");
    }

    private static Permanent mountain(String id) {
        return Boards.land(id, ME, "Mountain");
    }

    private static Player seat(String id, Permanent... board) {
        return Boards.seat(id, 40, Boards.emptyPool(), List.of(board), List.of(), List.of());
    }

    private static GameState at(Step step, String active, List<Card> hand, Player me, Player... opps) {
        GameState base = Boards.state(hand, me, opps);
        Phase phase = switch (step) {
            case PRE_MAIN -> Phase.PRECOMBAT_MAIN;
            case POST_MAIN -> Phase.POSTCOMBAT_MAIN;
            case END_TURN -> Phase.END;
            default -> Phase.COMBAT;
        };
        return new GameState(base.gameId(), base.status(), base.rollbackTurnsAllowed(),
                new GameState.Turn(3, phase, step, active, ME), base.players(), base.stack(), base.combat(),
                base.revealed(), base.lookedAt(), base.me());
    }

    private static GameState withCombat(GameState s, CombatGroup... groups) {
        return new GameState(s.gameId(), s.status(), s.rollbackTurnsAllowed(), s.turn(), s.players(), s.stack(),
                List.of(groups), s.revealed(), s.lookedAt(), s.me());
    }

    private static Permanent tapped(Permanent p) {
        return new Permanent(p.id(), p.name(), p.set(), p.number(), p.manaCost(), p.manaValue(), p.types(),
                p.subtypes(), p.supertypes(), p.colors(), p.text(), p.power(), p.toughness(), p.loyalty(),
                p.defense(), p.counters(), p.token(), p.faceDown(), p.controllerId(), true, p.flipped(),
                p.transformed(), p.morph(), p.damage(), p.summoningSick(), p.attachments(), p.attachedTo(),
                p.copy(), p.commander());
    }

    private static Permanent attachedTo(Permanent p, String target) {
        return new Permanent(p.id(), p.name(), p.set(), p.number(), p.manaCost(), p.manaValue(), p.types(),
                p.subtypes(), p.supertypes(), p.colors(), p.text(), p.power(), p.toughness(), p.loyalty(),
                p.defense(), p.counters(), p.token(), p.faceDown(), p.controllerId(), p.tapped(), p.flipped(),
                p.transformed(), p.morph(), p.damage(), p.summoningSick(), p.attachments(), target,
                p.copy(), p.commander());
    }

    private static Permanent planeswalker(String id, int loyalty, String... text) {
        return new Permanent(id, id, "SET", "1", null, 4, List.of("PLANESWALKER"), List.of(),
                List.of(), List.of(), List.of(text), null, null, String.valueOf(loyalty), null,
                List.of(new Counter("loyalty", loyalty)), null, null, ME, false,
                null, null, null, null, null, null, null, null, null);
    }
}
