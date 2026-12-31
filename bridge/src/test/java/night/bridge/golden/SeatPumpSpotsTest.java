package night.bridge.golden;

import mage.interfaces.callback.ClientCallback;
import mage.interfaces.callback.ClientCallbackMethod;
import mage.remote.Session;
import mage.view.GameClientMessage;
import mage.view.GameView;
import mage.view.PermanentView;
import mage.view.PlayerView;
import mage.view.TableClientMessage;
import night.bridge.game.GameCoordinator;
import night.bridge.game.Games;
import night.bridge.game.SeatPump;
import night.bridge.net.ClientSink;
import night.bridge.proto.Ack;
import night.bridge.proto.CardSpot;
import night.bridge.proto.Err;
import night.bridge.proto.ErrorCode;
import night.bridge.proto.GameOver;
import night.bridge.proto.GameResync;
import night.bridge.proto.PingTarget;
import night.bridge.proto.ServerMsg;
import night.bridge.proto.StateKeyframe;
import night.bridge.proto.TableLayoutMsg;
import night.bridge.proto.TableMove;
import night.bridge.proto.TablePing;
import night.bridge.proto.TablePlaced;
import night.bridge.proto.TableTidy;
import night.bridge.xmage.SeatSession;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Proxy;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Card positions through two seat pumps with recording sinks (protocol §10.2). Both seats
 * watch the big-board fixture, whose battlefields the tests edit: seat A plays ai_1, who has
 * two Auras on the Paladin, and seat B plays cn_SJ48LM_1.
 */
class SeatPumpSpotsTest {

    private static final UUID PLAYER_A = UUID.fromString("1fff609e-1ee7-48fd-b72d-165fe7376389");
    private static final UUID PLAYER_B = UUID.fromString("179de573-0bf4-4215-ade7-8572c26cbcc0");
    private static final String A = PLAYER_A.toString();
    private static final String B = PLAYER_B.toString();
    private static final UUID GAME = new UUID(0, 7);

    private final AtomicLong nanos = new AtomicLong();
    private final List<String> sentUpstream = new CopyOnWriteArrayList<>();
    private final List<ServerMsg> toA = new CopyOnWriteArrayList<>();
    private final List<ServerMsg> toB = new CopyOnWriteArrayList<>();
    private volatile CountDownLatch holdB = new CountDownLatch(0);
    private SeatPump a;
    private SeatPump b;
    private String paladin;
    private String squire;
    private String aura;
    private String snapcaster;
    private int commands;

    @BeforeEach
    void seats() throws Exception {
        seats(100);
        Map<UUID, PermanentView> boardA = player(board(), PLAYER_A).getBattlefield();
        paladin = named(boardA, "Sigiled Paladin");
        squire = named(boardA, "Aven Squire");
        aura = named(boardA, "Armored Ascension");
        snapcaster = named(player(board(), PLAYER_B).getBattlefield(), "Snapcaster Mage");
    }

    private void seats(int keyframeEvery) {
        GameCoordinator game = new GameCoordinator("SPOTS", new Games(), null, 60_000, nanos::get);
        a = game.addSeat("a", "Ricardo", seat("seatA"), toA::add, 200, 50, keyframeEvery, () -> false);
        ClientSink sinkB = msg -> {
            await(holdB);
            toB.add(msg);
        };
        b = game.addSeat("b", "Marta", seat("seatB"), sinkB, 200, 50, keyframeEvery, () -> false);
    }

    @AfterEach
    void stop() {
        holdB.countDown();
        a.close();
        b.close();
    }

    // ---- default spots and frame order ----

    @Test
    void aKeyframeIsFollowedByTheWholeLayout() throws Exception {
        start(a, PLAYER_A);
        show(a, board());
        settle();
        assertEquals(List.of("StateKeyframe", "TableLayoutMsg"), kinds(toA));
        TableLayoutMsg layout = last(toA, TableLayoutMsg.class);
        assertEquals(GAME.toString(), layout.gameId());
        assertEquals(unattached(board()), cards(layout.spots()));
        assertFalse(cards(layout.spots()).contains(aura), "an attached card has no spot");

        // the seat that has seen nothing yet is told the same spots
        TablePlaced placed = last(toB, TablePlaced.class);
        assertEquals(layout.spots(), placed.spots());
        assertNull(placed.by());
        assertNull(placed.live());
    }

