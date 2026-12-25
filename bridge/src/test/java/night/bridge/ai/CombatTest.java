package night.bridge.ai;

import night.bridge.ai.CombatMath.Kw;
import night.bridge.proto.Answer;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.GamePrompt.Combat;
import night.bridge.proto.state.CombatGroup;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Phase;
import night.bridge.proto.state.Player;
import night.bridge.proto.state.Step;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Keyword-aware combat: {@link CombatMath} fights and {@link CombatPlanner} plans, through the brain. */
class CombatTest {

    private static final String ME = "p1";
    private static final String OPP = "p2";

    private final HeuristicBrain brain = new HeuristicBrain();
    private final BrainContext ctx = new BrainContext();

    // ---- keywords ----

    @Test
    void readsKeywordLinesNotSentencesThatMentionThem() {
        assertEquals(EnumSet.of(Kw.FLYING, Kw.VIGILANCE), CombatMath.keywords(List.of("Flying, vigilance")));
        assertEquals(EnumSet.of(Kw.TRAMPLE),
                CombatMath.keywords(List.of("Trample <i>(This creature can deal excess combat damage.)</i>")));
        assertEquals(EnumSet.noneOf(Kw.class), CombatMath.keywords(List.of("Creatures with flying can't block.")));
        assertEquals(EnumSet.of(Kw.UNBLOCKABLE), CombatMath.keywords(List.of("Slither Blade can't be blocked.")));
        assertEquals(EnumSet.noneOf(Kw.class),
                CombatMath.keywords(List.of("Target creature can't be blocked this turn.")));
    }

    // ---- fights ----

    @Test
    void firstStrikeKillsBeforeTheBlockerHitsBack() {
        var o = CombatMath.duel(f(cr("a", ME, 2, 2, "First strike")), f(cr("b", OPP, 2, 2)));
        assertFalse(o.attackerDies());
        assertTrue(o.blockerDies());
    }

    @Test
    void doubleStrikeHitsTwiceButTakesTheRegularStepBack() {
        var o = CombatMath.duel(f(cr("a", ME, 2, 2, "Double strike")), f(cr("b", OPP, 3, 3)));
        assertTrue(o.attackerDies());
        assertTrue(o.blockerDies());
    }

    @Test
    void deathtouchAndIndestructible() {
        var dt = CombatMath.duel(f(cr("a", ME, 5, 5)), f(cr("b", OPP, 1, 1, "Deathtouch")));
        assertTrue(dt.attackerDies());
        var ind = CombatMath.duel(f(cr("a", ME, 2, 2, "Indestructible")), f(cr("b", OPP, 5, 5)));
        assertFalse(ind.attackerDies());
    }

    // ---- attacks ----

    @Test
    void swingsAtTheOpponentWhoseBlockersCantStopIt() {
        // A has a 5/5 that eats my 3/3; B is open. Attack B, not hold back.
        GameState state = table(seat(ME, 40, cr("a1", ME, 3, 3)),
                seat("A", 10, cr("w", "A", 5, 5)), seat("B", 30));
        assertEquals(new Answer.Pick("a1"), brain.decide(state, attack(List.of("a1"), List.of()), ctx));
        assertEquals(new Answer.Pick("B"), brain.decide(state, defender("A", "B"), ctx));
    }

    @Test
    void alphaStrikesWhenThePoolIsLethal() {
        // 3 × 3/3 into one 4/4 at 4 life: one gets blocked, 6 gets through.
        GameState state = table(seat(ME, 40, cr("x", ME, 3, 3), cr("y", ME, 3, 3), cr("z", ME, 3, 3)),
                seat(OPP, 4, cr("w", OPP, 4, 4)));
        List<String> cands = List.of("x", "y", "z");
        assertEquals(new Answer.Pick("x"), brain.decide(state, attack(cands, List.of()), ctx));
        assertEquals(new Answer.Pick("y"), brain.decide(state, attack(cands, List.of("x")), ctx));
        assertEquals(new Answer.Pick("z"), brain.decide(state, attack(cands, List.of("x", "y")), ctx));
    }

    @Test
    void holdsBackTheBlockerItNeedsToSurviveTheCrackBack() {
        // I'm at 5; their tapped 6/6 can't block now but swings back next turn.
        GameState state = table(seat(ME, 5, cr("a1", ME, 2, 2)), seat(OPP, 40, tapped(cr("big", OPP, 6, 6))));
        assertEquals(new Answer.Confirm(true), brain.decide(state, attack(List.of("a1"), List.of()), ctx));
    }

    @Test
    void vigilanceAttacksAndStillDefends() {
        GameState state = table(seat(ME, 5, cr("a1", ME, 2, 2, "Vigilance")),
                seat(OPP, 40, tapped(cr("big", OPP, 6, 6))));
        assertEquals(new Answer.Pick("a1"), brain.decide(state, attack(List.of("a1"), List.of()), ctx));
    }

    @Test
    void commanderDoesNotTradeWithACheaperCreature() {
        GameState state = table(seat(ME, 40, commander(cr("cmd", ME, 3, 3))), seat(OPP, 40, cr("b", OPP, 3, 3)));
        assertEquals(new Answer.Confirm(true), brain.decide(state, attack(List.of("cmd"), List.of()), ctx));
    }

