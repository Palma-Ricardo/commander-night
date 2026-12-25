package night.bridge.ai;

import night.bridge.ai.CombatMath.Fighter;
import night.bridge.ai.CombatMath.Kw;
import night.bridge.ai.CombatMath.Outcome;
import night.bridge.proto.state.CombatGroup;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Player;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Whole-combat planning for the heuristic brain. XMage takes declarations one at
 * a time, so each round trip re-plans from the current snapshot and the brain
 * declares the first planned piece not yet declared. Plans are deterministic in
 * the snapshot, so they stay stable as declarations land.
 *
 * <p><b>Attacks</b>: if the pool can kill an opponent (damage past their blockers,
 * or an unblockable commander finishing 21), everything swings at them. Otherwise
 * each creature attacks the weakest opponent it can hit safely — one whose
 * blockers can't eat it for free or trade it for something cheaper. Then attackers
 * are held back until no single opponent's crack-back is lethal.
 *
 * A creature with a {T} removal ability and a target for it stays home.
 *
 * <p><b>Blocks</b>: facing lethal, block to prevent the most damage first. Else
 * prefer kill-and-survive, then a gang block that kills for less than it loses,
 * then an even-or-better trade (any trade when life is getting low), then a free
 * wall. Chumps only against lethal.
 */
final class CombatPlanner {

    private static final Logger log = LoggerFactory.getLogger(CombatPlanner.class);

    /** Below this life after the hit, trade blockers regardless of value. */
    private static final int ENDANGERED_LIFE = 10;

    private CombatPlanner() {
    }

    // ---------------------------------------------------------------- attacks

    /**
     * Attacker → defender for this combat, in declaration order. Already-declared
     * attackers are kept (their defender is null: it's already been chosen).
     */
    static Map<String, String> planAttacks(GameState state, List<String> candidates, List<String> declared) {
        Map<String, String> plan = new LinkedHashMap<>();
        Player me = BrainSupport.me(state);
        if (me == null) {
            return plan;
        }
        List<Player> opps = new ArrayList<>();
        for (Player p : BrainSupport.opponents(state)) {
            if (CombatMath.alive(p)) {
                opps.add(p);
            }
        }
        opps.sort(Comparator.comparingInt(Player::life)
                .thenComparingInt(p -> BrainSupport.untappedCreatures(p).size()));

        List<Fighter> pool = new ArrayList<>();
        for (String id : declared) {
            plan.put(id, null);
            Permanent p = BrainSupport.myPermanent(state, id);
            if (p != null) {
                pool.add(CombatMath.fighter(p));
            }
        }
        List<Fighter> fresh = new ArrayList<>();
        for (String id : candidates) {
            if (declared.contains(id)) {
                continue;
            }
            Permanent p = BrainSupport.myPermanent(state, id);
            if (p == null) {
                // Can't evaluate it: swing at the weakest (games must end).
                plan.put(id, opps.isEmpty() ? null : opps.getFirst().id());
                continue;
            }
            Fighter f = CombatMath.fighter(p);
            if (f.power() > 0 && !Abilities.tapsForRemoval(state, p)) {
                pool.add(f);
                fresh.add(f);
            }
        }
        if (opps.isEmpty()) {
            return plan;
        }

        Player lethalTarget = null;
        for (Player opp : opps) {
            if (lethal(pool, opp)) {
                lethalTarget = opp;
                break;
            }
        }
        if (lethalTarget != null) {
            log.debug("attack plan: lethal on {} (life {})", lethalTarget.id(), lethalTarget.life());
            for (Fighter f : fresh) {
                plan.put(f.id(), lethalTarget.id());
            }
            return plan;                     // a kill is worth the crack-back
        }

        for (Fighter f : fresh) {
            for (Player opp : opps) {
                if (safeAttack(f, CombatMath.potentialBlockers(opp))) {
                    plan.put(f.id(), opp.id());
                    break;
                }
            }
        }
        holdBack(state, me, opps, plan, declared);
        return plan;
    }

    /** Whether swinging {@code pool} at {@code opp} kills them this combat. */
    static boolean lethal(List<Fighter> pool, Player opp) {
        List<Fighter> blockers = CombatMath.potentialBlockers(opp);
        if (CombatMath.damageThrough(pool, blockers) >= opp.life()) {
            return true;
        }
        for (Fighter f : pool) {
            if (CombatMath.commanderLethal(f, opp, f.totalDamage()) && unblockable(f, blockers)) {
                return true;
            }
        }
        return false;
    }

    private static boolean unblockable(Fighter attacker, List<Fighter> blockers) {
        int able = 0;
        for (Fighter b : blockers) {
            if (CombatMath.canBlock(b, attacker)) {
                able++;
            }
        }
        return able < (attacker.has(Kw.MENACE) ? 2 : 1);
    }

