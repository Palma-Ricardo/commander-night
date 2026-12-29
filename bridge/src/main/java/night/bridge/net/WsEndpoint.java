package night.bridge.net;

import io.javalin.Javalin;
import io.javalin.websocket.WsConfig;
import night.bridge.game.GameCoordinator;
import night.bridge.game.Games;
import night.bridge.game.SeatPump;
import night.bridge.lobby.LobbyService;
import night.bridge.proto.ChatSend;
import night.bridge.proto.ClientMsg;
import night.bridge.proto.Err;
import night.bridge.proto.ErrorCode;
import night.bridge.proto.GameAction;
import night.bridge.proto.GameAnswer;
import night.bridge.proto.GameResync;
import night.bridge.proto.Hello;
import night.bridge.proto.LobbyCreate;
import night.bridge.proto.LobbyDeck;
import night.bridge.proto.LobbyJoin;
import night.bridge.proto.LobbyReady;
import night.bridge.proto.LobbyStart;
import night.bridge.proto.PingTarget;
import night.bridge.proto.ServerMsg;
import night.bridge.proto.TableMove;
import night.bridge.proto.TablePing;
import night.bridge.proto.TableTidy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * The bridge's HTTP/WS face: {@code /ws} (protocol v1) and {@code /healthz}
 * (design §12). Jetty threads never touch bridge state — they decode and
 * route: {@code lobby.*} to the lobby executor, {@code game.*}, chat and {@code table.*}
 * to the target seat pump (design §4); replies go out through each connection's own send
 * queue.
 */
public final class WsEndpoint {

    private static final Logger log = LoggerFactory.getLogger(WsEndpoint.class);

    private final Codec codec;
    private final SessionRegistry registry;
    private final LobbyService lobby;
    private final Games games;
    private final Supplier<Map<String, Object>> xmageHealth;
    private final Map<String, Conn> conns = new ConcurrentHashMap<>();

    public WsEndpoint(Codec codec, SessionRegistry registry, LobbyService lobby,
                      Games games, Supplier<Map<String, Object>> xmageHealth) {
        this.codec = codec;
        this.registry = registry;
        this.lobby = lobby;
        this.games = games;
        this.xmageHealth = xmageHealth;
    }

    /** Builds the Javalin app (not yet started — callers pick host/port). */
    public Javalin buildApp() {
        Javalin app = Javalin.create(cfg -> {
            cfg.showJavalinBanner = false;
            cfg.jetty.modifyWebSocketServletFactory(ws -> {
                // Keepalive is server pings (below); the timeout only reaps dead peers.
                ws.setIdleTimeout(Duration.ofMinutes(5));
                // Command frames are small; the ceiling exists for deck uploads.
                ws.setMaxTextMessageSize(256 * 1024);
            });
        });
        app.get("/healthz", ctx -> ctx.json(Map.of(
                "up", true,
                "xmage", xmageHealth.get())));
        app.ws("/ws", this::configureWs);
        return app;
    }

    private void configureWs(WsConfig ws) {
        ws.onConnect(ctx -> {
            ctx.enableAutomaticPings(15, TimeUnit.SECONDS);
            conns.put(ctx.sessionId(), new Conn(ctx, codec));
        });
        ws.onMessage(ctx -> {
            Conn conn = conns.get(ctx.sessionId());
            if (conn != null) {
                route(conn, ctx.message());
            }
        });
        ws.onBinaryMessage(ctx -> {
            Conn conn = conns.get(ctx.sessionId());
            if (conn != null) {
                conn.send(Err.of(ErrorCode.BAD_MESSAGE, "binary frames are not part of protocol v1"));
            }
        });
        ws.onClose(ctx -> {
            Conn conn = conns.remove(ctx.sessionId());
            if (conn != null) {
                conn.shutdown();
                registry.disconnected(conn);
            }
        });
        ws.onError(ctx -> log.warn("ws error on {}: {}", ctx.sessionId(),
                ctx.error() == null ? "unknown" : ctx.error().toString()));
    }

    private void route(Conn conn, String frame) {
        switch (codec.decode(frame)) {
            case Codec.Decoded.Bad(String reason, String re) ->
                    conn.send(new Err(re, ErrorCode.BAD_MESSAGE, reason, null));
            case Codec.Decoded.Ignored(String t) ->
                    // §3 forward compatibility — includes v1 commands from later milestones.
                    log.info("ignoring message type '{}' from {}", t, conn.id());
            case Codec.Decoded.Ok(Hello hello) -> registry.hello(conn, hello);
            case Codec.Decoded.Ok(ClientMsg cmd) -> command(conn, cmd);
        }
    }

