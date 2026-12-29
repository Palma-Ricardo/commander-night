package night.bridge.game;

import night.bridge.net.ClientSink;
import night.bridge.proto.TablePinged;
import night.bridge.proto.TablePlaced;
import night.bridge.xmage.SeatSession;
import night.bridge.xmage.XmageGateway;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.LongSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Thin per-game aggregate (design §6): the seat list, the gameId → registry
 * binding, the first-wins game outcome, and the post-game teardown clock.
 * Everything per-seat lives in the pumps; the one thing they share is the table of
 * card positions ({@link TableSpots}).
 */
public final class GameCoordinator {

    private static final Logger log = LoggerFactory.getLogger(GameCoordinator.class);
    private static final Pattern WINNER = Pattern.compile("Player (.+?) is the winner");

    /**
     * XMage 1.4.63's signals that a game was ended by a server error, not by play
     * (protocol §11). The {@code GAME_ERROR} texts open its two crash paths ({@code
     * GameController.endGameWithError} and {@code GameImpl}'s outer catch); the chat
     * line is {@code GameImpl.endWithTechnicalWinner}'s inform, sent on both paths.
     * The non-fatal "Game error occurred" (the game rolls back and goes on) is
     * deliberately absent.
     */
    private static final List<String> SERVER_ERROR_END = List.of(
            "Game stopped due server error",
            "Game end on critical error",
            "Game stopped due critical error, technical winner");

    static final String SERVER_ERROR_REASON = "Game stopped by a server error — no winner";

    public record Seat(String userId, String displayName, SeatSession xmage, SeatPump pump) {
    }

    /**
     * {@code winnerName} is parsed from XMage's GAME_OVER text; null when unknown,
     * and always null after a server-error end, whose "winner" is XMage's technical
     * pick (highest life, then random), not a result.
     */
    public record Outcome(String reason, String winnerName) {
    }

    private final String lobbyCode;
    private final Games games;
    private final XmageGateway gateway;
    private final long postGameGraceMillis;
    private final LongSupplier nanoClock;
    private final List<Seat> seats = new ArrayList<>();
    private final TableSpots spots = new TableSpots();
    private final AtomicBoolean registered = new AtomicBoolean();
    private final AtomicReference<Outcome> outcome = new AtomicReference<>();
    private final AtomicBoolean serverError = new AtomicBoolean();
    private final AtomicInteger finishedSeats = new AtomicInteger();
    private final AtomicBoolean closed = new AtomicBoolean();
    private volatile String registeredGameId;

    public GameCoordinator(String lobbyCode, Games games, XmageGateway gateway,
                           long postGameGraceMillis) {
        this(lobbyCode, games, gateway, postGameGraceMillis, System::nanoTime);
    }

    /** {@code nanoClock} times the seats' ping and move limits; tests inject their own. */
    public GameCoordinator(String lobbyCode, Games games, XmageGateway gateway,
                           long postGameGraceMillis, LongSupplier nanoClock) {
        this.lobbyCode = lobbyCode;
        this.games = games;
        this.gateway = gateway;
        this.postGameGraceMillis = postGameGraceMillis;
        this.nanoClock = nanoClock;
    }

    /** Called by the lobby while assembling the game, before startMatch. */
    public SeatPump addSeat(String userId, String displayName, SeatSession xmage,
                            ClientSink sink, int logRingCapacity, int backfillSend,
                            int keyframeEvery, java.util.function.BooleanSupplier keyframesOnly) {
        SeatPump pump = new SeatPump(xmage.username(), xmage, sink, this, logRingCapacity,
                backfillSend, keyframeEvery, keyframesOnly, nanoClock);
        xmage.sink(pump::onCallback);
        xmage.onDisconnected(pump::onXmageDisconnected);
        seats.add(new Seat(userId, displayName, xmage, pump));
        return pump;
    }

    public List<Seat> seats() {
        return List.copyOf(seats);
    }

    /** Relay a ping to every seat, each on its own pump (protocol §10.1). */
    public void broadcastPing(TablePinged msg) {
        for (Seat seat : seats) {
            seat.pump().deliver(msg);
        }
    }

    TableSpots spots() {
        return spots;
    }

    /** Relay a player's own move or Tidy to every seat, the mover included (protocol §10.2). */
    void broadcastMoved(TablePlaced msg) {
        for (Seat seat : seats) {
            seat.pump().deliver(msg);
        }
    }

