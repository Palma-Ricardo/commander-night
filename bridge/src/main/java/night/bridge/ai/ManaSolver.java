package night.bridge.ai;

import night.bridge.proto.GamePrompt;
import night.bridge.proto.state.Color;
import night.bridge.proto.state.CommandObject;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Player;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Mana payment for the bridge AI: a Java port of the table client's auto-mana
 * solver ({@code packages/core/src/state/automana.ts}), with the same rules.
 * XMage's own auto-payment eats the unambiguous cases; what reaches a seat as
 * {@code payMana} is the residue, and the old click-each-source-in-turn loop
 * routinely spent a Forest on a generic pip and then had nothing for {G} — the
 * spell failed visibly and told the table what was in the AI's hand.
 *
 * <ul>
 *   <li>floating pool mana is spent first (it is lost otherwise);</li>
 *   <li>colored pips draw from the source with the smallest production set
 *       (basics before duals, so flexible sources stay untapped);</li>
 *   <li>generic pips draw from colorless-only sources first, then the least
 *       flexible remainder;</li>
 *   <li>creatures, and sources whose tap would forfeit a non-mana ability, are
 *       last-resort sources (the client holds the latter out entirely to protect
 *       a human's plans; the AI never activates such abilities, so it only
 *       prefers not to spend them).</li>
 * </ul>
 *
 * One click per ask: each re-ask is re-planned from the fresh {@code remaining}.
 * The same planner also answers "can I pay for this at all?" before a cast
 * ({@link #canAfford}), so the AI doesn't start a spell it can't finish.
 */
final class ManaSolver {

    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(ManaSolver.class);

    enum Mana { W, U, B, R, G, C }

    private static final List<Mana> POOL_ORDER = List.of(Mana.values());

    /** A residual cost: colored pips (each a set of acceptable symbols) plus a generic count. */
    record Pips(List<Set<Mana>> colored, int generic) {
    }

    /** One source: its alternatives, each a multiset of produced symbols; lastResort = tap it only if needed. */
    record Source(String id, List<List<Mana>> alts, boolean lastResort) {
    }

    /** One step of a plan: spend a pool color, or tap a source. */
    sealed interface Step permits Spend, Tap {
    }

    record Spend(Mana color) implements Step {
    }

    record Tap(String id) implements Step {
    }

    private static final Pattern SYMBOL = Pattern.compile("\\{([^{}]+)\\}");
    private static final Pattern TAP_ADD =
            Pattern.compile("^\\(?\\{T\\}\\s*:\\s*Add\\s+(.+?)\\.?\\)?$", Pattern.CASE_INSENSITIVE);
    private static final Pattern ANY_COLOR =
            Pattern.compile("^one mana of any color$", Pattern.CASE_INSENSITIVE);
    private static final Pattern COMMANDER_COLOR = Pattern.compile(
            "^one mana of any color in your commander'?s color identity$", Pattern.CASE_INSENSITIVE);
    private static final Pattern PURE_SYMBOLS = Pattern.compile("^(\\{[WUBRGC]\\})+$");
    private static final Pattern ANIMATES =
            Pattern.compile("becomes?\\b[^:]*\\b(creature|copy)\\b", Pattern.CASE_INSENSITIVE);
    /** Cost text the planner can't model; a cast carrying it is never vetoed. */
    private static final Pattern COST_MODIFIERS = Pattern.compile(
            "convoke|improvise|delve|affinity|emerge|costs\\b.*\\bless|without paying",
            Pattern.CASE_INSENSITIVE);

    private static final Map<String, Mana> BASIC_TYPES = Map.of(
            "plains", Mana.W, "island", Mana.U, "swamp", Mana.B,
            "mountain", Mana.R, "forest", Mana.G);

    private ManaSolver() {
    }

    // ── parsing ──────────────────────────────────────────────────────────────

    /**
     * Parse a cost into pips, or null when any symbol isn't plainly coverable by
     * mana (snow, {2/W}, …). Phyrexian halves count as their colored half — the
     * AI pays mana, never life. {@code dropX}: treat {X} as 0 (the pre-cast check,
     * where X is still unannounced); otherwise {X} is unpayable here.
     */
    static Pips parse(String cost, boolean dropX) {
        List<Set<Mana>> colored = new ArrayList<>();
        int generic = 0;
        if (cost == null) {
            return new Pips(colored, 0);
        }
        Matcher m = SYMBOL.matcher(cost);
        while (m.find()) {
            String sym = m.group(1);
            if (sym.matches("\\d+")) {
                generic += Integer.parseInt(sym);
                continue;
            }
            if (dropX && sym.equals("X")) {
                continue;
            }
            String[] parts = sym.split("/");
            if (parts.length == 1 && poolColor(parts[0]) != null) {
                colored.add(EnumSet.of(poolColor(parts[0])));
            } else if (parts.length == 2 && parts[1].equals("P") && isColor(parts[0])) {
                colored.add(EnumSet.of(poolColor(parts[0])));
            } else if (parts.length == 2 && isColor(parts[0]) && isColor(parts[1])) {
                colored.add(EnumSet.of(poolColor(parts[0]), poolColor(parts[1])));
            } else {
                return null;
            }
        }
        return new Pips(colored, generic);
    }

    private static boolean isColor(String s) {
        return s.length() == 1 && "WUBRG".contains(s);
    }

    private static Mana poolColor(String s) {
        return switch (s) {
            case "W" -> Mana.W;
            case "U" -> Mana.U;
            case "B" -> Mana.B;
            case "R" -> Mana.R;
            case "G" -> Mana.G;
            case "C" -> Mana.C;
            default -> null;
        };
    }

    /**
     * What one activation of a source can produce, read from its subtypes and
     * "{T}: Add …" lines, or null when nothing is readable. Sacrifice-cost lines
     * are skipped (spending the source isn't the solver's call).
     */
    static List<List<Mana>> production(List<String> subtypes, List<String> text, List<Mana> commanderColors) {
        List<List<Mana>> alts = new ArrayList<>();
        if (subtypes != null) {
            for (String sub : subtypes) {
                Mana c = BASIC_TYPES.get(sub.toLowerCase(Locale.ROOT));
                if (c != null) {
                    alts.add(List.of(c));
                }
            }
        }
        if (text != null) {
            for (String line : text) {
                Matcher m = TAP_ADD.matcher(line.trim());
                if (!m.matches()) {
                    continue;
                }
                // a trailing sentence ("… deals 1 damage to you.") is not part of the Add clause
                String add = m.group(1);
                int sentenceEnd = add.indexOf(". ");
                if (sentenceEnd >= 0) {
                    add = add.substring(0, sentenceEnd);
                }
                List<List<Mana>> clause = addClause(add, commanderColors);
                if (clause != null) {
                    alts.addAll(clause);
                }
            }
        }
        Set<String> seen = new HashSet<>();
        List<List<Mana>> unique = new ArrayList<>();
        for (List<Mana> alt : alts) {
            List<Mana> sorted = new ArrayList<>(alt);
            sorted.sort(Comparator.naturalOrder());
            if (seen.add(sorted.toString())) {
                unique.add(alt);
            }
        }
        return unique.isEmpty() ? null : unique;
    }

    private static List<List<Mana>> addClause(String clause, List<Mana> commanderColors) {
        List<List<Mana>> out = new ArrayList<>();
        for (String alt : clause.split("(?i)\\s+or\\s+")) {
            String t = alt.trim().replaceAll(",$", "");
            if (ANY_COLOR.matcher(t).matches()) {
                for (Mana c : List.of(Mana.W, Mana.U, Mana.B, Mana.R, Mana.G)) {
                    out.add(List.of(c));
                }
                continue;
            }
            if (COMMANDER_COLOR.matcher(t).matches()) {
                if (commanderColors.isEmpty()) {
                    return null;
                }
                for (Mana c : commanderColors) {
                    out.add(List.of(c));
                }
                continue;
            }
            if (!PURE_SYMBOLS.matcher(t).matches()) {
                return null;
            }
            List<Mana> syms = new ArrayList<>();
            Matcher m = SYMBOL.matcher(t);
            while (m.find()) {
                syms.add(poolColor(m.group(1)));
            }
            out.add(syms);
        }
        return out;
    }

    /**
     * True when tapping this source for mana would throw away a distinct non-mana
     * ability: an activation whose cost taps it ({T}/{Q}), or one that animates it
     * into a creature or copy. A second mana line never counts.
     */
    static boolean hasReservedAbility(List<String> text) {
        if (text == null) {
            return false;
        }
        for (String line : text) {
            String t = line.trim();
            if (TAP_ADD.matcher(t).matches()) {
                continue;
            }
            int colon = t.indexOf(':');
            if (colon < 0) {
                continue;
            }
            String cost = t.substring(0, colon);
            if (!cost.matches(".*\\{[^}]+\\}.*")) {
                continue;
            }
            String effect = t.substring(colon + 1);
            if (isManaEffect(effect)) {
                continue;
            }
            if (cost.contains("{T}") || cost.contains("{Q}")) {
                return true;
            }
            if (ANIMATES.matcher(effect).find()) {
                return true;
            }
        }
        return false;
    }

    private static boolean isManaEffect(String effect) {
        return effect.matches("(?is).*\\bAdd\\b.*")
                && (effect.matches("(?s).*\\{[WUBRGC]\\}.*") || effect.matches("(?is).*\\bmana\\b.*"));
    }

    // ── the planner ──────────────────────────────────────────────────────────

    /**
     * Plan a full cover of {@code pips} from the pool plus the sources, or null
     * when they can't cover it. Steps are ordered pool spends first, then taps;
     * only the first is ever executed.
     */
    static List<Step> plan(Pips pips, Map<Mana, Integer> pool, List<Source> sources) {
        return new Planner(pips, pool, sources).run();
    }

    private static final class Planner {
        private final List<Set<Mana>> colored;
        private final int generic;
        private final List<Source> sources;
        private final EnumMap<Mana, Integer> poolLeft = new EnumMap<>(Mana.class);
        private final Set<String> used = new HashSet<>();
        private final List<Mana> leftovers = new ArrayList<>();
        private final List<Mana> spends = new ArrayList<>();
        private final List<String> taps = new ArrayList<>();

        Planner(Pips pips, Map<Mana, Integer> pool, List<Source> sources) {
            this.colored = new ArrayList<>(pips.colored());
            this.colored.sort(Comparator.comparingInt(Set::size));   // most constrained first
            this.generic = pips.generic();
            this.sources = sources;
            for (Mana c : Mana.values()) {
                poolLeft.put(c, pool.getOrDefault(c, 0));
            }
        }

        List<Step> run() {
            if (!coverColored(0)) {
                return null;
            }
            List<Step> out = new ArrayList<>();
            spends.forEach(c -> out.add(new Spend(c)));
            taps.forEach(id -> out.add(new Tap(id)));
            return out;
        }

        private static int flexibility(Source s) {
            Set<Mana> colors = EnumSet.noneOf(Mana.class);
            s.alts().forEach(colors::addAll);
            colors.remove(Mana.C);
            return colors.size();
        }

        private static final Comparator<Source> CREATURE_LAST =
                Comparator.comparing(Source::lastResort);

        private boolean coverColored(int i) {
            if (i == colored.size()) {
                return coverGeneric();
            }
            Set<Mana> pip = colored.get(i);
            for (Mana c : POOL_ORDER) {
                if (!pip.contains(c) || poolLeft.get(c) <= 0) {
                    continue;
                }
                poolLeft.merge(c, -1, Integer::sum);
                spends.add(c);
                if (coverColored(i + 1)) {
                    return true;
                }
                poolLeft.merge(c, 1, Integer::sum);
                spends.removeLast();
            }
            for (int l = 0; l < leftovers.size(); l++) {
                if (!pip.contains(leftovers.get(l))) {
                    continue;
                }
                Mana c = leftovers.remove(l);
                if (coverColored(i + 1)) {
                    return true;
                }
                leftovers.add(l, c);
            }
            List<Source> candidates = new ArrayList<>();
            for (Source s : sources) {
                if (!used.contains(s.id()) && s.alts().stream().anyMatch(a -> a.stream().anyMatch(pip::contains))) {
                    candidates.add(s);
                }
            }
            candidates.sort(CREATURE_LAST.thenComparingInt(Planner::flexibility));
            for (Source s : candidates) {
                for (List<Mana> alt : s.alts()) {
                    int hit = -1;
                    for (int k = 0; k < alt.size(); k++) {
                        if (pip.contains(alt.get(k))) {
                            hit = k;
                            break;
                        }
                    }
                    if (hit < 0) {
                        continue;
                    }
                    used.add(s.id());
                    taps.add(s.id());
                    List<Mana> spill = new ArrayList<>(alt);
                    spill.remove(hit);
                    leftovers.addAll(spill);
                    if (coverColored(i + 1)) {
                        return true;
                    }
                    for (int k = 0; k < spill.size(); k++) {
                        leftovers.removeLast();
                    }
                    taps.removeLast();
                    used.remove(s.id());
                }
            }
            return false;
        }

        private boolean coverGeneric() {
            EnumMap<Mana, Integer> savedPool = new EnumMap<>(poolLeft);
            int savedSpends = spends.size();
            int savedTaps = taps.size();
            List<String> tappedHere = new ArrayList<>();

            int need = generic - leftovers.size();
            for (Mana c : POOL_ORDER) {
                while (need > 0 && poolLeft.get(c) > 0) {
                    poolLeft.merge(c, -1, Integer::sum);
                    spends.add(c);
                    need--;
                }
            }
            if (need > 0) {
                final int needNow = need;
                record Cand(Source s, List<Mana> alt) {
                }
                List<Cand> candidates = new ArrayList<>();
                for (Source s : sources) {
                    if (!used.contains(s.id())) {
                        candidates.add(new Cand(s, bestGenericAlt(s.alts(), needNow)));
                    }
                }
                candidates.sort(Comparator.<Cand, Boolean>comparing(c -> c.s().lastResort())
                        .thenComparingInt(c -> flexibility(c.s()))
                        .thenComparingInt(c -> overshoot(c.alt(), needNow))
                        .thenComparingInt(c -> -c.alt().size()));
                for (Cand c : candidates) {
                    if (need <= 0) {
                        break;
                    }
                    used.add(c.s().id());
                    tappedHere.add(c.s().id());
                    taps.add(c.s().id());
                    need -= c.alt().size();
                }
            }
            if (need <= 0) {
                return true;
            }
            poolLeft.putAll(savedPool);
            while (spends.size() > savedSpends) {
                spends.removeLast();
            }
            while (taps.size() > savedTaps) {
                taps.removeLast();
            }
            tappedHere.forEach(used::remove);
            return false;
        }

        private static List<Mana> bestGenericAlt(List<List<Mana>> alts, int need) {
            return alts.stream()
                    .min(Comparator.<List<Mana>>comparingInt(a -> overshoot(a, need))
                            .thenComparingInt(a -> -a.size()))
                    .orElseThrow();
        }

        private static int overshoot(List<Mana> alt, int need) {
            return Math.max(0, alt.size() - need);
        }
    }

    /**
     * How well a mana ability's text fits a remaining cost: 2 = makes a color a
     * colored pip needs, 1 = makes mana usable only for generic, 0 = not a mana
     * ability we can read (or nothing it makes is needed).
     */
    static int abilityFit(String abilityText, Pips pips) {
        if (abilityText == null) {
            return 0;
        }
        String text = abilityText.trim().replaceFirst("^\\d+\\.\\s*", "");   // XMage numbers picker entries
        List<List<Mana>> alts = production(List.of(), List.of(text), List.of());
        if (alts == null) {
            return 0;
        }
        int fit = 0;
        for (List<Mana> alt : alts) {
            for (Mana m : alt) {
                if (pips != null && pips.colored().stream().anyMatch(pip -> pip.contains(m))) {
                    return 2;
                }
                if (pips == null || pips.generic() > 0) {
                    fit = 1;
                }
            }
        }
        return fit;
    }

    // ── reading the game state ───────────────────────────────────────────────

    /**
     * The colors of my commander(s) — what Command Tower and friends can make —
     * from their colors, else their mana-cost symbols. When neither is visible
     * (the commander isn't in the command zone or on my battlefield) every color
     * is assumed: a planned color the land can't make just fails one click, gets
     * retired, and the payment re-plans.
     */
    static List<Mana> commanderColors(Player me) {
        Set<Mana> out = new LinkedHashSet<>();
        if (me != null && me.commandZone() != null) {
            for (CommandObject c : me.commandZone()) {
                if (c.kind() == CommandObject.Kind.COMMANDER) {
                    addColors(out, c.colors(), c.manaCost());
                }
            }
        }
        if (me != null && me.battlefield() != null) {
            for (Permanent p : me.battlefield()) {
                if (Boolean.TRUE.equals(p.commander())) {
                    addColors(out, p.colors(), p.manaCost());
                }
            }
        }
        if (out.isEmpty()) {
            return List.of(Mana.W, Mana.U, Mana.B, Mana.R, Mana.G);
        }
        return List.copyOf(out);
    }

    private static void addColors(Set<Mana> out, List<Color> colors, String manaCost) {
        if (colors != null) {
            for (Color color : colors) {
                Mana m = poolColor(color.name());
                if (m != null) {
                    out.add(m);
                }
            }
        }
        if (manaCost != null) {
            Matcher m = SYMBOL.matcher(manaCost);
            while (m.find()) {
                for (String part : m.group(1).split("/")) {
                    if (isColor(part)) {
                        out.add(poolColor(part));
                    }
                }
            }
        }
    }

    static Map<Mana, Integer> pool(Player me, Set<Mana> dead) {
        EnumMap<Mana, Integer> pool = new EnumMap<>(Mana.class);
        Player.ManaPool p = me == null ? null : me.manaPool();
        if (p != null) {
            pool.put(Mana.W, p.w());
            pool.put(Mana.U, p.u());
            pool.put(Mana.B, p.b());
            pool.put(Mana.R, p.r());
            pool.put(Mana.G, p.g());
            pool.put(Mana.C, p.c());
        }
        for (Mana c : dead) {
            pool.put(c, 0);
        }
        return pool;
    }

    /** A plannable source for this permanent, or null when its production is unreadable. */
    static Source source(Permanent p, List<Mana> commanderColors) {
        List<List<Mana>> alts = production(p.subtypes(), p.text(), commanderColors);
        if (alts == null) {
            return null;
        }
        return new Source(p.id(), alts,
                BrainSupport.isType(p.types(), "CREATURE") || hasReservedAbility(p.text()));
    }

    /**
     * The next click for a pending payMana ask, or null to stand down (an
     * unparseable cost, or the readable sources + pool can't cover it).
     */
    static Step next(GameState state, GamePrompt prompt, Set<String> deadSources, Set<Mana> deadPool) {
        Pips pips = parse(prompt.remaining(), false);
        Player me = BrainSupport.me(state);
        if (pips == null || me == null) {
            return null;
        }
        List<Mana> cmdColors = commanderColors(me);
        List<Source> sources = new ArrayList<>();
        for (String id : prompt.sources() == null ? List.<String>of() : prompt.sources()) {
            if (deadSources.contains(id)) {
                continue;
            }
            Permanent p = BrainSupport.myPermanent(state, id);
            Source s = p == null ? null : source(p, cmdColors);
            if (s != null) {
                sources.add(s);
            }
        }
        List<Step> plan = plan(pips, pool(me, deadPool), sources);
        if (plan == null && log.isDebugEnabled()) {
            log.debug("no plan for {}: pool={} readable={} offered={}", prompt.remaining(),
                    me.manaPool(), sources, describe(state, prompt.sources(), cmdColors));
        }
        return plan == null || plan.isEmpty() ? null : plan.getFirst();
    }

    /** Each offered source as the solver sees it — for diagnosing a stand-down. */
    private static List<String> describe(GameState state, List<String> ids, List<Mana> cmdColors) {
        List<String> out = new ArrayList<>();
        for (String id : ids == null ? List.<String>of() : ids) {
            Permanent p = BrainSupport.myPermanent(state, id);
            if (p == null) {
                out.add(id + "=not-my-permanent");
                continue;
            }
            List<List<Mana>> alts = production(p.subtypes(), p.text(), cmdColors);
            out.add(p.name() + (alts == null ? "=unreadable" + p.text() : "=" + alts));
        }
        return out;
    }

    /**
     * Whether I can plausibly pay {@code manaCost} (+ {@code extraGeneric}, e.g.
     * commander tax) from my pool and untapped sources. Conservative in the
     * "yes" direction: it only says no when every untapped mana source is
     * readable and still can't cover the cost, and never for costs it can't
     * model (snow, cost reducers) — XMage already filtered for playability, so
     * the veto exists only to stop the casts the old payer would fumble.
     */
    static boolean canAfford(GameState state, String manaCost, int extraGeneric, List<String> cardText) {
        return canAfford(state, manaCost, extraGeneric, cardText, null);
    }

    /** As above, without {@code excludeSourceId} (an ability source that taps as part of its cost). */
    static boolean canAfford(GameState state, String manaCost, int extraGeneric, List<String> cardText,
                             String excludeSourceId) {
        Pips base = parse(manaCost, true);
        if (base == null) {
            return true;
        }
        if (cardText != null) {
            for (String line : cardText) {
                if (COST_MODIFIERS.matcher(line).find()) {
                    return true;
                }
            }
        }
        Player me = BrainSupport.me(state);
        if (me == null) {
            return true;
        }
        Pips pips = new Pips(base.colored(), base.generic() + extraGeneric);
        List<Mana> cmdColors = commanderColors(me);
        List<Source> sources = new ArrayList<>();
        for (Permanent p : me.battlefield() == null ? List.<Permanent>of() : me.battlefield()) {
            if (p.tapped() || p.id().equals(excludeSourceId)) {
                continue;
            }
            boolean creature = BrainSupport.isType(p.types(), "CREATURE");
            if (creature && Boolean.TRUE.equals(p.summoningSick())) {
                continue;                       // can't pay {T} yet
            }
            Source source = source(p, cmdColors);
            if (source == null) {
                if (BrainSupport.hasWord(p.text(), "add")) {
                    return true;                // a mana source we can't read — trust XMage
                }
                continue;
            }
            sources.add(source);
        }
        return plan(pips, pool(me, Set.of()), sources) != null;
    }
}