    @Test
    void aNewPermanentIsToldToEverySeatOnceAndBeforeItsState() throws Exception {
        bothSee(without(squire));

        show(a, board());
        settle();
        assertEquals(List.of("TablePlaced", "StatePatch"), kinds(toA));
        TablePlaced placed = last(toA, TablePlaced.class);
        assertEquals(List.of(squire), placed.spots().stream().map(CardSpot::card).toList());
        assertEquals(A, placed.spots().getFirst().seat());
        assertNull(placed.by());
        assertNull(placed.live());
        assertEquals(List.of(placed), toB);

        // B's own state arrives later and tells it nothing twice
        show(b, board());
        settle();
        assertEquals(List.of("TablePlaced", "StatePatch"), kinds(toB));
        assertEquals(2, toA.size());
    }

    /** A assigns the spot while B is busy, so B's layout has it before A's relay reaches B. */
    @Test
    void aRelayOfADefaultTheSeatAlreadyHeardIsSkipped() throws Exception {
        bothSee(without(squire));
        CountDownLatch gate = new CountDownLatch(1);
        holdB = gate;
        assertTrue(b.resume(Long.MAX_VALUE));   // B's pump now waits inside its sink
        show(b, board());
        show(a, board());
        roundTrip(a);
        gate.countDown();
        settle();
        assertEquals(List.of("StateKeyframe", "TableLayoutMsg", "StatePatch"), kinds(toB));
        assertTrue(cards(last(toB, TableLayoutMsg.class).spots()).contains(squire));
    }

    @Test
    void aResumeSendsTheStateThenTheLayout() throws Exception {
        bothSee(board());
        CardSpot moved = on(paladin, A, 30, 17);
        move(a, paladin, moved.u(), moved.v(), true);
        settle();
        toB.clear();

        assertTrue(b.resume(Long.MAX_VALUE));
        settle();
        assertEquals(List.of("StateKeyframe", "TableLayoutMsg"), kinds(toB));
        assertTrue(last(toB, TableLayoutMsg.class).spots().contains(moved));
    }

    @Test
    void aResyncAndTheFinalKeyframeCarryTheLayoutToo() throws Exception {
        bothSee(board());
        CompletableFuture<ServerMsg> reply = new CompletableFuture<>();
        a.resync(new GameResync("r1", GAME.toString()), reply::complete);
        assertInstanceOf(Ack.class, reply.get(5, TimeUnit.SECONDS));
        settle();
        assertEquals(List.of("StateKeyframe", "TableLayoutMsg"), kinds(toA));

        toA.clear();
        a.onCallback(new ClientCallback(ClientCallbackMethod.GAME_OVER, GAME,
                new GameClientMessage(board(), Map.of(), "Game is a draw"), false));
        settle();
        List<String> kinds = kinds(toA);
        int keyframe = kinds.indexOf("StateKeyframe");
        assertEquals("TableLayoutMsg", kinds.get(keyframe + 1));
        assertInstanceOf(GameOver.class, toA.getLast());
    }

    @Test
    void theBackstopKeyframeCarriesTheLayoutAfterThePatchToldItsSpots() throws Exception {
        stop();
        seats(1);
        bothSee(without(squire));
        show(a, board());
        settle();
        assertEquals(List.of("TablePlaced", "StatePatch", "StateKeyframe", "TableLayoutMsg"), kinds(toA));
    }

    /** Every seat was told the old spot, so the fresh one has to go out again, before the state. */
    @Test
    void aCardThatComesBackToATakenSpotIsToldItsNewOneEverywhere() throws Exception {
        bothSee(without(paladin));
        CardSpot old = spotOf(squire);
        show(a, without(squire));
        show(b, without(squire));
        settle();
        CardSpot taker = spotOf(paladin);
        assertEquals(List.of(old.u(), old.v()), List.of(taker.u(), taker.v()), "the slot was reused");
        toA.clear();
        toB.clear();

        show(a, board());
        settle();
        assertEquals(List.of("TablePlaced", "StatePatch"), kinds(toA));
        TablePlaced placed = last(toA, TablePlaced.class);
        CardSpot fresh = placed.spots().getFirst();
        assertEquals(squire, fresh.card());
        assertNotEquals(old, fresh);
        assertEquals(new TablePlaced(GAME.toString(), List.of(fresh), null, null), placed);
        assertEquals(List.of(placed), toB);

        show(b, board());
        settle();
        assertEquals(List.of("TablePlaced", "StatePatch"), kinds(toB), "B agrees, so nothing is reassigned");
        assertEquals(2, toA.size());
        assertEquals(fresh, spotOf(squire));
        assertEquals(taker, spotOf(paladin));
    }

