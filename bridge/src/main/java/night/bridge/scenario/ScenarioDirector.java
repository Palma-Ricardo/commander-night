package night.bridge.scenario;

import night.bridge.ai.Brain;
import night.bridge.ai.BrainContext;
import night.bridge.game.SeatDriver;
import night.bridge.game.SeatPump;
import night.bridge.net.GatedSink;
import night.bridge.proto.Answer;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.ScenarioReady;
import night.bridge.proto.state.Card;
import night.bridge.proto.state.GameState;
import night.bridge.proto.state.Permanent;
import night.bridge.proto.state.Player;
import night.bridge.proto.state.Step;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.UnaryOperator;

/**
 * Sets one scenario game up (docs/plans/2026-12-12-scenario-harness.md §5.3).
 * It is the hero seat's {@link SeatDriver} until the board is ready: the hero's
 * browser sits behind a closed {@link GatedSink} while this answers the seat's
 * prompts in-JVM, exactly as an AI seat's driver would, and then hands the seat
 * over with a keyframe.
 *
 * <ol>
 *   <li><b>Opening.</b> The passive brain answers: starting player → hero, keep.</li>
 *   <li><b>Apply.</b> On the hero's first main-phase priority: write
 *       {@code init.txt}, request the cheat, and leave that priority unanswered.
 *       XMage asks which command group to run; the answer is this game's group.</li>
 *   <li><b>Settle.</b> XMage runs the commands and re-fires the hero's priority
 *       from the new board (spike S0). The board is checked against the scenario.</li>
 *   <li><b>Advance.</b> If the scenario starts on a later turn, the passive brain
 *       passes until the hero's precombat main of that turn.</li>
 *   <li><b>Ready.</b> Open the sink, send {@code scenario.ready}, replay the seat.</li>
 * </ol>
 *
 * <p>Every answer goes through {@link SeatPump#submitAnswer}, so each one answers
 * an ask XMage actually sent and is paced by {@code XmageAnswers}; the cheat
 * request itself is not a positional send. Nothing here nudges.
 *
 * <p>Threading mirrors {@code AiSeatDriver}: {@link #onPrompt} only hands the
 * immutable snapshot to this director's single decision thread, which owns all
 * the state below.
 */
public final class ScenarioDirector implements SeatDriver {

    private static final Logger log = LoggerFactory.getLogger(ScenarioDirector.class);

    static final String GROUP_ASK = "Choose commands group to run";
    /** First line of an {@code init.txt} this bridge wrote; anything else is left alone. */
    static final String MARKER = "// commander-night scenario harness — written by the bridge, safe to delete";
    private static final String INIT_FILE = "init.txt";
    private static final long SETUP_TIMEOUT_MILLIS = 60_000;

    /** XMage reads one global init.txt, so only one game applies its scenario at a time. */
    private static final Semaphore APPLY = new Semaphore(1);

    private enum Phase { OPENING, APPLYING, SETTLING, ADVANCING, READY }

    private final Scenario scenario;
    private final String group;
    private final String initText;
    private final Path initFile;
    private final Map<String, String> displayNames;
    private final UnaryOperator<String> bareName;
    private final Brain brain;
    private final GatedSink gate;
    private final BrainContext ctx = new BrainContext();
    private final ExecutorService decide;
    private final List<String> problems = new ArrayList<>();

    private SeatPump pump;
    // decision-thread state
    private Phase phase = Phase.OPENING;
    private boolean holdsLock;
    private volatile boolean ready;

    /**
     * @param group        this game's command group name, unique per game
     * @param usernames    scenario seat name → XMage username (what init.txt names players by)
     * @param displayNames scenario seat name → display name (what game state names players by)
     * @param bareName     a scenario card name without its {@code SET-} prefix
     * @param brain        answers the hero's prompts during setup (the passive brain)
     * @param gate         the hero browser's sink, closed until ready
     */
    public ScenarioDirector(Scenario scenario, String group, Path xmageConfigDir,
                            Map<String, String> usernames, Map<String, String> displayNames,
                            UnaryOperator<String> bareName, UnaryOperator<String> printing,
                            Brain brain, GatedSink gate) {
        this.scenario = scenario;
        this.group = group;
        this.initText = MARKER + "\n" + InitTxt.render(scenario, group, usernames, printing);
        this.initFile = xmageConfigDir.resolve(INIT_FILE);
        this.displayNames = Map.copyOf(displayNames);
        this.bareName = bareName;
        this.brain = brain;
        this.gate = gate;
        this.decide = Executors.newSingleThreadExecutor(
                Thread.ofVirtual().name("scenario-" + group).factory());
    }

