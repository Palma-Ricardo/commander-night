package night.bridge.ai;

import night.bridge.proto.Answer;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.state.Card;
import night.bridge.proto.state.CommandObject;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Player;
import night.bridge.proto.state.StackItem;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Which side a target or choice should land on. XMage's target text is generic
 * ("Select a permanent", "Select a creature"), so the old first-candidate pick
 * countered the AI's own spells and destroyed its own artifacts. The ask's
 * {@code for} field names the object doing the choosing; its rules text tells us
 * whether the effect hurts or helps, and that decides the side:
 *
 * <ul>
 *   <li><b>harmful</b> (destroy, exile, damage, counter, -N/-N, bounce, tap,
 *       sacrifice, …) goes at an opponent's most valuable candidate, or the
 *       weakest opponent when the candidates are players;</li>
 *   <li><b>helpful</b> (+N/+N, counters, gains, untap, return from your
 *       graveyard, …) goes on my most valuable candidate;</li>
 *   <li>when only the wrong side is offered, an optional choice is declined and a
 *       required one takes the least costly candidate (a token, the smallest
 *       creature);</li>
 *   <li>a choice an <em>opponent's</em> effect forces on me (sacrifice, discard)
 *       gives up my least valuable candidate, as does any discard.</li>
 * </ul>
 *
 * Asks this can't classify return null and fall through to the baseline.
 */
final class Targeting {

    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(Targeting.class);

    enum Polarity { HARMFUL, HELPFUL, UNKNOWN }

