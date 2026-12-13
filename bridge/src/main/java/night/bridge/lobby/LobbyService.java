package night.bridge.lobby;

import mage.cards.decks.DeckCardLists;
import mage.cards.repository.CardInfo;
import night.bridge.ai.Brain;
import night.bridge.ai.BudgetedBrain;
import night.bridge.ai.FirstLegalMoveBrain;
import night.bridge.ai.HeuristicBrain;
import night.bridge.config.Config;
import night.bridge.game.AiSeatDriver;
import night.bridge.game.GameCoordinator;
import night.bridge.game.Games;
import night.bridge.game.SeatPump;
import night.bridge.lobby.deck.DeckImport;
import night.bridge.lobby.deck.DeckImporter;
import night.bridge.net.ClientSink;
import night.bridge.net.GatedSink;
import night.bridge.net.SessionRegistry;
import night.bridge.proto.Ack;
import night.bridge.proto.ClientMsg;
import night.bridge.proto.Err;
import night.bridge.proto.ErrorCode;
import night.bridge.proto.LobbyCreate;
import night.bridge.proto.LobbyDeck;
import night.bridge.proto.LobbyJoin;
import night.bridge.proto.LobbyReady;
import night.bridge.proto.LobbyStart;
import night.bridge.proto.LobbyState;
import night.bridge.proto.ServerMsg;
import night.bridge.ai.PassiveBrain;
import night.bridge.lobby.deck.CardDb;
import night.bridge.scenario.Printings;
import night.bridge.scenario.Scenario;
import night.bridge.scenario.ScenarioDirector;
import night.bridge.scenario.ScenarioLoader;
import night.bridge.scenario.StubDeck;
import night.bridge.xmage.SeatSession;
import night.bridge.xmage.TableRecipe;
import night.bridge.xmage.XmageGateway;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import java.util.stream.Stream;

/**
 * Lobbies: code → seats → game (design §9). All lobby state is owned by one
 * single-thread executor (design §4); handlers reply through the caller's
 * connection and broadcast lobby.state through per-user sinks.
 */
public final class LobbyService implements AutoCloseable {

    private static final Logger log = LoggerFactory.getLogger(LobbyService.class);

    /** No 0/O/1/I — the code is read aloud across a room (design §9). */
    private static final String ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    private static final int CODE_LENGTH = 6;
    private static final int SEATS = 4;
    private static final long IDLE_EXPIRY_MILLIS = 4L * 60 * 60 * 1000;

    private final ExecutorService exec = Executors.newSingleThreadExecutor(
            Thread.ofVirtual().name("lobby").factory());
    private final SecureRandom random = new SecureRandom();
    private final Map<String, Lobby> byCode = new HashMap<>();
    private final Map<String, Lobby> byUser = new HashMap<>();

    private final SessionRegistry registry;
    private final XmageGateway gateway;
    private final Games games;
    private final Config config;

    private static final class SeatEntry {
        final String userId;
        final String name;
        DeckImport deck;
        boolean ready;

        SeatEntry(String userId, String name) {
            this.userId = userId;
            this.name = name;
        }
    }

    /** Scenario games kept alive at once; creating one more retires the oldest. */
    private static final int MAX_SCENARIO_GAMES = 4;
    private static final java.util.concurrent.atomic.AtomicLong CREATED = new java.util.concurrent.atomic.AtomicLong();

    private static final class Lobby {
        final String code;
        final String hostUserId;
        final LinkedHashMap<String, SeatEntry> seats = new LinkedHashMap<>();
        boolean started;
        /** Scenario harness: set at create; the lobby launches it when the host joins. */
        Scenario scenario;
        /** Set at launch; the recovery-join path resolves seats through it (design §10). */
        GameCoordinator game;
        long lastTouch = System.currentTimeMillis();
        /** Creation order, for retiring the oldest scenario game first. */
        final long created = CREATED.incrementAndGet();

        Lobby(String code, String hostUserId) {
            this.code = code;
            this.hostUserId = hostUserId;
        }
    }

    public LobbyService(SessionRegistry registry, XmageGateway gateway, Games games, Config config) {
        this.registry = registry;
        this.gateway = gateway;
        this.games = games;
        this.config = config;
    }