    /** The hero's pump; set before the match starts. Starts the setup watchdog. */
    public void attach(SeatPump pump) {
        this.pump = pump;
        Thread.ofVirtual().name("scenario-watchdog-" + group).start(() -> {
            try {
                Thread.sleep(SETUP_TIMEOUT_MILLIS);
            } catch (InterruptedException e) {
                return;
            }
            submit(() -> {
                if (phase != Phase.READY) {
                    problems.add("setup timed out after " + SETUP_TIMEOUT_MILLIS / 1000
                            + " s in phase " + phase);
                    ready();
                }
            });
        });
    }

    /** Whether setup is finished; AI seats switch from passive to their real brain on it. */
    public boolean isReady() {
        return ready;
    }

    @Override
    public void onPrompt(GamePrompt prompt, GameState state) {
        submit(() -> step(prompt, state));
    }

    private void submit(Runnable task) {
        try {
            decide.execute(() -> {
                try {
                    task.run();
                } catch (RuntimeException e) {
                    log.error("scenario {} setup failed in phase {}", scenario.name(), phase, e);
                    problems.add("setup failed in phase " + phase + ": " + e);
                    ready();
                }
            });
        } catch (RejectedExecutionException e) {
            // closed
        }
    }

    private void step(GamePrompt prompt, GameState state) {
        switch (phase) {
            case OPENING -> {
                if (isMainPriority(prompt, state)) {
                    phase = Phase.APPLYING;
                    apply();   // the priority ask stays unanswered: XMage re-fires it after the cheat
                } else {
                    answer(prompt, state);
                }
            }
            case APPLYING -> {
                if (prompt.kind() == GamePrompt.Kind.CHOOSE_OPTION && GROUP_ASK.equals(prompt.message())) {
                    String key = groupKey(prompt);
                    if (key == null) {
                        problems.add("XMage did not offer this game's command group '" + group + "'");
                        ready();
                        return;
                    }
                    phase = Phase.SETTLING;
                    pump.submitAnswer(prompt.promptId(), new Answer.Option(key));
                } else {
                    answer(prompt, state);
                }
            }
            case SETTLING -> {
                if (prompt.kind() != GamePrompt.Kind.PRIORITY) {
                    answer(prompt, state);   // an ask raised by a card the cheat put down
                    return;
                }
                releaseInit();
                problems.addAll(verify(scenario, state, displayNames, bareName));
                phase = Phase.ADVANCING;
                advance(prompt, state);
            }
            case ADVANCING -> advance(prompt, state);
            case READY -> {
                // the browser answers from here on
            }
        }
    }

    private void advance(GamePrompt prompt, GameState state) {
        if (isMainPriority(prompt, state) && state.turn().n() >= startTurnNumber(state)) {
            ready();
        } else {
            answer(prompt, state);
        }
    }

    private void answer(GamePrompt prompt, GameState state) {
        pump.submitAnswer(prompt.promptId(), brain.decide(state, prompt, ctx));
    }

    /** The hero goes first, so their Nth turn is game turn 1 + (N-1) × players. */
    private int startTurnNumber(GameState state) {
        return 1 + (scenario.startTurn() - 1) * state.players().size();
    }

    /** A plain priority ask in the hero's own precombat main with an empty stack. */
    private static boolean isMainPriority(GamePrompt prompt, GameState state) {
        return prompt.kind() == GamePrompt.Kind.PRIORITY
                && prompt.combat() == null
                && state != null && state.turn() != null && state.me() != null
                && state.turn().step() == Step.PRE_MAIN
                && state.me().playerId().equals(state.turn().activePlayerId())
                && (state.stack() == null || state.stack().isEmpty());
    }

    private String groupKey(GamePrompt prompt) {
        for (GamePrompt.Option option : prompt.options()) {
            // XMage renders the entry as "<group> (<n> commands)"; the key is positional
            if (option.text() != null && option.text().startsWith(group + " (")) {
                return option.key();
            }
        }
        return null;
    }