    /**
     * Every post-hello command passes the same two gates: a session must
     * exist, and the command id must be new (protocol §14 idempotency — a
     * replayed id re-sends the recorded reply, a duplicate racing its
     * original is dropped). The reply consumer records into the cache on the
     * owning executor, whichever one that is. {@code table.ping} and {@code
     * table.move} pass only the first gate (§10.1, §10.2).
     */
    private void command(Conn conn, ClientMsg cmd) {
        String userId = conn.userId();
        if (userId == null) {
            conn.send(Err.re(cmd.id(), ErrorCode.AUTH_FAILED, "send session.hello first"));
            return;
        }
        if (cmd instanceof TablePing ping) {
            // no idempotency record: ping spam must not evict real command replies
            tablePing(userId, ping, conn::send);
            return;
        }
        if (cmd instanceof TableMove move) {
            // nor must a drag's stream of moves
            SeatPump pump = pumpFor(userId, move.id(), move.gameId(), conn::send);
            if (pump != null) {
                pump.move(move, conn::send);
            }
            return;
        }
        IdemCache cache = registry.idemFor(userId);
        switch (cache.check(cmd.id())) {
            case IdemCache.Check.Replay(ServerMsg recorded) -> {
                log.debug("command {} retried — replaying recorded reply", cmd.id());
                conn.send(recorded);
                return;
            }
            case IdemCache.Check.InFlight() -> {
                log.debug("command {} duplicated while in flight — dropped", cmd.id());
                return;
            }
            case IdemCache.Check.Proceed() -> {
            }
        }
        Consumer<ServerMsg> reply = msg -> {
            cache.complete(cmd.id(), msg);
            conn.send(msg);
        };
        switch (cmd) {
            case Hello ignored -> { // handled in route(), before the idempotency gate
            }
            case LobbyCreate c -> lobby.handle(userId, c, reply);
            case LobbyJoin c -> lobby.handle(userId, c, reply);
            case LobbyDeck c -> lobby.handle(userId, c, reply);
            case LobbyReady c -> lobby.handle(userId, c, reply);
            case LobbyStart c -> lobby.handle(userId, c, reply);
            case GameAnswer c -> {
                SeatPump pump = pumpFor(userId, c.id(), c.gameId(), reply);
                if (pump != null) {
                    pump.answer(c, reply);
                }
            }
            case GameAction c -> {
                SeatPump pump = pumpFor(userId, c.id(), c.gameId(), reply);
                if (pump != null) {
                    pump.action(c, reply);
                }
            }
            case GameResync c -> {
                SeatPump pump = pumpFor(userId, c.id(), c.gameId(), reply);
                if (pump != null) {
                    pump.resync(c, reply);
                }
            }
            case ChatSend c -> {
                SeatPump pump = pumpFor(userId, c.id(), c.gameId(), reply);
                if (pump != null) {
                    pump.chatSend(c, reply);
                }
            }
            case TableTidy c -> {
                SeatPump pump = pumpFor(userId, c.id(), c.gameId(), reply);
                if (pump != null) {
                    pump.tidy(c, reply);
                }
            }
            case TablePing ignored -> // handled above, before the idempotency gate
                    throw new IllegalStateException("table.ping must not reach the idempotent command switch");
            case TableMove ignored -> // likewise
                    throw new IllegalStateException("table.move must not reach the idempotent command switch");
            // Exhaustive over ClientMsg: a new command type fails to compile
            // here until it is routed to its owning executor (design §4).
        }
    }

    private void tablePing(String userId, TablePing cmd, Consumer<ServerMsg> reply) {
        // negated range test, so NaN is refused too
        if (cmd.target() instanceof PingTarget.Point(String seat, double u, double v)
                && (!(u >= 0 && u <= 1) || !(v >= 0 && v <= 1))) {
            reply.accept(Err.re(cmd.id(), ErrorCode.BAD_MESSAGE, "ping u and v must be in [0,1]"));
            return;
        }
        if (cmd.target() instanceof PingTarget.Card(String card)
                && (card.isBlank() || card.length() > PingTarget.Card.MAX_LENGTH)) {
            reply.accept(Err.re(cmd.id(), ErrorCode.BAD_MESSAGE,
                    "ping card must be 1 to " + PingTarget.Card.MAX_LENGTH + " chars"));
            return;
        }
        SeatPump pump = pumpFor(userId, cmd.id(), cmd.gameId(), reply);
        if (pump != null) {
            pump.ping(cmd, reply);
        }
    }

    /** Resolves the caller's seat pump for a game/chat command; error-replies and returns null otherwise. */
    private SeatPump pumpFor(String userId, String cmdId, String gameId, Consumer<ServerMsg> reply) {
        GameCoordinator game = games.byId(gameId);
        if (game == null) {
            reply.accept(Err.re(cmdId, ErrorCode.UNKNOWN_GAME, "unknown game " + gameId));
            return null;
        }
        SeatPump pump = game.pumpFor(userId);
        if (pump == null) {
            reply.accept(Err.re(cmdId, ErrorCode.UNKNOWN_GAME, "no seat in game " + gameId));
            return null;
        }
        return pump;
    }
}
