package night.bridge.ai;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * Per-seat mutable scratch for a {@link Brain}, owned by the seat's
 * {@code AiSeatDriver} and touched only on that seat's single decision thread —
 * so it needs no synchronization. It replaces the old stringly-typed
 * {@code Map<String,Integer>} memo with typed accessors for the <em>loop-breaker</em>
 * state a brain needs to keep making forward progress when XMage re-asks a prompt
 * it can't yet satisfy (a spell it can't pay for, a source that can't contribute
 * to the remaining cost).
 *
 * <p>This is also the extension point for stronger play: future plan-following
 * state (this turn's plan, the identified threat) becomes a field here, with no
 * change to the {@link Brain} signature.
 */
public final class BrainContext {

    private final Map<String, Integer> confirmSeen = new HashMap<>();
    private final Map<String, Integer> payAttempts = new HashMap<>();

    private int landLevel = -1;
    private final Set<String> triedThisLevel = new HashSet<>();

    private int combatDeclared;
    private int combatTries;

    private String intendedBlockAttacker;
    private String intendedAttackDefender;
    private GangHalf gangHalf;
    private Map<String, Integer> confirmedBlocks = Map.of();
    private final Map<String, Set<Integer>> illegalBlocks = new HashMap<>();
    private ActiveAbility activeAbility;
    private int activatedTurn = -1;
    private final java.util.Set<String> activated = new java.util.HashSet<>();

    private PayChain payChain;

    private String targetRunMessage;
    private final Set<String> targetRunPicked = new HashSet<>();
    private boolean targetRunSaidDone;

    /** Rules text of cards recently seen in my hand / command zone, by id (bounded, LRU). */
    private final Map<String, Targeting.Source> seenCards = new java.util.LinkedHashMap<>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Targeting.Source> eldest) {
            return size() > 128;
        }
    };

    /** How many times this exact confirm message has been seen, counting now. */
    public int confirmsSeen(String message) {
        return confirmSeen.merge(message, 1, Integer::sum);
    }

    /** Whether {@code id} has already been attempted at this land-count level. */
    public boolean alreadyTried(int landLevel, String id) {
        rollLandLevel(landLevel);
        return triedThisLevel.contains(id);
    }

    /** Record that {@code id} was attempted at this land-count level. */
    public void markTried(int landLevel, String id) {
        rollLandLevel(landLevel);
        triedThisLevel.add(id);
    }

    // A cast that aborted for want of mana at N lands should get another shot
    // once N grows — so the tried-set is scoped to the current land level and
    // cleared the moment it changes (also on a fresh game). Bounded by design.
    private void rollLandLevel(int landLevel) {
        if (landLevel != this.landLevel) {
            this.landLevel = landLevel;
            triedThisLevel.clear();
        }
    }

    /**
     * Note the size of the current combat {@code declared} set. A shrink means a
     * fresh combat began, so the per-combat declaration budget resets.
     */
    public void noteDeclared(int declaredCount) {
        if (declaredCount < combatDeclared) {
            combatTries = 0;
        }
        combatDeclared = declaredCount;
    }

    /** Declarations attempted in the current combat (budget guard). */
    public int combatTries() {
        return combatTries;
    }

    /** Count one more declaration attempt in the current combat. */
    public void bumpCombatTries() {
        combatTries++;
    }

    /** How many times this exact remaining-cost message has been paid against. */
    public int payAttempt(String message) {
        return payAttempts.merge(message, 1, Integer::sum);
    }

    /**
     * Remember which attacker the just-declared blocker is meant to block. XMage
     * splits a block into two asks — pick the blocker, then (only when it could
     * block more than one attacker) pick which attacker — so the pairing chosen at
     * the first ask has to survive to the second.
     */
    public void intendBlock(String attackerId) {
        this.intendedBlockAttacker = attackerId;
    }

    /** The attacker intended for the last-declared blocker; clears on read. */
    public String takeIntendedBlock() {
        String attackerId = intendedBlockAttacker;
        intendedBlockAttacker = null;
        return attackerId;
    }

    /** The defender the attack plan chose for the attacker just declared. */
    public void intendAttack(String defenderId) {
        this.intendedAttackDefender = defenderId;
    }

    /** The planned defender for the last-declared attacker; clears on read. */
    public String takeIntendedAttack() {
        String id = intendedAttackDefender;
        intendedAttackDefender = null;
        return id;
    }

    /** The second blocker of a planned gang block, declared on the next round trip. */
    public record GangHalf(String attackerId, String blockerId) {
    }

    public void gangHalf(GangHalf half) {
        this.gangHalf = half;
    }

    /** The pending gang partner, if any; clears on read. */
    public GangHalf takeGangHalf() {
        GangHalf h = gangHalf;
        gangHalf = null;
        return h;
    }

    /** Block declaration was just confirmed with this many blockers on each attacker. */
    void confirmBlocks(Map<String, Integer> blockersByAttacker) {
        this.confirmedBlocks = blockersByAttacker;
    }

    /**
     * A blockers ask arrived showing these blocks. XMage only asks again after a
     * confirm when it refused the blocks, and it empties each group it refused
     * ("can't be blocked by more than 1 creature. Blockers discarded."). Nothing
     * on the attacker need say so, since another permanent can grant the limit, so
     * the refusal itself is what we learn from: that attacker, that many blockers.
     */
    void noteBlocks(Map<String, Integer> blockersByAttacker) {
        confirmedBlocks.forEach((attackerId, count) -> {
            if (blockersByAttacker.getOrDefault(attackerId, 0) < count
                    && !illegalBlocks.computeIfAbsent(attackerId, k -> new HashSet<>()).add(count)) {
                // the same count refused twice: the plan isn't coming out as intended
                illegalBlocks.get(attackerId).addAll(Set.of(1, 2));
            }
        });
        confirmedBlocks = Map.of();
    }

    /** Attacker id to the blocker counts XMage has refused for it this combat. */
    Map<String, Set<Integer>> illegalBlocks() {
        return illegalBlocks;
    }

    /** Block declaration is over: forget what was confirmed and refused. */
    void endBlocks() {
        confirmedBlocks = Map.of();
        illegalBlocks.clear();
    }

    /** An ability the brain just chose to activate, until the next priority prompt. */
    public record ActiveAbility(String objectId, String actionText, String rule) {
    }

    public void activeAbility(ActiveAbility a) {
        this.activeAbility = a;
    }

    public ActiveAbility activeAbility() {
        return activeAbility;
    }

    /** Whether {@code key} was activated during turn {@code turn}. */
    public boolean activatedThisTurn(int turn, String key) {
        if (turn != activatedTurn) {
            activated.clear();
            activatedTurn = turn;
        }
        return activated.contains(key);
    }

    public void markActivated(int turn, String key) {
        activatedThisTurn(turn, key);
        activated.add(key);
    }

    /**
     * The payment in progress — a consecutive run of payMana asks for one cost —
     * created on first use, dropped by {@link #endPayChain} when any other prompt
     * arrives. Holds the solver's no-progress bookkeeping (see {@link PayChain}).
     */
    PayChain payChain() {
        if (payChain == null) {
            payChain = new PayChain();
        }
        return payChain;
    }

    /** The payment in progress, or null — without starting one. */
    PayChain activePayChain() {
        return payChain;
    }

    /** A non-payMana prompt arrived: the payment (if any) is over. */
    public void endPayChain() {
        payChain = null;
    }

    /**
     * No-progress bookkeeping for one payment, as in the table client's solver:
     * a click that didn't shrink the remaining cost retires what was clicked (a
     * restricted pool color XMage folds into the flat counts, or a source XMage
     * won't tap for this cost); two such clicks in a row stand the solver down.
     */
    static final class PayChain {
        final java.util.Set<String> deadSources = new HashSet<>();
        final java.util.Set<ManaSolver.Mana> deadPool = java.util.EnumSet.noneOf(ManaSolver.Mana.class);
        /** The cost still owed at the latest payMana ask, whoever answers it. */
        String owed;
        /** The cost owed when the solver last clicked something. */
        String lastRemaining;
        ManaSolver.Step lastStep;
        int strikes;
        boolean stood;
    }

    /**
     * Remember what a card I could cast says. A spell mid-cast is on the stack
     * under a fresh stack id, but XMage's target ask names it by the id it had
     * in hand — this is how the brain still reads the effect it's choosing for.
     */
    void rememberCard(String id, Targeting.Source source) {
        seenCards.put(id, source);
    }

    /** A remembered card's source view, or null. */
    Targeting.Source rememberedCard(String id) {
        return id == null ? null : seenCards.get(id);
    }

    /**
     * Ids already picked in the current run of identical target asks. XMage
     * collects multi-picks one ask at a time and treats re-picking a chosen id as
     * <em>un</em>-choosing it, so a brain that keeps answering the same first
     * candidate toggles it forever (live 2026-12-13: 1,872 asks). A different
     * message, or any other prompt kind ({@link #endTargetRun}), starts a new run.
     */
    Set<String> targetRun(String message) {
        if (!message.equals(targetRunMessage) || targetRunSaidDone) {
            // a new run — or our "done" was answered with the same ask again, which
            // means it is a fresh ask (another trigger), not more of the old one
            targetRunMessage = message;
            targetRunPicked.clear();
            targetRunSaidDone = false;
        }
        return targetRunPicked;
    }

    /** Record that this run's last answer was "done". */
    void targetRunDone() {
        targetRunSaidDone = true;
    }

    /** A non-target prompt arrived: the target run (if any) is over. */
    void endTargetRun() {
        targetRunMessage = null;
        targetRunPicked.clear();
        targetRunSaidDone = false;
    }
}