    private void apply() {
        try {
            if (!APPLY.tryAcquire(30, TimeUnit.SECONDS)) {
                throw new IllegalStateException("another scenario game is still applying its board");
            }
            holdsLock = true;
            if (Files.exists(initFile) && !Files.readString(initFile).startsWith(MARKER)) {
                throw new IllegalStateException(initFile + " exists and was not written by the bridge;"
                        + " move it away to use scenarios");
            }
            Files.writeString(initFile, initText);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("interrupted waiting to apply the scenario");
        } catch (IOException e) {
            throw new IllegalStateException("cannot write " + initFile + ": " + e.getMessage(), e);
        }
        log.info("scenario {}: init.txt written ({} commands), requesting the cheat",
                scenario.name(), initText.lines().count() - 2);
        pump.requestCheat();
    }

    private void releaseInit() {
        if (!holdsLock) {
            return;
        }
        try {
            Files.deleteIfExists(initFile);
        } catch (IOException e) {
            log.warn("could not remove {}: {}", initFile, e.toString());
        }
        holdsLock = false;
        APPLY.release();
    }

    private void ready() {
        if (phase == Phase.READY) {
            return;
        }
        phase = Phase.READY;
        releaseInit();
        ready = true;
        ScenarioReady msg = new ScenarioReady(scenario.name(), problems);
        if (problems.isEmpty()) {
            log.info("scenario {} ready", scenario.name());
        } else {
            log.error("scenario {} ready WITH PROBLEMS: {}", scenario.name(), problems);
        }
        pump.handOver(() -> {
            gate.open();
            gate.send(msg);
        });
    }

    /**
     * Every card the scenario asked for that the hero's view of the board does not
     * show. Battlefield, graveyard and exile are checked for every seat; hands only
     * for the hero (opponents' hands are hidden); library, commander and tokens are
     * not checked (not visible by name).
     */
    static List<String> verify(Scenario scenario, GameState state, Map<String, String> displayNames,
                               UnaryOperator<String> bareName) {
        List<String> missing = new ArrayList<>();
        for (Map.Entry<String, Scenario.Seat> e : scenario.seats().entrySet()) {
            String seatName = e.getKey();
            String display = displayNames.get(seatName);
            Player player = state.players().stream()
                    .filter(p -> p.name().equals(display)).findFirst().orElse(null);
            if (player == null) {
                missing.add(seatName + ": no player named '" + display + "' in the game");
                continue;
            }
            Scenario.Seat seat = e.getValue();
            check(missing, seatName, "battlefield", seat.zone(Scenario.Zone.BATTLEFIELD), bareName,
                    player.battlefield().stream().map(Permanent::name).toList());
            check(missing, seatName, "graveyard", seat.zone(Scenario.Zone.GRAVEYARD), bareName,
                    player.graveyard().stream().map(Card::name).toList());
            check(missing, seatName, "exile", seat.zone(Scenario.Zone.EXILE), bareName,
                    player.exile().stream().map(Card::name).toList());
            if (Scenario.HERO.equals(seatName) && state.me() != null) {
                check(missing, seatName, "hand", seat.zone(Scenario.Zone.HAND), bareName,
                        state.me().hand().stream().map(Card::name).toList());
            }
        }
        return missing;
    }

    private static void check(List<String> missing, String seat, String zone,
                              List<Scenario.Entry> wanted, UnaryOperator<String> bareName,
                              List<String> present) {
        Map<String, Integer> want = new HashMap<>();
        for (Scenario.Entry entry : wanted) {
            want.merge(bareName.apply(entry.name()), entry.count(), Integer::sum);
        }
        for (Map.Entry<String, Integer> w : want.entrySet()) {
            long have = present.stream().filter(w.getKey()::equals).count();
            if (have < w.getValue()) {
                missing.add(seat + "." + zone + ": wanted " + w.getValue() + " × " + w.getKey()
                        + ", found " + have);
            }
        }
    }

    @Override
    public void close() {
        decide.shutdownNow();
        // only the decision thread flips holdsLock; after shutdownNow nothing else will
        if (holdsLock) {
            holdsLock = false;
            try {
                Files.deleteIfExists(initFile);
            } catch (IOException ignored) {
            }
            APPLY.release();
        }
    }
}