    @Test
    void unblockableCommanderDamageIsLethal() {
        // 18 commander damage taken, my flying commander has 3 power, no flyers across: swing everything.
        Player opp = withCommanderDamage(seat(OPP, 40, cr("w", OPP, 5, 5)), "cmd", 18);
        GameState state = table(seat(ME, 40, commander(cr("cmd", ME, 3, 3, "Flying")), cr("g", ME, 1, 1)), opp);
        List<String> cands = List.of("cmd", "g");
        assertEquals(new Answer.Pick("g"), brain.decide(state, attack(cands, List.of("cmd")), ctx));
    }

    // ---- blocks ----

    @Test
    void facingLethalBlocksWhereItStopsTheMostDamage() {
        // At 5: a 6/6 trampler and a 5/5. Chumping the trampler stops 1; the 5/5 stops 5.
        GameState state = blocks(5, List.of(cr("b1", ME, 1, 1)),
                List.of(cr("t", OPP, 6, 6, "Trample"), cr("n", OPP, 5, 5)));
        assertEquals(new Answer.Pick("b1"), brain.decide(state, block(List.of("b1"), List.of()), ctx));
        assertEquals(new Answer.Pick("n"), brain.decide(state, attackerToBlock("t", "n"), ctx));
    }

    @Test
    void doesNotBlockMenaceAlone() {
        GameState state = blocks(20, List.of(cr("b1", ME, 4, 4)), List.of(cr("m", OPP, 3, 3, "Menace")));
        assertEquals(new Answer.Confirm(true), brain.decide(state, block(List.of("b1"), List.of()), ctx));
    }

    @Test
    void gangBlocksABigAttackerWithTwo() {
        // 5/5 (value 12) into two 3/3s (value 8 each): it kills one, they kill it.
        GameState state = blocks(20, List.of(cr("b1", ME, 3, 3), cr("b2", ME, 3, 3)),
                List.of(cr("big", OPP, 5, 5)));
        List<String> cands = List.of("b1", "b2");
        assertEquals(new Answer.Pick("b1"), brain.decide(state, block(cands, List.of()), ctx));
        assertEquals(new Answer.Pick("b2"), brain.decide(state, block(cands, List.of("b1")), ctx));
    }

    @Test
    void doesNotRepeatAGangBlockXmageRefused() {
        // "big" can't be blocked by more than one creature, and nothing on it says so.
        List<Permanent> mine = List.of(cr("b1", ME, 3, 3), cr("b2", ME, 3, 3));
        GameState open = blocks(20, mine, List.of(cr("big", OPP, 5, 5)));
        List<String> cands = List.of("b1", "b2");
        assertEquals(new Answer.Pick("b1"), brain.decide(open, block(cands, List.of()), ctx));
        assertEquals(new Answer.Pick("b2"),
                brain.decide(blockedBy(open, "b1"), block(cands, List.of("b1")), ctx));
        assertEquals(new Answer.Confirm(true),
                brain.decide(blockedBy(open, "b1", "b2"), block(cands, cands), ctx));

        // refused: both blockers are free again, and one alone isn't worth losing
        assertEquals(new Answer.Confirm(true), brain.decide(open, block(cands, List.of()), ctx));

        // a later combat starts clean
        brain.decide(open, GamePrompt.priority(1, "Priority", Map.of(), null), ctx);
        assertEquals(new Answer.Pick("b1"), brain.decide(open, block(cands, List.of()), ctx));
    }

    @Test
    void stopsBlockingAnAttackerWhoseBlocksKeepBeingRefused() {
        GameState open = blocks(20, List.of(cr("wall", ME, 1, 5)), List.of(cr("a", OPP, 3, 3)));
        List<String> cands = List.of("wall");
        assertEquals(new Answer.Pick("wall"), brain.decide(open, block(cands, List.of()), ctx));
        assertEquals(new Answer.Confirm(true),
                brain.decide(blockedBy(open, "wall"), block(cands, cands), ctx));
        assertEquals(new Answer.Confirm(true), brain.decide(open, block(cands, List.of()), ctx));
    }

    @Test
    void wallsWithACreatureThatSurvives() {
        GameState state = blocks(20, List.of(cr("wall", ME, 1, 5)), List.of(cr("a", OPP, 3, 3)));
        assertEquals(new Answer.Pick("wall"), brain.decide(state, block(List.of("wall"), List.of()), ctx));
    }

    @Test
    void firstStrikeBlockerKillsAndSurvives() {
        GameState state = blocks(20, List.of(cr("fs", ME, 2, 2, "First strike")), List.of(cr("a", OPP, 3, 2)));
        assertEquals(new Answer.Pick("fs"), brain.decide(state, block(List.of("fs"), List.of()), ctx));
    }

