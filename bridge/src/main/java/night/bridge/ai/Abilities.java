package night.bridge.ai;

import night.bridge.proto.GamePrompt.PlayableAction;
import night.bridge.proto.state.CombatGroup;
import night.bridge.proto.state.Counter;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Player;
import night.bridge.proto.state.Step;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Activated abilities for the heuristic brain: which of my permanents' abilities
 * are worth using now. XMage offers an ability as a playable action whose text is
 * the rule cut to 50 characters, so the full rule is looked up on the permanent.
 *
 * <p>An ability is used only when it falls in a kind we understand, at a time that
 * suits that kind, with a cost we're willing to pay:
 * <ul>
 *   <li><b>fetch</b> (sacrifice to search for a land) and <b>loyalty</b> abilities
 *       cost no mana and go first, ahead of spells;</li>
 *   <li><b>removal</b> (a harmful targeted effect with an opposing target) any time;</li>
 *   <li><b>equip</b> onto a creature in my main phase;</li>
 *   <li><b>draw</b>, <b>tokens</b> and small <b>utility</b> (counters, scry, life)
 *       with mana left after my combat, or on an opponent's turn;</li>
 *   <li><b>pump</b> on the source itself, only while it's in combat.</li>
 * </ul>
 * Costs that sacrifice another permanent, discard, pay X, or pay life below 10 are
 * refused, as is sacrificing a creature source. Each ability is used at most once
 * per turn, which also bounds repeatable ones (firebreathing) and failed activations.
 */
final class Abilities {

    private static final Logger log = LoggerFactory.getLogger(Abilities.class);

    private Abilities() {
    }

    enum Kind { FETCH, LOYALTY, REMOVAL, EQUIP, DRAW, TOKEN, UTILITY, PUMP }

    /** A chosen activation: which object, the action text XMage showed, and its full rule. */
    record Plan(String objectId, String actionText, String rule, Kind kind, int score) {
        /** Costs no mana, so it shouldn't wait behind spells. */
        boolean free() {
            return kind == Kind.FETCH || kind == Kind.LOYALTY;
        }
    }

    private static final Pattern TAGS = Pattern.compile("<[^>]*>");
    private static final Pattern REMINDER = Pattern.compile("\\([^)]*\\)");
    private static final Pattern LOYALTY_COST = Pattern.compile("^([+\\-−]?)(\\d+|X):\\s");
    private static final Pattern SYMBOL = Pattern.compile("\\{([^{}]+)\\}");
    private static final Pattern PAY_LIFE = Pattern.compile("pay (\\d+) life");
    private static final Pattern SAC_OTHER =
            Pattern.compile("sacrifice (a|an|another|two|three|x|\\d+) ");
    private static final Pattern PUMP = Pattern.compile("gets [+\\-−]\\d+/[+\\-−]\\d+ until end of turn");

    /** The best ability to activate now, or null. */
    static Plan best(GameState state, Map<String, List<PlayableAction>> playable, BrainContext ctx) {
        Player me = BrainSupport.me(state);
        if (me == null || state.turn() == null) {
            return null;
        }
        Plan best = null;
        for (Map.Entry<String, List<PlayableAction>> e : playable.entrySet()) {
            Permanent source = BrainSupport.myPermanent(state, e.getKey());
            if (source == null) {
                continue;                       // hand/graveyard abilities aren't handled
            }
            for (PlayableAction a : e.getValue()) {
                if (!PlayableAction.ABILITY.equals(a.kind())) {
                    continue;
                }
                if (ctx.activatedThisTurn(state.turn().n(), key(source.id(), a.text()))
                        || ctx.activatedThisTurn(state.turn().n(), loyaltyKey(source.id()))) {
                    continue;
                }
                Plan p = evaluate(state, me, source, a.text());
                if (p != null && (best == null || p.score() > best.score())) {
                    best = p;
                }
            }
        }
        return best;
    }

    /** One loyalty activation per planeswalker per turn (the rules' limit, and no retry after a fizzle). */
    static String loyaltyKey(String objectId) {
        return objectId + "|loyalty";
    }

    static String key(String objectId, String actionText) {
        return objectId + "|" + actionText;
    }

    /** Normalized for matching a cut action text against full rules and picker options. */
    static String norm(String s) {
        String t = TAGS.matcher(s == null ? "" : s).replaceAll("");
        t = t.replaceFirst("^\\d+\\.\\s*", "");
        if (t.endsWith("...")) {
            t = t.substring(0, t.length() - 3);
        }
        t = t.replaceAll("&[a-zA-Z]+;", " ").replace('—', ' ').replace('−', '-');
        return t.replaceAll("\\s+", " ").trim().toLowerCase(Locale.ROOT);
    }