    /**
     * An attack is unsafe when some blocker kills the attacker and either lives
     * or is worth less than it (an opponent takes that block every time). Menace
     * attackers are judged against the best pair of blockers instead.
     */
    static boolean safeAttack(Fighter attacker, List<Fighter> blockers) {
        if (attacker.power() <= 0) {
            return false;
        }
        List<Fighter> able = new ArrayList<>();
        for (Fighter b : blockers) {
            if (CombatMath.canBlock(b, attacker)) {
                able.add(b);
            }
        }
        if (attacker.has(Kw.MENACE)) {
            if (able.size() < 2) {
                return true;
            }
            able.sort((x, y) -> (y.power() + y.toughness()) - (x.power() + x.toughness()));
            CombatMath.Gang g = CombatMath.gang(attacker, able.subList(0, 2));
            return !(g.attackerDies() && g.lostValue() < CombatMath.value(attacker));
        }
        for (Fighter b : able) {
            Outcome o = CombatMath.duel(attacker, b);
            if (o.attackerDies() && (!o.blockerDies() || CombatMath.value(b) < CombatMath.value(attacker))) {
                return false;
            }
        }
        return true;
    }

    /**
     * Drop planned (undeclared, non-vigilant) attackers until no single opponent
     * could swing back for lethal past the creatures I keep home. Each step keeps
     * back whichever attacker cuts the worst crack-back most (ties: the weakest).
     */
    private static void holdBack(GameState state, Player me, List<Player> opps,
                                 Map<String, String> plan, List<String> declared) {
        while (true) {
            int worst = worstCrackBack(state, me, opps, plan);
            if (worst < me.life()) {
                return;
            }
            String keep = null;
            int keepWorst = worst;
            int keepPower = Integer.MAX_VALUE;
            for (Map.Entry<String, String> e : plan.entrySet()) {
                String id = e.getKey();
                if (declared.contains(id) || e.getValue() == null) {
                    continue;
                }
                Permanent p = BrainSupport.myPermanent(state, id);
                if (p == null) {
                    continue;
                }
                Fighter f = CombatMath.fighter(p);
                if (f.has(Kw.VIGILANCE) || f.has(Kw.CANT_BLOCK)) {
                    continue;                // staying home wouldn't help defend
                }
                Map<String, String> without = new LinkedHashMap<>(plan);
                without.remove(id);
                int w = worstCrackBack(state, me, opps, without);
                if (w < keepWorst || (w == keepWorst && keep != null && f.power() < keepPower)) {
                    keep = id;
                    keepWorst = w;
                    keepPower = f.power();
                }
            }
            if (keep == null) {
                return;                      // nothing left that helps — swing anyway
            }
            log.debug("attack plan: holding {} back (crack-back {} vs life {})", keep, worst, me.life());
            plan.remove(keep);
        }
    }

    /** The most damage any one opponent could push through my defenders next turn. */
    static int worstCrackBack(GameState state, Player me, List<Player> opps, Map<String, String> plan) {
        List<Fighter> defenders = new ArrayList<>();
        for (Permanent p : BrainSupport.untappedCreatures(me)) {
            Fighter f = CombatMath.fighter(p);
            if (f.has(Kw.CANT_BLOCK)) {
                continue;
            }
            if (plan.containsKey(p.id()) && !f.has(Kw.VIGILANCE)) {
                continue;                    // tapped by attacking
            }
            defenders.add(f);
        }
        int worst = 0;
        for (Player opp : opps) {
            worst = Math.max(worst, CombatMath.damageThrough(CombatMath.potentialAttackers(opp), defenders));
        }
        return worst;
    }

    // ----------------------------------------------------------------- blocks

    /** One block to declare: {@code blockers} (one, or two for a gang) on one attacker. */
    record BlockPlan(String attackerId, List<String> blockerIds, String why) {
    }