    @Test
    void aCardThatChangesControllerIsPlacedOnItsNewSeat() throws Exception {
        bothSee(board());
        show(a, stolenByB());
        settle();
        CardSpot stolen = last(toA, TablePlaced.class).spots().getFirst();
        assertEquals(paladin, stolen.card());
        assertEquals(B, stolen.seat());
        assertEquals(List.of("TablePlaced", "StatePatch"), kinds(toA));
        assertEquals(List.of(new TablePlaced(GAME.toString(), List.of(stolen), null, null)), toB);

        show(b, stolenByB());
        settle();
        assertEquals(List.of("TablePlaced", "StatePatch"), kinds(toB), "B agrees, so nothing is reassigned");
    }

    // ---- table.move ----

    @Test
    void theControllersMoveReachesEverySeat() throws Exception {
        bothSee(board());
        CardSpot dragged = on(paladin, A, 18, 14);
        CardSpot dropped = on(paladin, A, 58, 28);
        assertInstanceOf(Ack.class, move(a, paladin, dragged.u(), dragged.v(), false));
        assertInstanceOf(Ack.class, move(a, paladin, dropped.u(), dropped.v(), true));
        settle();
        List<ServerMsg> relayed = List.of(
                new TablePlaced(GAME.toString(), List.of(dragged), A, true),
                new TablePlaced(GAME.toString(), List.of(dropped), A, null));
        assertEquals(relayed, toA);
        assertEquals(relayed, toB);
        assertEquals(List.of(), sentUpstream, "a move never reaches XMage");
    }

    @Test
    void aMoveOffTheGridGoesToTheNearestPointOfIt() throws Exception {
        bothSee(board());
        assertInstanceOf(Ack.class, move(a, paladin, 0.4, 0.6, false));
        assertInstanceOf(Ack.class, move(a, paladin, 1, 0, true));
        settle();
        List<ServerMsg> relayed = List.of(
                new TablePlaced(GAME.toString(), List.of(new CardSpot(paladin, A, 0.40625, 0.59375)), A, true),
                new TablePlaced(GAME.toString(), List.of(new CardSpot(paladin, A, 0.96875, 0.0625)), A, null));
        assertEquals(relayed, toA);
        assertEquals(relayed, toB);
    }

    /** Most drops land where the last live move already put the card; the drop must still go out. */
    @Test
    void aDropWhereTheCardAlreadyLiesIsStillRelayed() throws Exception {
        bothSee(board());
        move(a, paladin, 0.25, 0.5, false);
        settle();
        move(a, paladin, 0.25, 0.5, true);
        settle();
        for (List<ServerMsg> sink : List.of(toA, toB)) {
            assertEquals(2, sink.size());
            assertNull(last(sink, TablePlaced.class).live());
        }
    }

    @Test
    void aLiveMoveOverTheLimitIsAckedAndDroppedButADropIsNot() throws Exception {
        bothSee(board());
        for (int i = 0; i < 21; i++) {
            assertInstanceOf(Ack.class, move(a, paladin, u(i), 0.5, false));
        }
        settle();
        assertEquals(20, placed(toB).size());
        assertEquals(u(19), last(toB, TablePlaced.class).spots().getFirst().u());
        assertInstanceOf(Ack.class, b(new GameResync("r1", GAME.toString())));
        settle();
        assertTrue(last(toB, TableLayoutMsg.class).spots().contains(on(paladin, A, 19, 14)),
                "a dropped move isn't applied either");

        assertInstanceOf(Ack.class, move(a, paladin, u(70), 0.5, true));
        nanos.addAndGet(Duration.ofMillis(40).toNanos());
        move(a, paladin, u(60), 0.5, false);   // the one token earned: the drop took none
        move(a, paladin, u(50), 0.5, false);
        settle();
        assertEquals(List.of(u(70), u(60)), placed(toB).stream().skip(20)
                .map(p -> p.spots().getFirst().u()).toList());
    }

    @Test
    void aMoveTheSenderMayNotMakeIsBadMessage() throws Exception {
        bothSee(board());
        for (ServerMsg reply : List.of(
                move(a, snapcaster, 0.5, 0.5, true),
                move(a, aura, 0.5, 0.5, true),
                move(a, "nothing", 0.5, 0.5, true),
                move(a, paladin, Double.NaN, 0.5, true),
                move(a, paladin, 0.5, Double.NaN, true),
                move(a, paladin, 1.01, 0.5, true),
                move(a, paladin, 0.5, -0.01, true))) {
            assertEquals(ErrorCode.BAD_MESSAGE, assertInstanceOf(Err.class, reply).code());
        }
        settle();
        assertEquals(List.of(), toA);
        assertEquals(List.of(), toB);
    }