    private static final Pattern HARMFUL = Pattern.compile(
            "\\bdestroy|\\bexile|damage to|\\bcounter target|[-−]\\d+/[-−]\\d+|"
                    + "to (its|their) owner'?s'? hand|\\btap target|doesn'?t untap|"
                    + "can'?t (attack|block)\\b|loses all abilities|\\bsacrifice|"
                    + "\\bdiscards?\\b|loses \\d+ life|gain control|\\bfights?\\b|"
                    + "-1/-1 counter|put .* on the bottom of",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern HELPFUL = Pattern.compile(
            "\\+\\d+/\\+\\d+|\\bgets \\+|\\bgains\\b|\\+1/\\+1 counter|\\buntap (?:\\w+ )*?target|"
                    + "from your graveyard|\\bhexproof|\\bindestructible|\\bregenerate\\b|"
                    + "\\bprotection from|\\bdouble strike|\\bvigilance|\\blifelink|can'?t be blocked|"
                    + "search your library",
            Pattern.CASE_INSENSITIVE);

    /** "target … you control" (not "don't control"): an effect aimed at my own stuff. */
    private static final Pattern SELF_TARGET = Pattern.compile(
            "target [\\w ,-]*?(?<!don't |do not )you control", Pattern.CASE_INSENSITIVE);

    /** Ask messages whose ordering/selection carries no side (stack order, library order). */
    private static final List<String> NEUTRAL_ASKS = List.of(
            "triggered ability", "ORDER", "Scry", "BOTTOM", "pile", "starting player");

    private Targeting() {
    }

    // ── classification ───────────────────────────────────────────────────────

    /** Where an id lives and who owns/controls it, for side and value decisions. */
    record Candidate(String id, boolean mine, boolean player, int value) {
    }

    /** The object doing the choosing, as far as the state shows it. */
    record Source(String controllerId, List<String> text, boolean aura) {
    }

    /** Polarity of an effect from the source's rules text. */
    static Polarity polarity(Source source) {
        if (source == null || source.text() == null) {
            return Polarity.UNKNOWN;
        }
        boolean harm = false;
        boolean help = false;
        for (String line : source.text()) {
            if (line == null) {
                continue;
            }
            line = effectOf(line);
            String l = line.toLowerCase(Locale.ROOT);
            boolean relevant = l.contains("target") || l.contains("sacrifice") || l.contains("discard")
                    || l.contains("search your library")
                    || (source.aura() && (l.contains("enchanted") || l.contains("equipped")));
            if (!relevant) {
                continue;
            }
            harm |= HARMFUL.matcher(line).find();
            help |= HELPFUL.matcher(line).find();
        }
        if (harm == help) {
            return Polarity.UNKNOWN;
        }
        return harm ? Polarity.HARMFUL : Polarity.HELPFUL;
    }

    /** An activated ability's cost ("{T}, Sacrifice ~:") says nothing about its effect. */
    private static final Pattern ACTIVATION_COST = Pattern.compile(
            "^(?:[^:.]*(?:\\{|sacrifice|pay |discard|exile|remove|tap )[^:.]*|[+\\-−]?\\d+): ",
            Pattern.CASE_INSENSITIVE);

    static String effectOf(String line) {
        java.util.regex.Matcher m = ACTIVATION_COST.matcher(line);
        return m.find() ? line.substring(m.end()) : line;
    }

    private static boolean mentions(Source source, String actionText) {
        for (String line : nullSafe(source.text())) {
            if (line != null && Abilities.sameRule(actionText, line)) {
                return true;
            }
        }
        return false;
    }

    private static boolean selfTargeted(Source source) {
        if (source == null || source.text() == null) {
            return false;
        }
        for (String line : source.text()) {
            if (line != null && line.toLowerCase(Locale.ROOT).startsWith("equip")) {
                return true;                       // equip always attaches to my creature
            }
            if (line != null && SELF_TARGET.matcher(effectOf(line)).find()
                    && !effectOf(line).toLowerCase(Locale.ROOT).contains("sacrifice")) {
                return true;
            }
        }
        return false;
    }

    /** Polarity of a card about to be cast (its own text, as in hand). */
    static Polarity polarityOf(Card card) {
        if (card == null) {
            return Polarity.UNKNOWN;
        }
        boolean aura = BrainSupport.isType(card.subtypes(), "Aura")
                || BrainSupport.isType(card.subtypes(), "Equipment");
        return polarity(new Source(null, card.text(), aura));
    }

    /** Resolve the {@code for} id against the stack, every battlefield, my hand and command zone. */
    static Source source(GameState state, String id) {
        if (state == null || id == null) {
            return null;
        }
        if (state.stack() != null) {
            for (StackItem item : state.stack()) {
                boolean match = id.equals(item.id()) || (item.card() != null && id.equals(item.card().id()));
                if (!match) {
                    continue;
                }
                if (item.kind() == StackItem.Kind.ABILITY && item.text() != null && !item.text().isEmpty()) {
                    return new Source(item.controllerId(), item.text(), false);
                }
                Card c = item.card();
                return new Source(item.controllerId(), c == null ? item.text() : c.text(), isAura(c));
            }
        }
        if (state.players() != null) {
            for (Player p : state.players()) {
                for (Permanent perm : nullSafe(p.battlefield())) {
                    if (id.equals(perm.id())) {
                        boolean aura = BrainSupport.isType(perm.subtypes(), "Aura")
                                || BrainSupport.isType(perm.subtypes(), "Equipment");
                        return new Source(perm.controllerId() != null ? perm.controllerId() : p.id(),
                                perm.text(), aura);
                    }
                }
                for (CommandObject c : nullSafe(p.commandZone())) {
                    if (id.equals(c.id())) {
                        return new Source(p.id(), c.text(), false);
                    }
                }
                for (Card c : nullSafe(p.graveyard())) {
                    if (id.equals(c.id())) {
                        return new Source(p.id(), c.text(), isAura(c));
                    }
                }
            }
        }
        Card inHand = BrainSupport.handCard(state, id);
        if (inHand != null) {
            return new Source(state.me().playerId(), inHand.text(), isAura(inHand));
        }
        return null;
    }

    private static boolean isAura(Card c) {
        return c != null && (BrainSupport.isType(c.subtypes(), "Aura")
                || BrainSupport.isType(c.subtypes(), "Equipment"));
    }

    private static final Pattern TARGET_NOUN = Pattern.compile(
            "target (?:[\\w-]+ )*?(creature|artifact|enchantment|land|planeswalker|permanent|spell|"
                    + "player|opponent)|any target",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern ENCHANT_NOUN = Pattern.compile(
            "^enchant (creature|artifact|enchantment|land|planeswalker|permanent|player)",
            Pattern.CASE_INSENSITIVE);

    /**
     * Pre-cast check: would this card's targeted effect find something on the
     * right side? Removal needs an opponent's object of the targeted type (or a
     * spell of theirs on the stack, for a counter); a pump/aura needs one of mine.
     * Untargeted, unclassifiable and player-targeting cards always pass.
     */
    static boolean hasSensibleTarget(GameState state, Card card) {
        // only a spell whose casting picks the target: an instant, a sorcery, an Aura
        // (an Equipment's or a creature's targets belong to later abilities)
        boolean castTargets = BrainSupport.isType(card.types(), "INSTANT")
                || BrainSupport.isType(card.types(), "SORCERY")
                || BrainSupport.isType(card.subtypes(), "Aura");
        Polarity polarity = polarityOf(card);
        if (!castTargets || polarity == Polarity.UNKNOWN || state == null || state.me() == null) {
            return true;
        }
        return hasSensibleTarget(state, card.text(), polarity == Polarity.HARMFUL);
    }

    /**
     * Whether a targeted effect in {@code text} finds something on the right side:
     * an opponent's object for a harmful effect, one of mine for a helpful one.
     */
    static boolean hasSensibleTarget(GameState state, List<String> text, boolean harmful) {
        if (state == null || state.me() == null) {
            return true;
        }
        List<String> nouns = new ArrayList<>();
        for (String line : nullSafe(text)) {
            java.util.regex.Matcher e = ENCHANT_NOUN.matcher(line.trim());
            if (e.find()) {
                nouns.add(e.group(1).toLowerCase(Locale.ROOT));
            }
            java.util.regex.Matcher m = TARGET_NOUN.matcher(line);
            while (m.find()) {
                nouns.add(m.group(1) == null ? "any" : m.group(1).toLowerCase(Locale.ROOT));
            }
        }
        if (nouns.isEmpty()) {
            return true;                              // untargeted (wraths, draw, …)
        }
        String meId = state.me().playerId();
        for (String noun : nouns) {
            switch (noun) {
                case "any", "player", "opponent" -> {
                    return true;
                }
                case "spell" -> {
                    if (!harmful) {
                        return true;
                    }
                    for (StackItem item : nullSafe(state.stack())) {
                        if (!meId.equals(item.controllerId())) {
                            return true;
                        }
                    }
                }
                default -> {
                    for (Player p : nullSafe(state.players())) {
                        boolean mine = p.id().equals(meId);
                        if (mine == harmful) {
                            continue;                 // wrong side's board
                        }
                        for (Permanent perm : nullSafe(p.battlefield())) {
                            if (noun.equals("permanent")
                                    || BrainSupport.isType(perm.types(), noun.toUpperCase(Locale.ROOT))) {
                                return true;
                            }
                        }
                    }
                }
            }
        }
        return false;
    }

    // ── values ───────────────────────────────────────────────────────────────

    /** How much a permanent is worth keeping (or killing): bigger = better card. */
    static int value(Permanent p) {
        int v = p.manaValue();
        if (BrainSupport.isType(p.types(), "CREATURE")) {
            v += BrainSupport.pt(p.power()) + BrainSupport.pt(p.toughness());
        } else if (BrainSupport.isType(p.types(), "LAND")) {
            v += 1;
        } else {
            v += 2;
        }
        if (Boolean.TRUE.equals(p.token())) {
            v -= 2;
        }
        if (Boolean.TRUE.equals(p.commander())) {
            v += 5;
        }
        return v;
    }

    /** A hand/graveyard card's worth: lands are cheap once enough are down. */
    static int value(Card c, int myLands) {
        if (BrainSupport.isType(c.types(), "LAND")) {
            return myLands >= 5 ? 0 : 6;
        }
        int v = c.manaValue();
        if (BrainSupport.isType(c.types(), "CREATURE")) {
            v += BrainSupport.pt(c.power()) + BrainSupport.pt(c.toughness());
        }
        return v;
    }

    static List<Candidate> classify(GameState state, GamePrompt prompt) {
        String meId = state == null || state.me() == null ? null : state.me().playerId();
        int myLands = BrainSupport.myLandCount(state);
        List<Candidate> out = new ArrayList<>();
        for (String id : nullSafe(prompt.candidates())) {
            out.add(candidate(state, prompt, id, meId, myLands));
        }
        return out;
    }

    private static Candidate candidate(GameState state, GamePrompt prompt, String id, String meId, int myLands) {
        Player asPlayer = BrainSupport.playerById(state, id);
        if (asPlayer != null) {
            // a player's "value" as a target: lower life = juicier for harm
            return new Candidate(id, id.equals(meId), true, -asPlayer.life());
        }
        Permanent perm = BrainSupport.findPermanent(state, id);
        if (perm != null) {
            String controller = perm.controllerId();
            if (controller == null) {
                controller = ownerOf(state, id);
            }
            return new Candidate(id, meId != null && meId.equals(controller), false, value(perm));
        }
        if (state != null && state.stack() != null) {
            for (StackItem item : state.stack()) {
                if (id.equals(item.id()) || (item.card() != null && id.equals(item.card().id()))) {
                    int v = item.card() == null ? 0 : item.card().manaValue();
                    return new Candidate(id, meId != null && meId.equals(item.controllerId()), false, v);
                }
            }
        }
        Card inHand = BrainSupport.handCard(state, id);
        if (inHand != null) {
            return new Candidate(id, true, false, value(inHand, myLands));
        }
        if (state != null && state.players() != null) {
            for (Player p : state.players()) {
                for (Card c : nullSafe(p.graveyard())) {
                    if (id.equals(c.id())) {
                        return new Candidate(id, p.id().equals(meId), false, value(c, myLands));
                    }
                }
            }
        }
        // a card only the prompt shows (a hand pile, a library look): mine, by its view
        for (Card c : nullSafe(prompt.cards())) {
            if (id.equals(c.id())) {
                return new Candidate(id, true, false, value(c, myLands));
            }
        }
        return new Candidate(id, false, false, 0);
    }

    private static String ownerOf(GameState state, String permanentId) {
        for (Player p : state.players()) {
            for (Permanent perm : nullSafe(p.battlefield())) {
                if (permanentId.equals(perm.id())) {
                    return p.id();
                }
            }
        }
        return null;
    }

    // ── the choice ───────────────────────────────────────────────────────────

    /** Note my hand and commanders' text so a mid-cast spell still resolves (see BrainContext). */
    static void remember(GameState state, BrainContext ctx) {
        if (state == null || state.me() == null) {
            return;
        }
        for (Card c : nullSafe(state.me().hand())) {
            ctx.rememberCard(c.id(), new Source(state.me().playerId(), c.text(), isAura(c)));
        }
        Player me = BrainSupport.me(state);
        if (me != null) {
            for (CommandObject c : nullSafe(me.commandZone())) {
                if (c.kind() == CommandObject.Kind.COMMANDER) {
                    ctx.rememberCard(c.id(), new Source(me.id(), c.text(), false));
                }
            }
        }
    }

    /** The answer for a target/choice ask, or null to let the baseline take it. */
    static Answer choose(GameState state, GamePrompt prompt, BrainContext ctx) {
        String message = prompt.message() == null ? "" : prompt.message();
        for (String neutral : NEUTRAL_ASKS) {
            if (message.contains(neutral)) {
                return null;
            }
        }
        List<Candidate> cands = classify(state, prompt);
        if (cands.isEmpty() || state == null || state.me() == null) {
            return null;
        }
        String meId = state.me().playerId();
        Source source = source(state, prompt.forObject());
        if (source == null) {
            source = ctx.rememberedCard(prompt.forObject());
        }
        BrainContext.ActiveAbility active = ctx.activeAbility();
        if (active != null && (prompt.forObject() == null || prompt.forObject().equals(active.objectId())
                || source == null || mentions(source, active.actionText()))) {
            // my own activation: aim by that ability's rule, not the whole card
            source = new Source(meId, List.of(active.rule()), active.rule().toLowerCase(Locale.ROOT)
                    .startsWith("equip"));
        }
        boolean forcedLoss = message.toLowerCase(Locale.ROOT).contains("discard")
                || (source != null && source.controllerId() != null && !source.controllerId().equals(meId));
        if (forcedLoss) {
            // give up the least valuable of mine (opponent's edict, any discard)
            Answer answer = pick(prompt, sorted(cands, true, false), List.of());
            log.debug("target '{}' for {}: forced loss → {}", message, prompt.forObject(), answer);
            return answer;
        }
        Polarity polarity = polarity(source);
        if (cands.stream().allMatch(Candidate::mine) && selfTargeted(source)) {
            polarity = Polarity.HELPFUL;           // fight / blink / equip: use my best
        }
        if (polarity == Polarity.UNKNOWN) {
            log.debug("target '{}' for {}: polarity unknown (source {}) → baseline", message,
                    prompt.forObject(), source == null ? "unresolved" : source.text());
            return null;
        }
        boolean harmful = polarity == Polarity.HARMFUL;
        // the right side, best first; the wrong side, least costly first
        List<Candidate> right = new ArrayList<>();
        List<Candidate> wrong = new ArrayList<>();
        for (Candidate c : cands) {
            (c.mine() != harmful ? right : wrong).add(c);
        }
        right.sort(Comparator.comparingInt(Candidate::value).reversed());
        wrong.sort(Comparator.comparingInt(Candidate::value));
        if (harmful) {
            // a harmful effect never prefers hitting me among the wrong-side picks
            wrong.sort(Comparator.comparing(Candidate::player).thenComparingInt(Candidate::value));
        }
        Answer answer = pick(prompt, right, wrong);
        log.debug("target '{}' for {}: {} → {} (right side {}, wrong side {})", message,
                prompt.forObject(), polarity, answer, right.size(), wrong.size());
        return answer;
    }

    /** Mine first or theirs first, ascending by value (the least costly loss first). */
    private static List<Candidate> sorted(List<Candidate> cands, boolean mineFirst, boolean descending) {
        List<Candidate> out = new ArrayList<>(cands);
        Comparator<Candidate> byValue = Comparator.comparingInt(Candidate::value);
        out.sort(Comparator.comparing((Candidate c) -> c.mine() != mineFirst)
                .thenComparing(descending ? byValue.reversed() : byValue));
        return out;
    }

    /**
     * Submit as many right-side picks as the ask takes; dip into the wrong side
     * only as far as a required minimum forces. Nothing acceptable on an optional
     * ask declines it.
     */
    private static Answer pick(GamePrompt prompt, List<Candidate> right, List<Candidate> wrong) {
        boolean required = Boolean.TRUE.equals(prompt.required());
        int chosen = prompt.progress() == null ? 0 : prompt.progress().chosen();
        int max = prompt.max() == null ? 1 : prompt.max();
        int min = prompt.min() == null ? (required ? 1 : 0) : prompt.min();
        int want = Math.max(1, max - chosen);
        int mustHave = Math.max(required ? 1 : 0, min - chosen);

        List<String> picks = new ArrayList<>();
        for (Candidate c : right) {
            if (picks.size() >= want) {
                break;
            }
            picks.add(c.id());
        }
        for (Candidate c : wrong) {
            if (picks.size() >= mustHave) {
                break;
            }
            picks.add(c.id());
        }
        if (picks.isEmpty()) {
            if (chosen > 0 || !required) {
                return required ? new Answer.Confirm(true) : new Answer.Cancel();
            }
            return null;                           // required and nothing at all — baseline
        }
        return new Answer.Picks(picks);
    }

    private static <T> List<T> nullSafe(List<T> list) {
        return list == null ? List.of() : list;
    }
}