    @Test
    void chumpsAnAttackingCommanderAboutToDeal21() {
        GameState state = blocks(40, List.of(cr("b1", ME, 1, 1)), List.of(commander(cr("cmd", OPP, 3, 3))));
        state = withMe(state, withCommanderDamage(state.players().getFirst(), "cmd", 19));
        assertEquals(new Answer.Pick("b1"), brain.decide(state, block(List.of("b1"), List.of()), ctx));
    }

    // ---- builders ----

    private static CombatMath.Fighter f(Permanent p) {
        return CombatMath.fighter(p);
    }

    private static Permanent cr(String id, String controller, int power, int toughness, String... text) {
        return Boards.creature(id, controller, power, toughness, text);
    }

    private static Permanent tapped(Permanent p) {
        return new Permanent(p.id(), p.name(), p.set(), p.number(), p.manaCost(), p.manaValue(), p.types(),
                p.subtypes(), p.supertypes(), p.colors(), p.text(), p.power(), p.toughness(), p.loyalty(),
                p.defense(), p.counters(), p.token(), p.faceDown(), p.controllerId(), true, p.flipped(),
                p.transformed(), p.morph(), p.damage(), p.summoningSick(), p.attachments(), p.attachedTo(),
                p.copy(), p.commander());
    }

    private static Permanent commander(Permanent p) {
        return new Permanent(p.id(), p.name(), p.set(), p.number(), p.manaCost(), p.manaValue(), p.types(),
                p.subtypes(), p.supertypes(), p.colors(), p.text(), p.power(), p.toughness(), p.loyalty(),
                p.defense(), p.counters(), p.token(), p.faceDown(), p.controllerId(), p.tapped(), p.flipped(),
                p.transformed(), p.morph(), p.damage(), p.summoningSick(), p.attachments(), p.attachedTo(),
                p.copy(), true);
    }

    private static Player seat(String id, int life, Permanent... board) {
        return Boards.seat(id, life, Boards.emptyPool(), List.of(board), List.of(), List.of());
    }

    private static Player withCommanderDamage(Player p, String commanderId, int amount) {
        return new Player(p.id(), p.name(), p.human(), p.life(), p.counters(), p.manaPool(), p.librarySize(),
                p.handSize(), p.battlefield(), p.graveyard(), p.exile(), p.commandZone(),
                List.of(new Player.CommanderDamage(commanderId, amount)), p.flags(), p.timer(), p.topCard());
    }

    private static GameState table(Player me, Player... opps) {
        List<Player> players = new ArrayList<>();
        players.add(me);
        players.addAll(List.of(opps));
        return new GameState("g", GameState.Status.ACTIVE, true,
                new GameState.Turn(5, Phase.COMBAT, Step.DECLARE_ATTACKERS, ME, ME),
                players, List.of(), null, null, null, new GameState.Me(ME, List.of(), null));
    }

    private static GameState blocks(int myLife, List<Permanent> mine, List<Permanent> attackers) {
        Player me = Boards.seat(ME, myLife, Boards.emptyPool(), mine, List.of(), List.of());
        Player opp = Boards.seat(OPP, 40, Boards.emptyPool(), attackers, List.of(), List.of());
        List<CombatGroup> combat = new ArrayList<>();
        for (Permanent a : attackers) {
            combat.add(new CombatGroup(List.of(a.id()), ME, List.of(), false));
        }
        return new GameState("g", GameState.Status.ACTIVE, true,
                new GameState.Turn(5, Phase.COMBAT, Step.DECLARE_BLOCKERS, OPP, ME),
                List.of(me, opp), List.of(), combat, null, null, new GameState.Me(ME, List.of(), null));
    }

    /** {@code s} with these creatures blocking its only attacker. */
    private static GameState blockedBy(GameState s, String... blockerIds) {
        CombatGroup g = s.combat().getFirst();
        return new GameState(s.gameId(), s.status(), s.rollbackTurnsAllowed(), s.turn(), s.players(), s.stack(),
                List.of(new CombatGroup(g.attackerIds(), g.defenderId(), List.of(blockerIds), true)),
                s.revealed(), s.lookedAt(), s.me());
    }

    private static GameState withMe(GameState s, Player me) {
        List<Player> players = new ArrayList<>(s.players());
        players.set(0, me);
        return new GameState(s.gameId(), s.status(), s.rollbackTurnsAllowed(), s.turn(), players, s.stack(), s.combat(),
                s.revealed(), s.lookedAt(), s.me());
    }

    private static GamePrompt attack(List<String> candidates, List<String> declared) {
        return GamePrompt.priority(1, "Declare attackers", Map.of(),
                new Combat(Combat.ATTACKERS, candidates, declared, null));
    }

    private static GamePrompt block(List<String> candidates, List<String> declared) {
        return GamePrompt.priority(1, "Select blockers", Map.of(),
                new Combat(Combat.BLOCKERS, candidates, declared, null));
    }

    private static GamePrompt defender(String... ids) {
        return GamePrompt.chooseTargets(1, "Select a player, planeswalker, or battle to attack",
                List.of(ids), 1, 1, true, null, null, List.of());
    }

    private static GamePrompt attackerToBlock(String... ids) {
        return GamePrompt.chooseTargets(1, "Select attacker to block", List.of(ids),
                0, 1, false, null, null, List.of());
    }
}