    /** B saw the theft first; until A's own state says otherwise, the card is A's to move. */
    @Test
    void aMoveOfACardTheTableHoldsForAnotherSeatPlacesItFirst() throws Exception {
        bothSee(board());
        show(b, stolenByB());
        settle();
        assertEquals(B, last(toA, TablePlaced.class).spots().getFirst().seat());

        CardSpot moved = on(paladin, A, 18, 14);
        assertInstanceOf(Ack.class, move(a, paladin, moved.u(), moved.v(), true));
        settle();
        assertEquals(List.of(moved), last(toA, TablePlaced.class).spots());
        assertEquals(List.of(moved), last(toB, TablePlaced.class).spots());
    }

    /** The layout tells B the newest spot; the older moves still queued behind it must not undo that. */
    @Test
    void aMoveOlderThanWhatTheSeatWasToldIsSkipped() throws Exception {
        bothSee(without(squire));
        CountDownLatch gate = new CountDownLatch(1);
        holdB = gate;
        assertTrue(b.resume(Long.MAX_VALUE));   // B's pump now waits inside its sink
        show(b, board());
        move(a, paladin, u(6), 0.5, false);
        move(a, paladin, u(14), 0.5, true);
        roundTrip(a);
        gate.countDown();
        settle();

        List<Double> us = placed(toB).stream().flatMap(p -> p.spots().stream())
                .filter(s -> s.card().equals(paladin)).map(CardSpot::u).toList();
        assertFalse(us.contains(u(6)), "B was sent back to an older spot: " + us);
        TablePlaced drop = last(toB, TablePlaced.class);
        assertEquals(A, drop.by());
        assertEquals(List.of(on(paladin, A, 14, 14)), drop.spots());
    }

    // ---- table.tidy ----

    @Test
    void tidyRelaysTheSendersCardsOnly() throws Exception {
        bothSee(board());
        List<CardSpot> grid = spotsOf(A);
        List<CardSpot> theirs = spotsOf(B);
        move(a, paladin, 0.9, 0.9, true);
        move(b, snapcaster, 0.8, 0.8, true);
        settle();
        toA.clear();
        toB.clear();

        assertInstanceOf(Ack.class, tidy(a));
        settle();
        TablePlaced placed = last(toB, TablePlaced.class);
        assertEquals(Set.copyOf(grid), Set.copyOf(placed.spots()));
        assertEquals(A, placed.by());
        assertNull(placed.live());
        assertEquals(List.of(placed), toA);
        assertEquals(List.of(placed), toB);
        assertNotEquals(theirs, spotsOf(B), "B's moved card stays moved");
        assertEquals(List.of(), sentUpstream, "Tidy never reaches XMage");
    }

    @Test
    void aSeatWhoseGameHasNotStartedCannotMoveOrTidy() throws Exception {
        assertEquals(ErrorCode.UNKNOWN_GAME,
                assertInstanceOf(Err.class, move(b, snapcaster, 0.5, 0.5, true)).code());
        assertEquals(ErrorCode.UNKNOWN_GAME, assertInstanceOf(Err.class, tidy(b)).code());
    }

    // ---- driving the pumps ----

    private void bothSee(GameView view) throws Exception {
        start(a, PLAYER_A);
        start(b, PLAYER_B);
        show(a, view);
        show(b, view);
        settle();
        toA.clear();
        toB.clear();
        sentUpstream.clear();
    }

    private static void start(SeatPump pump, UUID player) {
        pump.onCallback(new ClientCallback(ClientCallbackMethod.START_GAME, GAME,
                new TableClientMessage().withGame(GAME).withPlayer(player), false));
    }

    private static void show(SeatPump pump, GameView view) {
        pump.onCallback(new ClientCallback(ClientCallbackMethod.GAME_UPDATE, GAME, view, false));
    }

    private ServerMsg move(SeatPump pump, String card, double u, double v, boolean last) throws Exception {
        CompletableFuture<ServerMsg> reply = new CompletableFuture<>();
        pump.move(new TableMove("m" + commands++, GAME.toString(), card, u, v, last), reply::complete);
        return reply.get(5, TimeUnit.SECONDS);
    }

