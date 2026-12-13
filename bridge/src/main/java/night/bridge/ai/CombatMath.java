package night.bridge.ai;

import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Player;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Keyword-aware combat arithmetic for the heuristic brain: who can block whom,
 * how a one-on-one fight ends (first/double strike, deathtouch, indestructible),
 * how much a block actually stops (trample), and how hard the table can hit back.
 *
 * <p>Keywords are read from the permanent's rules lines the way XMage prints them:
 * a line that is a keyword ("Flying"), a comma list of keywords ("Flying,
 * vigilance"), or a keyword plus reminder text. A sentence that only mentions a
 * keyword ("Creatures with flying can't block") doesn't count.
 */
final class CombatMath {

    private CombatMath() {
    }

    /** Commander damage that kills, from a single commander. */
    static final int COMMANDER_LETHAL = 21;

    enum Kw {
        FLYING, REACH, FIRST_STRIKE, DOUBLE_STRIKE, DEATHTOUCH, TRAMPLE, MENACE,
        VIGILANCE, LIFELINK, INDESTRUCTIBLE, UNBLOCKABLE, CANT_BLOCK, SHADOW, DEFENDER
    }

    /** A creature reduced to what combat cares about. */
    record Fighter(Permanent p, int power, int toughness, Set<Kw> kw) {
        String id() {
            return p.id();
        }

        boolean has(Kw k) {
            return kw.contains(k);
        }

        /** Damage this creature deals over a whole combat (double strike hits twice). */
        int totalDamage() {
            return Math.max(0, power) * (has(Kw.DOUBLE_STRIKE) ? 2 : 1);
        }

        boolean commander() {
            return Boolean.TRUE.equals(p.commander());
        }
    }

    static Fighter fighter(Permanent p) {
        int damage = p.damage() == null ? 0 : p.damage();
        return new Fighter(p, BrainSupport.pt(p.power()),
                BrainSupport.pt(p.toughness()) - damage, keywords(p.text()));
    }

    static List<Fighter> fighters(List<Permanent> ps) {
        List<Fighter> out = new ArrayList<>();
        for (Permanent p : ps) {
            out.add(fighter(p));
        }
        return out;
    }

    private static final Pattern TAGS = Pattern.compile("<[^>]*>");
    private static final Pattern REMINDER = Pattern.compile("\\([^)]*\\)");
    private static final Pattern UNBLOCKABLE_LINE =
            Pattern.compile("^[^.]*\\bcan't be blocked\\.?$");
    private static final Pattern CANT_BLOCK_LINE =
            Pattern.compile("^[^.]*\\bcan't block\\.?$");

    static Set<Kw> keywords(List<String> text) {
        Set<Kw> out = EnumSet.noneOf(Kw.class);
        if (text == null) {
            return out;
        }
        for (String raw : text) {
            if (raw == null) {
                continue;
            }
            String line = REMINDER.matcher(TAGS.matcher(raw).replaceAll("")).replaceAll("")
                    .trim().toLowerCase(Locale.ROOT);
            // "This creature can't be blocked." — not "target creature …" or "creatures …".
            if (!line.contains("target") && !line.contains("creatures")) {
                if (UNBLOCKABLE_LINE.matcher(line).matches()) {
                    out.add(Kw.UNBLOCKABLE);
                } else if (CANT_BLOCK_LINE.matcher(line).matches()) {
                    out.add(Kw.CANT_BLOCK);
                }
            }
            for (String token : line.split("[,;]")) {
                Kw k = keyword(token.trim());
                if (k != null) {
                    out.add(k);
                }
            }
        }
        return out;
    }

    private static Kw keyword(String token) {
        return switch (token.endsWith(".") ? token.substring(0, token.length() - 1) : token) {
            case "flying" -> Kw.FLYING;
            case "reach" -> Kw.REACH;
            case "first strike" -> Kw.FIRST_STRIKE;
            case "double strike" -> Kw.DOUBLE_STRIKE;
            case "deathtouch" -> Kw.DEATHTOUCH;
            case "trample" -> Kw.TRAMPLE;
            case "menace" -> Kw.MENACE;
            case "vigilance" -> Kw.VIGILANCE;
            case "lifelink" -> Kw.LIFELINK;
            case "indestructible" -> Kw.INDESTRUCTIBLE;
            case "shadow" -> Kw.SHADOW;
            case "defender" -> Kw.DEFENDER;
            default -> null;
        };
    }

    /** Whether {@code blocker} may legally block {@code attacker} on its own terms (menace aside). */
    static boolean canBlock(Fighter blocker, Fighter attacker) {
        if (blocker.has(Kw.CANT_BLOCK) || attacker.has(Kw.UNBLOCKABLE)) {
            return false;
        }
        if (attacker.has(Kw.SHADOW) != blocker.has(Kw.SHADOW)) {
            return false;
        }
        if (attacker.has(Kw.FLYING)) {
            return blocker.has(Kw.FLYING) || blocker.has(Kw.REACH);
        }
        return true;
    }

    /** How a one-on-one fight ends. */
    record Outcome(boolean attackerDies, boolean blockerDies) {
    }

    /**
     * Simulate {@code attacker} blocked by {@code blocker} alone, through the
     * first-strike and regular damage steps.
     */
    static Outcome duel(Fighter attacker, Fighter blocker) {
        int[] taken = {0, 0};                  // [attacker, blocker]
        boolean[] touched = {false, false};
        boolean aFirst = attacker.has(Kw.FIRST_STRIKE) || attacker.has(Kw.DOUBLE_STRIKE);
        boolean bFirst = blocker.has(Kw.FIRST_STRIKE) || blocker.has(Kw.DOUBLE_STRIKE);

        if (aFirst) {
            hit(attacker, 1, taken, touched);
        }
        if (bFirst) {
            hit(blocker, 0, taken, touched);
        }
        boolean aDead = dead(attacker, taken[0], touched[0]);
        boolean bDead = dead(blocker, taken[1], touched[1]);

        if (!aDead && !bDead && (!aFirst || attacker.has(Kw.DOUBLE_STRIKE))) {
            hit(attacker, 1, taken, touched);
        }
        if (!bDead && !aDead && (!bFirst || blocker.has(Kw.DOUBLE_STRIKE))) {
            hit(blocker, 0, taken, touched);
        }
        // Regular-step damage is simultaneous: recompute after both hit.
        return new Outcome(dead(attacker, taken[0], touched[0]), dead(blocker, taken[1], touched[1]));
    }

    private static void hit(Fighter source, int victim, int[] taken, boolean[] touched) {
        if (source.power() <= 0) {
            return;
        }
        taken[victim] += source.power();
        if (source.has(Kw.DEATHTOUCH)) {
            touched[victim] = true;
        }
    }

    private static boolean dead(Fighter f, int taken, boolean touched) {
        if (f.has(Kw.INDESTRUCTIBLE)) {
            return f.toughness() <= 0;
        }
        return f.toughness() <= 0 || taken >= f.toughness() || (touched && taken > 0);
    }

    /**
     * Damage that still reaches the player when {@code attacker} is blocked by
     * {@code blockers}: zero, unless it tramples past what they can soak.
     */
    static int throughWhenBlocked(Fighter attacker, List<Fighter> blockers) {
        if (!attacker.has(Kw.TRAMPLE)) {
            return 0;
        }
        int soak = 0;
        for (Fighter b : blockers) {
            soak += attacker.has(Kw.DEATHTOUCH) ? 1 : Math.max(0, b.toughness());
        }
        return Math.max(0, attacker.totalDamage() - soak);
    }

    /** A gang block's result: does the attacker die, and what does it take with it. */
    record Gang(boolean attackerDies, int lostValue) {
    }

    /**
     * Two or more blockers on one attacker. The attacker dies to their combined
     * damage (or any deathtouch); it spends its own damage killing the most
     * valuable blockers it can — the worst case for the defender.
     */
    static Gang gang(Fighter attacker, List<Fighter> blockers) {
        int dealt = 0;
        boolean touched = false;
        for (Fighter b : blockers) {
            if (b.power() > 0) {
                dealt += b.totalDamage();
                touched |= b.has(Kw.DEATHTOUCH);
            }
        }
        boolean attackerDies = dead(attacker, dealt, touched);

        List<Fighter> byValue = new ArrayList<>(blockers);
        byValue.sort((x, y) -> value(y) - value(x));
        int budget = attacker.totalDamage();
        int lost = 0;
        for (Fighter b : byValue) {
            int need = b.has(Kw.INDESTRUCTIBLE) ? Integer.MAX_VALUE
                    : attacker.has(Kw.DEATHTOUCH) ? 1 : Math.max(1, b.toughness());
            if (need <= budget) {
                budget -= need;
                lost += value(b);
            }
        }
        return new Gang(attackerDies, lost);
    }

    static int value(Fighter f) {
        return Targeting.value(f.p());
    }

    /** Commander damage {@code victim} has already taken from {@code commanderId}. */
    static int commanderDamageTaken(Player victim, String commanderId) {
        if (victim == null || victim.commanderDamage() == null) {
            return 0;
        }
        for (Player.CommanderDamage cd : victim.commanderDamage()) {
            if (commanderId.equals(cd.fromCommanderId())) {
                return cd.amount();
            }
        }
        return 0;
    }

    /** Whether this hit alone kills {@code victim} through commander damage. */
    static boolean commanderLethal(Fighter attacker, Player victim, int damage) {
        return attacker.commander() && damage > 0
                && commanderDamageTaken(victim, attacker.id()) + damage >= COMMANDER_LETHAL;
    }

    /**
     * Damage that gets through if {@code attackers} all swing at a player whose
     * {@code blockers} each stop one attacker, assigned to stop the most damage.
     * Menace attackers need two blockers. A conservative estimate (no gang blocks
     * for kills, no tricks), used both to look for lethal and to fear a crack-back.
     */
    static int damageThrough(List<Fighter> attackers, List<Fighter> blockers) {
        List<Fighter> sorted = new ArrayList<>(attackers);
        sorted.sort((x, y) -> y.totalDamage() - x.totalDamage());
        List<Fighter> free = new ArrayList<>(blockers);
        int through = 0;
        for (Fighter a : sorted) {
            if (a.power() <= 0) {
                continue;
            }
            List<Fighter> able = new ArrayList<>();
            for (Fighter b : free) {
                if (canBlock(b, a)) {
                    able.add(b);
                }
            }
            int need = a.has(Kw.MENACE) ? 2 : 1;
            if (able.size() < need) {
                through += a.totalDamage();
                continue;
            }
            // Spend the toughest able blockers (they soak trample best).
            able.sort((x, y) -> y.toughness() - x.toughness());
            List<Fighter> used = able.subList(0, need);
            through += throughWhenBlocked(a, used);
            free.removeAll(new ArrayList<>(used));
        }
        return through;
    }

    /** A living, still-seated player. */
    static boolean alive(Player p) {
        Player.Flags f = p.flags();
        return f == null || (!Boolean.TRUE.equals(f.dead()) && !Boolean.TRUE.equals(f.left()));
    }

    /** Creatures on {@code p}'s board that could attack next turn (all of them untap). */
    static List<Fighter> potentialAttackers(Player p) {
        List<Fighter> out = new ArrayList<>();
        if (p.battlefield() == null) {
            return out;
        }
        for (Permanent perm : p.battlefield()) {
            if (BrainSupport.isType(perm.types(), "CREATURE")) {
                Fighter f = fighter(perm);
                if (!f.has(Kw.DEFENDER) && f.power() > 0) {
                    out.add(f);
                }
            }
        }
        return out;
    }

    /** {@code p}'s untapped creatures that are able to block at all. */
    static List<Fighter> potentialBlockers(Player p) {
        List<Fighter> out = new ArrayList<>();
        for (Permanent perm : BrainSupport.untappedCreatures(p)) {
            Fighter f = fighter(perm);
            if (!f.has(Kw.CANT_BLOCK)) {
                out.add(f);
            }
        }
        return out;
    }
}