    /**
     * Whether a full text {@code line} is the rule an action text was cut from.
     * XMage writes the source as "{this}" in some texts and by name in others
     * (the picker), so "{this}" matches any name.
     */
    static boolean sameRule(String actionText, String line) {
        String a = norm(actionText);
        String l = norm(line);
        if (a.length() > 40) {
            a = a.substring(0, 40);
        }
        a = a.replaceFirst("\\{t?h?i?s?$", "");   // a cut can land inside "{this}"
        if (a.isEmpty()) {
            return false;
        }
        StringBuilder re = new StringBuilder("^");
        String[] parts = a.split("\\{this\\}", -1);
        for (int i = 0; i < parts.length; i++) {
            if (i > 0) {
                re.append(".+?");
            }
            re.append(Pattern.quote(parts[i]));
        }
        return Pattern.compile(re.toString()).matcher(l).find();
    }

    private static String fullRule(Permanent source, String actionText) {
        for (String line : source.text() == null ? List.<String>of() : source.text()) {
            if (line != null && sameRule(actionText, line)) {
                return line;
            }
        }
        return actionText;
    }

    static Plan evaluate(GameState state, Player me, Permanent source, String actionText) {
        String rule = fullRule(source, actionText);
        String clean = REMINDER.matcher(TAGS.matcher(rule).replaceAll("")).replaceAll("").trim();
        String lower = clean.toLowerCase(Locale.ROOT);

        if (lower.startsWith("equip")) {
            return equip(state, me, source, actionText, rule, lower);
        }
        Matcher loyalty = LOYALTY_COST.matcher(clean);
        if (loyalty.find() && BrainSupport.isType(source.types(), "PLANESWALKER")) {
            return loyalty(state, me, source, actionText, rule, loyalty, lower.substring(loyalty.end()));
        }
        int colon = clean.indexOf(": ");
        if (colon < 0) {
            return null;                        // crew, cycling, level up… — not handled
        }
        String cost = lower.substring(0, colon);
        String effect = lower.substring(colon + 2);
        boolean creature = BrainSupport.isType(source.types(), "CREATURE");
        boolean tapCost = cost.contains("{t}");
        boolean sacSelf = cost.contains("sacrifice") && !SAC_OTHER.matcher(cost + " ").find();

        if (SAC_OTHER.matcher(cost + " ").find() || cost.contains("discard") || cost.contains("{x}")) {
            return null;
        }
        Matcher life = PAY_LIFE.matcher(cost);
        if (life.find() && me.life() - Integer.parseInt(life.group(1)) < 10) {
            return null;
        }
        String mana = manaCost(cost);
        if (!ManaSolver.canAfford(state, mana, 0, null, tapCost ? source.id() : null)) {
            return null;
        }

        Kind kind = classify(effect, source);
        if (kind == null) {
            return null;
        }
        if (sacSelf && creature && kind != Kind.REMOVAL) {
            return null;                        // don't trade a body for a small effect
        }
        if (!timely(state, me, source, kind, creature && tapCost)) {
            return null;
        }
        if (kind == Kind.REMOVAL && !Targeting.hasSensibleTarget(state, List.of(clean), true)) {
            return null;
        }
        int score = switch (kind) {
            case FETCH -> 60;
            case LOYALTY -> 50;
            case REMOVAL -> 40;
            case EQUIP -> 30;
            case DRAW -> 25;
            case TOKEN -> 20;
            case PUMP -> 15;
            case UTILITY -> 10;
        };
        return new Plan(source.id(), actionText, rule, kind, score);
    }

    /**
     * Whether this creature is worth more at home: it has a {T} removal ability
     * with an opposing target, which attacking would spend.
     */
    static boolean tapsForRemoval(GameState state, Permanent p) {
        for (String line : p.text() == null ? List.<String>of() : p.text()) {
            if (line == null) {
                continue;
            }
            String clean = REMINDER.matcher(TAGS.matcher(line).replaceAll("")).replaceAll("").trim();
            int colon = clean.indexOf(": ");
            if (colon < 0) {
                continue;
            }
            String lower = clean.toLowerCase(Locale.ROOT);
            if (lower.substring(0, colon).contains("{t}")
                    && classify(lower.substring(colon + 2), p) == Kind.REMOVAL
                    && Targeting.hasSensibleTarget(state, List.of(clean), true)) {
                return true;
            }
        }
        return false;
    }

    private static Kind classify(String effect, Permanent source) {
        if (effect.contains("search your library for") && effect.contains("land")) {
            return Kind.FETCH;
        }
        if (effect.contains("target player draws")) {
            return null;                        // card advantage for whoever it targets — ambiguous
        }
        boolean targeted = effect.contains("target");
        Targeting.Polarity polarity = Targeting.polarity(new Targeting.Source(null, List.of(effect), false));
        if (targeted && polarity == Targeting.Polarity.HARMFUL) {
            return Kind.REMOVAL;
        }
        if (PUMP.matcher(effect).find() && !targeted) {
            return Kind.PUMP;                   // "~ gets +1/+0 until end of turn"
        }
        if (effect.contains("draw")) {
            return Kind.DRAW;
        }
        if (effect.contains("create") && effect.contains("token")) {
            return Kind.TOKEN;
        }
        if (effect.contains("each opponent") && (effect.contains("damage") || effect.contains("loses"))) {
            return Kind.UTILITY;
        }
        if (!targeted && (effect.contains("+1/+1 counter") || effect.startsWith("scry")
                || effect.startsWith("surveil") || effect.matches("^you gain \\d+ life.*"))) {
            return Kind.UTILITY;
        }
        if (targeted && polarity == Targeting.Polarity.HELPFUL && effect.contains("counter")) {
            return Kind.UTILITY;                // "put a +1/+1 counter on target creature"
        }
        return null;
    }