    private ServerMsg tidy(SeatPump pump) throws Exception {
        CompletableFuture<ServerMsg> reply = new CompletableFuture<>();
        pump.tidy(new TableTidy("t" + commands++, GAME.toString()), reply::complete);
        return reply.get(5, TimeUnit.SECONDS);
    }

    private ServerMsg b(GameResync cmd) throws Exception {
        CompletableFuture<ServerMsg> reply = new CompletableFuture<>();
        b.resync(cmd, reply::complete);
        return reply.get(5, TimeUnit.SECONDS);
    }

    /** Column {@code i} of the grid (protocol §10.2). */
    private static double u(int i) {
        return (2 * i + 5) / 160.0;
    }

    private static CardSpot on(String card, String seat, int i, int j) {
        return new CardSpot(card, seat, u(i), (j + 2) / 32.0);
    }

    /** Everything enqueued on {@code pump} so far has run. The ping is refused, so it relays nothing. */
    private void roundTrip(SeatPump pump) throws Exception {
        CompletableFuture<ServerMsg> reply = new CompletableFuture<>();
        pump.ping(new TablePing("p" + commands++, GAME.toString(), new PingTarget.Point("nobody", 0, 0)),
                reply::complete);
        assertInstanceOf(Err.class, reply.get(5, TimeUnit.SECONDS));
    }

    /** One pass runs what is queued, and with it every relay to the other pump; the second runs those. */
    private void settle() throws Exception {
        for (int pass = 0; pass < 2; pass++) {
            roundTrip(a);
            roundTrip(b);
        }
    }

    // ---- the board ----

    /** A fresh copy every time, so that editing one never touches another. */
    private static GameView board() throws Exception {
        ClientCallback cb = GoldenFixtures.readFixture(GoldenFixtures.DIR.resolve("game_update.big-board.ser"));
        cb.decompressData();
        return (GameView) cb.getData();
    }

    private static GameView without(String card) throws Exception {
        GameView view = board();
        view.getPlayers().forEach(p -> p.getBattlefield().remove(UUID.fromString(card)));
        return view;
    }

    private GameView stolenByB() throws Exception {
        GameView view = board();
        UUID card = UUID.fromString(paladin);
        player(view, PLAYER_B).getBattlefield().put(card, player(view, PLAYER_A).getBattlefield().remove(card));
        return view;
    }

    private static PlayerView player(GameView view, UUID id) {
        return view.getPlayers().stream().filter(p -> p.getPlayerId().equals(id)).findFirst().orElseThrow();
    }

    private static String named(Map<UUID, PermanentView> battlefield, String name) {
        return battlefield.values().stream().filter(p -> p.getName().equals(name))
                .findFirst().orElseThrow().getId().toString();
    }

    private static Set<String> unattached(GameView view) {
        return view.getPlayers().stream().flatMap(p -> p.getBattlefield().values().stream())
                .filter(p -> p.getAttachedTo() == null).map(p -> p.getId().toString())
                .collect(Collectors.toSet());
    }

    // ---- what the sinks recorded ----

    /** The whole table as a resync shows it, one seat's cards. */
    private List<CardSpot> spotsOf(String seat) throws Exception {
        b(new GameResync("r" + commands++, GAME.toString()));
        settle();
        return last(toB, TableLayoutMsg.class).spots().stream().filter(s -> s.seat().equals(seat)).toList();
    }

    private CardSpot spotOf(String card) throws Exception {
        return spotsOf(A).stream().filter(s -> s.card().equals(card)).findFirst().orElseThrow();
    }

    private static Set<String> cards(List<CardSpot> spots) {
        return spots.stream().map(CardSpot::card).collect(Collectors.toSet());
    }

    private static List<String> kinds(List<ServerMsg> sink) {
        return sink.stream().map(m -> m.getClass().getSimpleName()).toList();
    }

    private static List<TablePlaced> placed(List<ServerMsg> sink) {
        return sink.stream().filter(TablePlaced.class::isInstance).map(TablePlaced.class::cast).toList();
    }

    private static <T extends ServerMsg> T last(List<ServerMsg> sink, Class<T> type) {
        return sink.stream().filter(type::isInstance).map(type::cast).reduce((x, y) -> y).orElseThrow();
    }

    private static void await(CountDownLatch latch) {
        try {
            assertTrue(latch.await(5, TimeUnit.SECONDS));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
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