    /** Jetty-thread entry; {@code reply} is the calling connection's send queue. */
    public void handle(String userId, ClientMsg cmd, Consumer<ServerMsg> reply) {
        exec.execute(() -> {
            try {
                dispatch(userId, cmd, reply);
            } catch (Exception e) {
                log.error("lobby command {} failed", cmd.getClass().getSimpleName(), e);
                reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "internal lobby error"));
            }
            sweepIdle();
        });
    }

    private void dispatch(String userId, ClientMsg cmd, Consumer<ServerMsg> reply) {
        switch (cmd) {
            case LobbyCreate c -> create(userId, c, reply);
            case LobbyJoin c -> join(userId, c, reply);
            case LobbyDeck c -> deck(userId, c, reply);
            case LobbyReady c -> ready(userId, c, reply);
            case LobbyStart c -> start(userId, c, reply);
            default -> reply.accept(Err.re(cmd.id(), ErrorCode.BAD_MESSAGE,
                    "not a lobby command: " + cmd.getClass().getSimpleName()));
        }
    }

    private void create(String userId, LobbyCreate cmd, Consumer<ServerMsg> reply) {
        if (!LobbyCreate.FORMAT_COMMANDER_FFA.equals(cmd.format())) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE,
                    "unsupported format '" + cmd.format() + "' (v1 speaks commander-ffa)"));
            return;
        }
        Lobby existing = byUser.get(userId);
        if (existing != null && existing.scenario != null && cmd.scenario() != null) {
            // Reloading a scenario page asks for the scenario again. The previous run is
            // a throwaway: tear its game down now (it would otherwise sit on four XMage
            // sessions until the bridge restarts) and forget the lobby.
            retireScenario(existing, "its host asked for another");
            existing = null;
        }
        if (existing != null && !existing.started) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "already in a lobby"));
            return;
        }
        Scenario scenario = null;
        if (cmd.scenario() != null) {
            if (!config.scenarios().enabled()) {
                reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE,
                        "scenarios are not enabled on this bridge (scenarios.enabled)"));
                return;
            }
            try {
                scenario = ScenarioLoader.load(Path.of(config.scenarios().dir()), cmd.scenario(),
                        LobbyService::cardExists);
            } catch (ScenarioLoader.ScenarioException e) {
                reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, e.getMessage()));
                return;
            }
        }
        // a started lobby no longer holds its members (protocol §5) — this is the rematch flow
        String code = mintCode();
        if (scenario != null) {
            // Every test run and every screenshot is a new browser session, so the
            // "host's next scenario" rule above never sees them. Keep the newest few.
            List<Lobby> running = new ArrayList<>();
            for (Lobby l : byCode.values()) {
                if (l.scenario != null) {
                    running.add(l);
                }
            }
            running.sort(Comparator.comparingLong(l -> l.created));
            for (int i = 0; i <= running.size() - MAX_SCENARIO_GAMES; i++) {
                retireScenario(running.get(i), "more than " + MAX_SCENARIO_GAMES + " scenarios running");
            }
        }
        Lobby lobby = new Lobby(code, userId);
        lobby.scenario = scenario;
        byCode.put(code, lobby);
        byUser.put(userId, lobby);
        log.info("lobby {} created by {}", code, userId);
        reply.accept(new Ack(cmd.id()));
        broadcast(lobby); // the creator learns the code from this lobby.state
    }

    private void join(String userId, LobbyJoin cmd, Consumer<ServerMsg> reply) {
        Lobby lobby = byCode.get(cmd.code() == null ? "" : cmd.code().toUpperCase(Locale.ROOT));
        if (lobby == null) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "no lobby with that code"));
            return;
        }
        lobby.lastTouch = System.currentTimeMillis();
        String name = cmd.displayName() == null ? "" : cmd.displayName().strip();
        if (lobby.seats.containsKey(userId)) {
            // The seat is keyed by userId — the name is redundant here, so a
            // blank one must not block a re-bind (design §9).
            reply.accept(new Ack(cmd.id()));
            if (lobby.started) {
                // Same session re-joining its running game — replay it (protocol §14).
                resumeSeat(lobby.game, userId, lobby.code);
            } else {
                // Pre-game reconnect: same session re-binding to its seat (design §9).
                broadcast(lobby);
            }
            return;
        }
        if (name.isEmpty()) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "displayName must not be empty"));
            return;
        }
        if (lobby.started) {
            // Lost-token recovery (design §10): a displayName matching a seated
            // player re-binds that seat to the caller's session, then replays.
            SeatEntry seat = lobby.seats.values().stream()
                    .filter(s -> s.name.equalsIgnoreCase(name))
                    .findFirst().orElse(null);
            if (seat == null) {
                reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE,
                        "game already started (and no seated player is named '" + name + "')"));
                return;
            }
            GameCoordinator game = lobby.game;
            String code = lobby.code;
            log.info("recovery join: '{}' reclaims seat {} in lobby {}", name, seat.userId, code);
            reply.accept(new Ack(cmd.id()));
            registry.adopt(userId, seat.userId, () -> resumeSeat(game, seat.userId, code));
            return;
        }
        Lobby elsewhere = byUser.get(userId);
        if (elsewhere != null && elsewhere != lobby && !elsewhere.started) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "already in another lobby"));
            return;
        }
        boolean nameTaken = lobby.seats.values().stream()
                .anyMatch(s -> s.name.equalsIgnoreCase(name));
        if (nameTaken) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "that name is already seated"));
            return;
        }
        if (lobby.seats.size() >= SEATS) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "lobby is full"));
            return;
        }
        if (lobby.scenario != null && !userId.equals(lobby.hostUserId)) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE,
                    "a scenario lobby seats only its host"));
            return;
        }
        lobby.seats.put(userId, new SeatEntry(userId, name));
        byUser.put(userId, lobby);
        log.info("{} ('{}') joined lobby {}", userId, name, lobby.code);
        if (lobby.scenario != null) {
            launchScenario(lobby, cmd.id(), reply);   // acks (or errors) the join itself
            return;
        }
        reply.accept(new Ack(cmd.id()));
        broadcast(lobby);
    }

    private void deck(String userId, LobbyDeck cmd, Consumer<ServerMsg> reply) {
        SeatEntry seat = seatOf(userId);
        if (seat == null) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "join a lobby seat first"));
            return;
        }
        if (cmd.content() == null || cmd.content().isBlank()) {
            reply.accept(Err.re(cmd.id(), ErrorCode.DECK_INVALID, "deck content is empty"));
            return;
        }
        Lobby lobby = byUser.get(userId);
        if (lobby.started) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "game already started"));
            return;
        }
        lobby.lastTouch = System.currentTimeMillis();
        // Synchronous, on the lobby executor (design §4). An unrecognised format and
        // unsniffable text both come back as deck problems rather than command errors
        // (protocol §5), so the lobby renders them inline like every other diagnostic.
        seat.deck = DeckImporter.parse(cmd.format(), cmd.content());
        seat.ready = false; // a new deck resets readiness
        reply.accept(new Ack(cmd.id()));
        broadcast(lobby);
    }

    private void ready(String userId, LobbyReady cmd, Consumer<ServerMsg> reply) {
        SeatEntry seat = seatOf(userId);
        if (seat == null) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "join a lobby seat first"));
            return;
        }
        if (cmd.ready() && (seat.deck == null || !seat.deck.valid())) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "submit a valid deck before readying"));
            return;
        }
        Lobby lobby = byUser.get(userId);
        if (lobby.started) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "game already started"));
            return;
        }
        lobby.lastTouch = System.currentTimeMillis();
        seat.ready = cmd.ready();
        reply.accept(new Ack(cmd.id()));
        broadcast(lobby);
    }

    private void start(String userId, LobbyStart cmd, Consumer<ServerMsg> reply) {
        Lobby lobby = byUser.get(userId);
        if (lobby == null) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "not in a lobby"));
            return;
        }
        if (!lobby.hostUserId.equals(userId)) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "only the host starts the game"));
            return;
        }
        if (lobby.started) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "game already started"));
            return;
        }
        if (lobby.seats.isEmpty()) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, "no seated players"));
            return;
        }
        for (SeatEntry seat : lobby.seats.values()) {
            if (!seat.ready) {
                reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE,
                        "'" + seat.name + "' is not ready"));
                return;
            }
        }
        int aiSeats = cmd.wantsAiFill() ? SEATS - lobby.seats.size() : 0;
        if (lobby.seats.size() + aiSeats < 2) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE,
                    "need at least 2 players — seat more humans or start with fillAI:true"));
            return;
        }
        launch(lobby, aiSeats, cmd, reply);
    }

    /**
     * The lobby → game transition: one XMage session per human seat, then the
     * spike recipe (design §9). Runs on the lobby executor — table setup takes
     * ~a second against a local server and games start rarely (design §9 accepts
     * this serialization).
     */
    private void launch(Lobby lobby, int aiSeats, LobbyStart cmd, Consumer<ServerMsg> reply) {
        List<DeckCardLists> aiDeckList;
        try {
            aiDeckList = aiDecks(aiSeats);
        } catch (IllegalStateException e) {
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE, e.getMessage()));
            return;
        }
        GameCoordinator coordinator = new GameCoordinator(lobby.code, games, gateway,
                config.postGameGraceSecs() * 1000L);
        List<TableRecipe.HumanSeat> recipeSeats = new ArrayList<>();
        long launchMillis = System.currentTimeMillis();
        int n = 0;
        for (SeatEntry seat : lobby.seats.values()) {
            n++;
            SeatSession session = gateway.connectSeat("cn_" + lobby.code + "_" + n);
            if (session == null) {
                coordinator.close();
                reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE,
                        "cannot reach the game server — try again in a moment"));
                return;
            }
            tap(session, config, lobby.code, launchMillis);
            String userId = seat.userId;
            coordinator.addSeat(userId, seat.name, session,
                    registry.sinkFor(userId), config.logBackfill().buffer(),
                    config.logBackfill().send(), config.keyframeEvery(),
                    () -> registry.keyframesOnly(userId));
            recipeSeats.add(new TableRecipe.HumanSeat(session, seat.deck.deck()));
        }
        // Fill remaining seats with bridge-hosted AI: an ordinary HUMAN XMage
        // session whose prompts a Brain answers in-JVM. No server-side COMPUTER_MAD,
        // so no AI-simulation think-time and no per-node Game-clone GC (the two
        // long-standing AI pains). Humans seat first, so a human stays the recipe host.
        // A per-decision time budget guards against a heavier future brain hanging
        // on a pathological board: if HeuristicBrain overruns, the seat degrades to
        // the tested first-legal play for that one decision instead of freezing.
        Brain brain = new BudgetedBrain(
                new HeuristicBrain(), new FirstLegalMoveBrain(), BudgetedBrain.DEFAULT_BUDGET);
        for (int k = 1; k <= aiSeats; k++) {
            String label = "cn_" + lobby.code + "_ai" + k;
            SeatSession session = gateway.connectSeat(label);
            if (session == null) {
                coordinator.close();
                reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE,
                        "cannot reach the game server — try again in a moment"));
                return;
            }
            tap(session, config, lobby.code, launchMillis);
            SeatPump pump = coordinator.addSeat("ai:" + lobby.code + ":" + k, "AI " + k, session,
                    ClientSink.NONE, config.logBackfill().buffer(),
                    config.logBackfill().send(), config.keyframeEvery(), () -> true);
            pump.driver(new AiSeatDriver(label, brain, pump));
            recipeSeats.add(new TableRecipe.HumanSeat(session, aiDeckList.get(k - 1)));
        }
        try {
            TableRecipe.createAndStart("Commander Night " + lobby.code, recipeSeats);
        } catch (TableRecipe.RecipeException e) {
            coordinator.close();
            reply.accept(Err.re(cmd.id(), ErrorCode.LOBBY_STATE,
                    "table setup failed at step: " + e.getMessage()));
            return;
        }
        lobby.started = true;
        lobby.game = coordinator;
        log.info("lobby {} started: {} human(s) + {} AI", lobby.code, lobby.seats.size(), aiSeats);
        reply.accept(new Ack(cmd.id()));
        broadcast(lobby);
    }

    /**
     * A scenario game is a throwaway: tear it down (it holds four XMage sessions)
     * and forget its lobby.
     */
    private void retireScenario(Lobby lobby, String why) {
        log.info("lobby {} (scenario '{}') retired: {}", lobby.code, lobby.scenario.name(), why);
        if (lobby.game != null) {
            lobby.game.close();
        }
        byCode.remove(lobby.code);
        for (SeatEntry seat : lobby.seats.values()) {
            byUser.remove(seat.userId, lobby);
        }
        byUser.remove(lobby.hostUserId, lobby);
    }

    private static boolean cardExists(String name) {
        return !CardDb.cards().findCards(name).isEmpty();
    }

    /** The name to hand XMage's cheat: one fixed printing per card ({@link Printings}). */
    private static String pinPrinting(String name) {
        List<Printings.Printing> rows = new ArrayList<>();
        for (CardInfo c : CardDb.cards().findCards(name)) {
            rows.add(new Printings.Printing(c.getSetCode(), c.getCardNumber()));
        }
        // no rows: the scenario already wrote SET-Name itself
        return rows.isEmpty() ? name : Printings.pin(name, rows);
    }

    /**
     * Scenario harness (docs/plans/2026-12-12-scenario-harness.md §5): the host of
     * a scenario lobby just took its seat, so start the game now. The host is the
     * hero; the scenario's AI seats fill the rest. The hero's browser sits behind a
     * closed sink until the {@link ScenarioDirector} has built the board.
     *
     * <p>Refused unless the XMage server is in test mode: the stub decks are not
     * legal outside it, and the cheat that builds the board does not exist.
     */
    private void launchScenario(Lobby lobby, String cmdId, Consumer<ServerMsg> reply) {
        Scenario scenario = lobby.scenario;
        SeatEntry hero = lobby.seats.values().iterator().next();
        String failure = startScenario(lobby, scenario, hero);
        if (failure != null) {
            // leave nothing behind, so the host can fix the cause and try again
            byCode.remove(lobby.code);
            byUser.remove(hero.userId, lobby);
            reply.accept(Err.re(cmdId, ErrorCode.LOBBY_STATE, failure));
            return;
        }
        lobby.started = true;
        log.info("lobby {} started scenario '{}' with {} AI seat(s)", lobby.code, scenario.name(),
                scenario.aiSeats().size());
        reply.accept(new Ack(cmdId));
        broadcast(lobby);
    }

    /** Returns null on success, else why the scenario could not start. */
    private String startScenario(Lobby lobby, Scenario scenario, SeatEntry hero) {
        Map<String, DeckCardLists> decks = new LinkedHashMap<>();
        for (Map.Entry<String, Scenario.Seat> e : scenario.seats().entrySet()) {
            String deckFile = e.getValue().deck();
            if (deckFile == null) {
                decks.put(e.getKey(), StubDeck.build());
                continue;
            }
            try {
                DeckImport parsed = DeckImporter.parse(LobbyDeck.FORMAT_AUTO,
                        Files.readString(Path.of(deckFile)));
                if (!parsed.valid()) {
                    return "scenario deck " + deckFile + " is invalid: " + parsed.problems();
                }
                decks.put(e.getKey(), parsed.deck());
            } catch (IOException ex) {
                return "cannot read scenario deck " + deckFile;
            }
        }
        long launchMillis = System.currentTimeMillis();
        GameCoordinator coordinator = new GameCoordinator(lobby.code, games, gateway,
                config.postGameGraceSecs() * 1000L);
        String heroUser = "cn_" + lobby.code + "_1";
        SeatSession heroSession = gateway.connectSeat(heroUser);
        if (heroSession == null) {
            coordinator.close();
            return "cannot reach the game server — try again in a moment";
        }
        if (!heroSession.session().isTestMode()) {
            gateway.release(heroSession);
            coordinator.close();
            return "scenarios need an XMage server started with -Dxmage.testMode=true";
        }
        tap(heroSession, config, lobby.code, launchMillis);

        Map<String, String> usernames = new LinkedHashMap<>();
        Map<String, String> displayNames = new LinkedHashMap<>();
        usernames.put(Scenario.HERO, heroUser);
        displayNames.put(Scenario.HERO, hero.name);
        List<String> aiSeats = scenario.aiSeats();
        for (int k = 1; k <= aiSeats.size(); k++) {
            usernames.put(aiSeats.get(k - 1), "cn_" + lobby.code + "_ai" + k);
            displayNames.put(aiSeats.get(k - 1), "AI " + k);
        }
        Brain passive = new PassiveBrain(hero.name, Set.of(StubDeck.BASIC));
        GatedSink gate = new GatedSink(registry.sinkFor(hero.userId));
        ScenarioDirector director = new ScenarioDirector(scenario, "night-" + lobby.code,
                Path.of(config.scenarios().xmageConfigDir()), usernames, displayNames,
                name -> ScenarioLoader.bareName(name, LobbyService::cardExists),
                LobbyService::pinPrinting, passive, gate);
        String heroUserId = hero.userId;
        SeatPump heroPump = coordinator.addSeat(heroUserId, hero.name, heroSession, gate,
                config.logBackfill().buffer(), config.logBackfill().send(), config.keyframeEvery(),
                () -> registry.keyframesOnly(heroUserId));
        heroPump.driver(director);
        director.attach(heroPump);

        List<TableRecipe.HumanSeat> recipeSeats = new ArrayList<>();
        recipeSeats.add(new TableRecipe.HumanSeat(heroSession, decks.get(Scenario.HERO)));
        // AI seats stay passive until the board is built, whatever they play afterwards:
        // the opening's starting-player answer and an undisturbed board depend on it.
        Brain real = new BudgetedBrain(
                new HeuristicBrain(), new FirstLegalMoveBrain(), BudgetedBrain.DEFAULT_BUDGET);
        Brain aiBrain = !scenario.heuristicOpponents() ? passive
                : (state, prompt, ctx) -> (director.isReady() ? real : passive).decide(state, prompt, ctx);
        for (int k = 1; k <= aiSeats.size(); k++) {
            String label = usernames.get(aiSeats.get(k - 1));
            SeatSession session = gateway.connectSeat(label);
            if (session == null) {
                coordinator.close();
                return "cannot reach the game server — try again in a moment";
            }
            tap(session, config, lobby.code, launchMillis);
            SeatPump pump = coordinator.addSeat("ai:" + lobby.code + ":" + k, "AI " + k, session,
                    ClientSink.NONE, config.logBackfill().buffer(),
                    config.logBackfill().send(), config.keyframeEvery(), () -> true);
            pump.driver(new AiSeatDriver(label, aiBrain, pump));
            recipeSeats.add(new TableRecipe.HumanSeat(session, decks.get(aiSeats.get(k - 1))));
        }
        try {
            TableRecipe.createAndStart("Commander Night " + lobby.code, recipeSeats);
        } catch (TableRecipe.RecipeException e) {
            coordinator.close();
            return "table setup failed at step: " + e.getMessage();
        }
        lobby.game = coordinator;
        return null;
    }

    /** Attach the per-seat callback tap when enabled (design §12). */
    private static void tap(SeatSession session, Config config, String code, long launchMillis) {
        if (config.callbackTap()) {
            session.tap(night.bridge.xmage.CallbackTap.open(
                    Path.of("logs", "tap"),
                    code + "-" + launchMillis + "-" + session.username()));
        }
    }

    /** Deck-format file extensions the AI deck loader reads (auto-detected content). */
    private static final Set<String> DECK_SUFFIXES =
            Set.of(".dck", ".moxfield", ".mox", ".mtgo", ".txt", ".dec");

    /**
     * Decks for the bridge-AI fill seats, loaded from {@code sampleDecksDir} (any
     * supported deck format, auto-detected). The pool is shuffled and dealt
     * without replacement, so no deck appears twice in one game while there are
     * at least as many decks as AI seats (the committed pool is the five
     * Foundations Commander precons vs. at most three AI seats); it only cycles
     * if the pool is smaller than the seat count.
     */
    private List<DeckCardLists> aiDecks(int n) {
        if (n == 0) {
            return List.of();
        }
        List<DeckCardLists> pool = new ArrayList<>();
        Path dir = Path.of(config.sampleDecksDir());
        try (Stream<Path> files = Files.list(dir)) {
            for (Path file : files.filter(LobbyService::looksLikeDeck).toList()) {
                DeckImport parsed = DeckImporter.parse(LobbyDeck.FORMAT_AUTO, Files.readString(file));
                if (parsed.valid()) {
                    pool.add(parsed.deck());
                } else {
                    log.warn("AI deck {} skipped: {}", file.getFileName(), parsed.problems());
                }
            }
        } catch (IOException e) {
            throw new IllegalStateException("cannot read AI decks from " + dir, e);
        }
        if (pool.isEmpty()) {
            throw new IllegalStateException("no usable decks in " + dir + " for AI seats");
        }
        Collections.shuffle(pool, random);
        List<DeckCardLists> picked = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            picked.add(pool.get(i % pool.size()));
        }
        return picked;
    }

    private static boolean looksLikeDeck(Path file) {
        String name = file.getFileName().toString().toLowerCase(Locale.ROOT);
        return DECK_SUFFIXES.stream().anyMatch(name::endsWith);
    }

    private SeatEntry seatOf(String userId) {
        Lobby lobby = byUser.get(userId);
        return lobby == null ? null : lobby.seats.get(userId);
    }

    /**
     * Replays a seat for a recovered/re-joined session (protocol §14). Runs on
     * the lobby executor or the registry executor (adopt's continuation) —
     * {@code pump.resume} is a thread-safe enqueue either way.
     */
    private void resumeSeat(GameCoordinator game, String seatUserId, String code) {
        SeatPump pump = game == null ? null : game.pumpFor(seatUserId);
        if (pump == null || !pump.resume(-1)) {
            // torn down (or never launched) — the joiner keeps lobby.state only
            log.info("resume for seat {} in lobby {}: game is gone", seatUserId, code);
        }
    }

    /**
     * Import result → wire deck info (protocol §5). {@code DeckInfo.format} is a bare
     * {@code String} — {@code proto} cannot depend on this package — so the only thing
     * keeping it to §5's three literals is that it always comes from
     * {@link night.bridge.lobby.deck.DeckFormat#wire()}; never {@code name()},
     * {@code toString()}, or an echo of the client's request. {@code format} is null on
     * {@link DeckImporter}'s early-failure paths (unreadable format request, unsniffable
     * text), which is exactly §5's "absent when no syntax could be established" — so it
     * is null-checked rather than dereferenced. Empty-means-absent normalization is
     * {@code DeckInfo}'s own job and is deliberately not repeated here.
     *
     * <p>Package-private and static for {@code LobbyDeckInfoTest}: a wrong spelling here
     * is caught by the strict codec only in dev/test, and would ship silently in prod.
     */
    static LobbyState.DeckInfo deckInfo(DeckImport imp) {
        return new LobbyState.DeckInfo(
                imp.valid(),
                imp.commander(),
                imp.cards(),
                imp.format() == null ? null : imp.format().wire(),
                imp.problems(),
                imp.warnings());
    }

    private void broadcast(Lobby lobby) {
        List<LobbyState.Seat> seats = new ArrayList<>();
        for (SeatEntry s : lobby.seats.values()) {
            seats.add(new LobbyState.Seat(s.userId, s.name,
                    s.deck == null ? null : deckInfo(s.deck), s.ready));
        }
        LobbyState state = new LobbyState(lobby.code, lobby.hostUserId, seats);
        registry.sinkFor(lobby.hostUserId).send(state);
        for (SeatEntry s : lobby.seats.values()) {
            if (!s.userId.equals(lobby.hostUserId)) {
                registry.sinkFor(s.userId).send(state);
            }
        }
    }

    private String mintCode() {
        while (true) {
            StringBuilder sb = new StringBuilder(CODE_LENGTH);
            for (int i = 0; i < CODE_LENGTH; i++) {
                sb.append(ALPHABET.charAt(random.nextInt(ALPHABET.length())));
            }
            String code = sb.toString();
            if (!byCode.containsKey(code)) {
                return code;
            }
        }
    }

    /**
     * Un-started lobbies idle for 4 h evaporate (design §9); started lobbies
     * follow once their game is over (they only outlive the game to serve
     * recovery joins, which touch {@code lastTouch}).
     */
    private void sweepIdle() {
        long cutoff = System.currentTimeMillis() - IDLE_EXPIRY_MILLIS;
        Iterator<Lobby> it = byCode.values().iterator();
        while (it.hasNext()) {
            Lobby lobby = it.next();
            boolean expirable = !lobby.started || (lobby.game != null && lobby.game.over());
            if (expirable && lobby.lastTouch < cutoff) {
                log.info("lobby {} expired after 4h idle", lobby.code);
                it.remove();
                byUser.remove(lobby.hostUserId, lobby);
                for (String uid : lobby.seats.keySet()) {
                    byUser.remove(uid, lobby);
                }
            }
        }
    }

    @Override
    public void close() {
        exec.close();
    }
}