    /** Relay the default spots {@code from} assigned; its own seat has them from its own pump. */
    void broadcastDefaults(TablePlaced msg, SeatPump from) {
        for (Seat seat : seats) {
            if (seat.pump() != from) {
                seat.pump().deliver(msg);
            }
        }
    }

    /**
     * XMage username → lobby display name. The wire speaks display names
     * (protocol §2/§6: "waiting for Marta"); XMage usernames are the
     * charset-safe {@code cn_<code>_<n>} the bridge minted. AI seats are not
     * in {@code seats}, so ai_* names pass through unmapped.
     */
    public Map<String, String> displayNames() {
        Map<String, String> names = new HashMap<>();
        for (Seat seat : seats) {
            names.put(seat.xmage().username(), seat.displayName());
        }
        return names;
    }

    public SeatPump pumpFor(String userId) {
        for (Seat seat : seats) {
            if (seat.userId().equals(userId)) {
                return seat.pump();
            }
        }
        return null;
    }

    /** First seat to see START_GAME registers the game for command routing. */
    void gameKnown(UUID gameId) {
        if (registered.compareAndSet(false, true)) {
            registeredGameId = gameId.toString();
            games.register(registeredGameId, this);
            log.info("lobby {} is now game {}", lobbyCode, gameId);
        }
    }

    /** GAME_OVER text is authoritative ("Player X is the winner" / "Game is a draw"). */
    void recordGameOver(String message) {
        if (message == null) {
            return;
        }
        Matcher m = WINNER.matcher(message);
        Outcome o = new Outcome(message, m.find() ? m.group(1) : null);
        if (!outcome.compareAndSet(null, o) && outcome.get().winnerName() == null && o.winnerName() != null) {
            outcome.set(o); // upgrade a winner-less END_GAME_INFO outcome
        }
    }

    /** Per-seat phrasing ("You lost the game…") — fallback when GAME_OVER hasn't landed. */
    void recordEndInfo(String gameInfo) {
        if (gameInfo != null) {
            outcome.compareAndSet(null, new Outcome(gameInfo, null));
        }
    }

    /** Whether {@code text} (a GAME_ERROR payload or a game chat line) says the game died. */
    static boolean endsGameOnError(String text) {
        return text != null && SERVER_ERROR_END.stream().anyMatch(text::contains);
    }

    /** Any seat saw a server-error end; every seat's game.over then names no winner. */
    void recordServerError() {
        if (serverError.compareAndSet(false, true)) {
            log.warn("lobby {}: game ended by an XMage server error — reporting no winner", lobbyCode);
        }
    }

    Outcome outcome() {
        if (serverError.get()) {
            return new Outcome(SERVER_ERROR_REASON, null);
        }
        Outcome o = outcome.get();
        return o != null ? o : new Outcome("Game over", null);
    }

    /** Whether every human seat has emitted its game.over. */
    public boolean over() {
        return !seats.isEmpty() && finishedSeats.get() >= seats.size();
    }

    /**
     * A seat reached end-of-life: game over (pump finish()) or lost for good
     * (recovery exhausted, design §5). When the last seat does, start the
     * post-game grace clock (design §6) — chat and resume stay live until it
     * fires. Counting lost seats too is what keeps a game with an abandoned
     * seat from leaking its XMage sessions and registry entry forever.
     */
    void seatFinished() {
        if (finishedSeats.incrementAndGet() != seats.size()) {
            return;
        }
        log.info("game {} over for all seats — teardown in {}s",
                registeredGameId, postGameGraceMillis / 1000);
        Thread.ofVirtual().name("teardown-" + lobbyCode).start(() -> {
            try {
                Thread.sleep(postGameGraceMillis);
            } catch (InterruptedException e) {
                return;
            }
            close();
        });
    }

    /**
     * Idempotent teardown: forget the game (further commands/resume →
     * UNKNOWN_GAME / RESUME_FAILED), stop the pumps, release XMage sessions.
     * Also the lobby's bail-out path when table setup fails mid-launch.
     */
    public void close() {
        if (!closed.compareAndSet(false, true)) {
            return;
        }
        if (registeredGameId != null) {
            games.unregister(registeredGameId);
            log.info("game {} torn down", registeredGameId);
        }
        for (Seat seat : seats) {
            seat.pump().close();
            gateway.release(seat.xmage());
        }
    }
}