    /**
     * The best block to declare now, or null to take what's left. {@code illegal}
     * maps an attacker's id to the blocker counts XMage already refused for it.
     */
    static BlockPlan planBlock(GameState state, List<String> candidates, List<String> declared,
                               Map<String, Set<Integer>> illegal) {
        Player me = BrainSupport.me(state);
        if (me == null) {
            return null;
        }
        List<Fighter> attackers = unblockedAttackersOnMe(state, me.id());
        if (attackers.isEmpty()) {
            return null;
        }
        List<Fighter> blockers = new ArrayList<>();
        for (String id : candidates) {
            if (declared.contains(id)) {
                continue;
            }
            Permanent p = BrainSupport.myPermanent(state, id);
            if (p != null) {
                blockers.add(CombatMath.fighter(p));
            }
        }
        if (blockers.isEmpty()) {
            return null;
        }

        int incoming = 0;
        boolean commanderKill = false;
        for (Fighter a : attackers) {
            incoming += a.totalDamage();
            commanderKill |= CombatMath.commanderLethal(a, me, a.totalDamage());
        }
        boolean lethal = incoming >= me.life() || commanderKill;
        boolean endangered = me.life() - incoming < ENDANGERED_LIFE;

        List<Option> options = new ArrayList<>();
        for (Fighter a : attackers) {
            boolean mustStop = CombatMath.commanderLethal(a, me, a.totalDamage());
            Set<Integer> refused = illegal.getOrDefault(a.id(), Set.of());
            if (!a.has(Kw.MENACE) && !refused.contains(1)) {
                for (Fighter b : blockers) {
                    if (CombatMath.canBlock(b, a)) {
                        options.add(single(a, b, lethal, mustStop, endangered));
                    }
                }
            }
            for (int i = 0; i < blockers.size() && !refused.contains(2); i++) {
                for (int j = i + 1; j < blockers.size(); j++) {
                    Fighter b1 = blockers.get(i);
                    Fighter b2 = blockers.get(j);
                    if (CombatMath.canBlock(b1, a) && CombatMath.canBlock(b2, a)) {
                        options.add(pair(a, b1, b2, lethal, mustStop, endangered));
                    }
                }
            }
        }
        options.removeIf(o -> o.tier <= 0);
        if (options.isEmpty()) {
            return null;
        }
        Comparator<Option> order = lethal
                ? Comparator.<Option>comparingInt(o -> -o.mustStop)
                        .thenComparingInt(o -> -o.prevented)
                        .thenComparingInt(o -> -o.tier)
                        .thenComparingInt(o -> o.cost)
                : Comparator.<Option>comparingInt(o -> -o.tier)
                        .thenComparingInt(o -> -o.prevented)
                        .thenComparingInt(o -> o.cost);
        options.sort(order);
        Option best = options.getFirst();
        return new BlockPlan(best.attacker.id(),
                best.blockers.stream().map(Fighter::id).toList(), best.why);
    }

    private static final int PROFIT = 5;
    private static final int GANG_KILL = 4;
    private static final int TRADE = 3;
    private static final int WALL = 2;
    private static final int CHUMP = 1;

    /** A candidate block; tier 0 = not worth doing. Cost = value put at risk. */
    private record Option(Fighter attacker, List<Fighter> blockers, int tier, int prevented,
                          int cost, int mustStop, String why) {
    }

    private static Option single(Fighter a, Fighter b, boolean lethal, boolean mustStop, boolean endangered) {
        Outcome o = CombatMath.duel(a, b);
        int prevented = a.totalDamage() - CombatMath.throughWhenBlocked(a, List.of(b));
        int vb = CombatMath.value(b);
        int tier;
        String why;
        if (o.attackerDies() && !o.blockerDies()) {
            tier = PROFIT;
            why = "kills and survives";
        } else if (o.attackerDies()) {
            boolean worth = CombatMath.value(a) >= vb || endangered || lethal || mustStop;
            tier = worth ? TRADE : 0;
            why = "trade";
        } else if (!o.blockerDies()) {
            tier = prevented > 0 ? WALL : 0;
            why = "wall";
        } else {
            tier = (lethal || mustStop) && prevented > 0 ? CHUMP : 0;
            why = "chump";
        }
        int cost = o.blockerDies() ? vb : 0;
        return new Option(a, List.of(b), tier, prevented, cost, mustStop && prevented > 0 ? 1 : 0, why);
    }

    private static Option pair(Fighter a, Fighter b1, Fighter b2, boolean lethal, boolean mustStop,
                               boolean endangered) {
        List<Fighter> both = List.of(b1, b2);
        CombatMath.Gang g = CombatMath.gang(a, both);
        int prevented = a.totalDamage() - CombatMath.throughWhenBlocked(a, both);
        int va = CombatMath.value(a);
        int tier;
        String why;
        if (g.attackerDies() && g.lostValue() < va) {
            tier = GANG_KILL;
            why = "gang kill";
        } else if (g.attackerDies()) {
            tier = endangered || lethal || mustStop ? TRADE - 1 : 0;   // below a clean 1-for-1
            why = "gang trade";
        } else if (g.lostValue() == 0) {
            // A pair only walls when a single blocker can't (menace); otherwise it wastes a body.
            tier = a.has(Kw.MENACE) && prevented > 0 ? WALL : 0;
            why = "gang wall";
        } else {
            tier = (lethal || mustStop) && a.has(Kw.MENACE) && prevented > 0 ? CHUMP : 0;
            why = "gang chump";
        }
        return new Option(a, both, tier, prevented, g.lostValue(), mustStop && prevented > 0 ? 1 : 0, why);
    }

    /** Attackers in groups I defend that nobody has blocked yet. */
    static List<Fighter> unblockedAttackersOnMe(GameState state, String meId) {
        List<Fighter> out = new ArrayList<>();
        if (state.combat() == null) {
            return out;
        }
        for (CombatGroup group : state.combat()) {
            if (!meId.equals(group.defenderId()) || group.attackerIds() == null) {
                continue;
            }
            if (group.blockerIds() != null && !group.blockerIds().isEmpty()) {
                continue;
            }
            for (String attackerId : group.attackerIds()) {
                Permanent attacker = BrainSupport.findPermanent(state, attackerId);
                if (attacker != null) {
                    out.add(CombatMath.fighter(attacker));
                }
            }
        }
        return out;
    }
}
