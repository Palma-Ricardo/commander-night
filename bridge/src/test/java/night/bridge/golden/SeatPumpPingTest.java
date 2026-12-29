package night.bridge.golden;

import mage.interfaces.callback.ClientCallback;
import mage.remote.Session;
import night.bridge.game.GameCoordinator;
import night.bridge.game.Games;
import night.bridge.game.SeatPump;
import night.bridge.proto.Ack;
import night.bridge.proto.Err;
import night.bridge.proto.ErrorCode;
import night.bridge.proto.PingTarget;
import night.bridge.proto.ServerMsg;
import night.bridge.proto.StateKeyframe;
import night.bridge.proto.TablePing;
import night.bridge.proto.TablePinged;
import night.bridge.xmage.SeatSession;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Proxy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;

/**
 * table.ping through two seat pumps with recording sinks (protocol §10.1).
 * Only seat A is started, so the playerId on the echo can only be A's.
 */
class SeatPumpPingTest {

    private final AtomicLong nanos = new AtomicLong();
    private final List<String> sentUpstream = new CopyOnWriteArrayList<>();
    private final List<ServerMsg> toA = new CopyOnWriteArrayList<>();
    private final List<ServerMsg> toB = new CopyOnWriteArrayList<>();
    private SeatPump a;
    private SeatPump b;
    private int commands;

    @BeforeEach
    void startGame() throws Exception {
        GameCoordinator game = new GameCoordinator("PING", new Games(), null, 60_000, nanos::get);
        a = game.addSeat("a", "Ricardo", seat("seatA"), toA::add, 200, 50, 100, () -> false);
        b = game.addSeat("b", "Marta", seat("seatB"), toB::add, 200, 50, 100, () -> false);
        List<ClientCallback> opening = new ArrayList<>();
        GoldenFixtures.readTap(GoldenFixtures.DIR.resolve("replay/k32zyq-ai1-opening.ser"), opening::add);
        for (ClientCallback cb : opening.subList(0, 20)) {
            cb.decompressData();
            a.onCallback(cb);
        }
        // the callbacks above have run, and the warmup has its token
        ping(a, new PingTarget.Card("warmup"));
        settle();
        nanos.addAndGet(Duration.ofSeconds(10).toNanos());
        sentUpstream.clear();
    }

    @AfterEach
    void stop() {
        a.close();
        b.close();
    }

    @Test
    void everySeatReceivesThePingWithTheSendersPlayerId() throws Exception {
        PingTarget target = new PingTarget.Card("c1");
        assertInstanceOf(Ack.class, ping(a, target));
        settle();
        TablePinged echo = pinged(toA).getLast();
        assertEquals(target, echo.target());
        assertEquals(keyframe().gameId(), echo.gameId());
        assertEquals(keyframe().state().get("me").get("playerId").asText(), echo.playerId());
        assertEquals(echo, pinged(toB).getLast());
        assertEquals(List.of(), sentUpstream, "a ping never reaches XMage");
    }

    @Test
    void overTheLimitIsAckedAndDropped() throws Exception {
        for (int i = 0; i < 6; i++) {
            assertInstanceOf(Ack.class, ping(a, new PingTarget.Card("c" + i)));
        }
        settle();
        assertEquals(List.of("c0", "c1", "c2", "c3"), pinged(toB).stream()
                .map(p -> ((PingTarget.Card) p.target()).card())
                .filter(card -> !card.equals("warmup"))
                .toList());
    }

    /** Any player in the state is a valid seat, AI opponents without a pump included. */
    @Test
    void aPointInAnyPlayersQuadrantIsRelayed() throws Exception {
        List<String> players = new ArrayList<>();
        keyframe().state().get("players").forEach(p -> players.add(p.get("id").asText()));
        for (String player : players) {
            assertInstanceOf(Ack.class, ping(a, new PingTarget.Point(player, 0, 1)));
        }
        settle();
        assertEquals(players, pinged(toB).stream()
                .filter(p -> p.target() instanceof PingTarget.Point)
                .map(p -> ((PingTarget.Point) p.target()).seat())
                .toList());
    }

    @Test
    void aSeatThatIsNotInTheGameIsBadMessageAndCostsNoToken() throws Exception {
        Err err = assertInstanceOf(Err.class, ping(a, new PingTarget.Point("nobody", 0.5, 0.5)));
        assertEquals(ErrorCode.BAD_MESSAGE, err.code());
        for (int i = 0; i < 4; i++) {
            ping(a, new PingTarget.Card("c" + i));
        }
        settle();
        assertEquals(5, pinged(toB).size(), "the warmup and all four");
    }

    @Test
    void aSeatWhoseGameHasNotStartedCannotPing() throws Exception {
        Err err = assertInstanceOf(Err.class, ping(b, new PingTarget.Card("c1")));
        assertEquals(ErrorCode.UNKNOWN_GAME, err.code());
    }

    private ServerMsg ping(SeatPump pump, PingTarget target) throws Exception {
        CompletableFuture<ServerMsg> reply = new CompletableFuture<>();
        pump.ping(new TablePing("p" + commands++, "g1", target), reply::complete);
        return reply.get(5, TimeUnit.SECONDS);
    }

    /**
     * A ping's reply lands before its broadcast, so: one round trip through A
     * to finish the ping task, a second to run A's own delivery, one through B.
     * None of the three broadcasts or costs a token.
     */
    private void settle() throws Exception {
        ping(a, new PingTarget.Point("nobody", 0, 0));
        ping(a, new PingTarget.Point("nobody", 0, 0));
        ping(b, new PingTarget.Card("barrier"));
    }

    private StateKeyframe keyframe() {
        return toA.stream().filter(StateKeyframe.class::isInstance).map(StateKeyframe.class::cast)
                .findFirst().orElseThrow();
    }

    private static List<TablePinged> pinged(List<ServerMsg> sink) {
        return sink.stream().filter(TablePinged.class::isInstance).map(TablePinged.class::cast).toList();
    }

    private SeatSession seat(String username) {
        Session session = (Session) Proxy.newProxyInstance(
                Session.class.getClassLoader(), new Class<?>[]{Session.class},
                (proxy, method, args) -> {
                    if (method.getName().startsWith("send")) {
                        sentUpstream.add(method.getName());
                    }
                    Class<?> r = method.getReturnType();
                    return r == boolean.class ? false : r == int.class ? 0 : r == Optional.class ? Optional.empty() : null;
                });
        return new SeatSession(username, session);
    }
}