    /**
     * When each kind is worth using. Mana-spending value abilities wait until after
     * my combat (or an opponent's turn) so they don't eat mana meant for spells, and
     * a creature that taps for its ability stays free to attack on my turn.
     */
    private static boolean timely(GameState state, Player me, Permanent source, Kind kind, boolean creatureTaps) {
        boolean myTurn = me.id().equals(state.turn().activePlayerId());
        Step step = state.turn().step();
        boolean myMain = myTurn && (step == Step.PRE_MAIN || step == Step.POST_MAIN);
        boolean late = (myTurn && step == Step.POST_MAIN) || (!myTurn && step == Step.END_TURN);
        return switch (kind) {
            case FETCH, LOYALTY -> true;
            case REMOVAL -> !creatureTaps || !myTurn || step == Step.POST_MAIN;
            case EQUIP -> myMain;
            case DRAW, TOKEN, UTILITY -> late;
            case PUMP -> inCombat(state, source.id()) && (step == Step.DECLARE_BLOCKERS);
        };
    }

    private static boolean inCombat(GameState state, String id) {
        if (state.combat() == null) {
            return false;
        }
        for (CombatGroup g : state.combat()) {
            if ((g.attackerIds() != null && g.attackerIds().contains(id))
                    || (g.blockerIds() != null && g.blockerIds().contains(id))) {
                return true;
            }
        }
        return false;
    }

    /** Equip only an unattached equipment, onto a creature of mine. */
    private static Plan equip(GameState state, Player me, Permanent source, String actionText, String rule,
                              String lower) {
        if (source.attachedTo() != null) {
            return null;                        // already wearing it
        }
        boolean haveCreature = false;
        for (Permanent p : me.battlefield() == null ? List.<Permanent>of() : me.battlefield()) {
            haveCreature |= BrainSupport.isType(p.types(), "CREATURE");
        }
        if (!haveCreature || !timely(state, me, source, Kind.EQUIP, false)) {
            return null;
        }
        if (!ManaSolver.canAfford(state, manaCost(lower), 0, null, null)) {
            return null;
        }
        return new Plan(source.id(), actionText, rule, Kind.EQUIP, 30);
    }

    /**
     * A planeswalker's loyalty ability: removal with an opposing target first,
     * then the plus ability, then a minus that leaves the walker alive.
     */
    private static Plan loyalty(GameState state, Player me, Permanent source, String actionText, String rule,
                                Matcher cost, String effect) {
        if ("X".equals(cost.group(2))) {
            return null;
        }
        int amount = Integer.parseInt(cost.group(2));
        boolean minus = !cost.group(1).isEmpty() && !"+".equals(cost.group(1));
        int current = loyaltyOf(source);
        if (minus && current - amount <= 0) {
            return null;
        }
        Targeting.Polarity polarity = Targeting.polarity(new Targeting.Source(null, List.of(effect), false));
        boolean removal = effect.contains("target") && polarity == Targeting.Polarity.HARMFUL;
        if (removal && !Targeting.hasSensibleTarget(state, List.of(effect), true)) {
            return null;
        }
        int score = removal ? 58 : minus ? 45 - amount : 52 + amount;
        return new Plan(source.id(), actionText, rule, Kind.LOYALTY, score);
    }

    private static int loyaltyOf(Permanent p) {
        int fromField = BrainSupport.pt(p.loyalty());
        if (fromField > 0) {
            return fromField;
        }
        for (Counter c : p.counters() == null ? List.<Counter>of() : p.counters()) {
            if ("loyalty".equalsIgnoreCase(c.name())) {
                return c.count();
            }
        }
        return 0;
    }

    /** The mana symbols of a cost clause, as a cost string ("{2}{U}"); {T}/{Q}/{E} dropped. */
    static String manaCost(String cost) {
        StringBuilder sb = new StringBuilder();
        Matcher m = SYMBOL.matcher(cost);
        while (m.find()) {
            String s = m.group(1).toUpperCase(Locale.ROOT);
            if (!s.equals("T") && !s.equals("Q") && !s.equals("E")) {
                sb.append('{').append(s).append('}');
            }
        }
        return sb.toString();
    }

    /** Picker option matching a planned ability, or null. */
    static String pickerOption(List<night.bridge.proto.GamePrompt.Option> options, String actionText) {
        if (options == null) {
            return null;
        }
        for (night.bridge.proto.GamePrompt.Option o : options) {
            if (sameRule(actionText, o.text())) {
                return o.id();
            }
        }
        log.debug("ability picker: no option matches '{}' in {}", actionText,
                options.stream().map(night.bridge.proto.GamePrompt.Option::text).toList());
        for (night.bridge.proto.GamePrompt.Option o : options) {
            if (!norm(o.text()).contains(": add ")) {
                return o.id();                  // at least don't float mana
            }
        }
        return null;
    }
}
