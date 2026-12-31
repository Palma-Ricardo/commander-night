package night.bridge.golden;

import mage.interfaces.callback.ClientCallback;
import mage.interfaces.callback.ClientCallbackMethod;
import mage.remote.Session;
import mage.view.GameClientMessage;
import mage.view.GameView;
import mage.view.TableClientMessage;
import night.bridge.game.GameCoordinator;
import night.bridge.game.Games;
import night.bridge.game.SeatPump;
import night.bridge.proto.ServerMsg;
import night.bridge.proto.StateKeyframe;
import night.bridge.xmage.SeatSession;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Proxy;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * A spell on the stack reaches the wire with its controller, through a real seat pump
 * (protocol §6). The seat watches the big-board fixture, where another player holds
 * priority; the spell is the one on the stack in the game_select fixture.
 */
class SeatPumpStackTest {

    private static final UUID GAME = new UUID(0, 7);
    private static final UUID WATCHER = UUID.fromString("1fff609e-1ee7-48fd-b72d-165fe7376389");
    private static final String CASTER = "179de573-0bf4-4215-ade7-8572c26cbcc0";

    @Test
    void aSpellIsSentWithItsControllerAndKeepsIt() throws Exception {
        List<ServerMsg> sent = new CopyOnWriteArrayList<>();
        CountDownLatch three = new CountDownLatch(3);
        GameCoordinator game = new GameCoordinator("STACK", new Games(), null, 60_000);
        SeatPump pump = game.addSeat("a", "Ricardo", seat(), msg -> {
            if (msg instanceof StateKeyframe) {
                sent.add(msg);
                three.countDown();
            }
        }, 200, 50, 1, () -> true);   // whole states only, so each one shows its stack
        try {
            pump.onCallback(new ClientCallback(ClientCallbackMethod.START_GAME, GAME,
                    new TableClientMessage().withGame(GAME).withPlayer(WATCHER), false));
            GameView later = withSpell();
            later.getPlayers().getFirst().getBattlefield().clear();
            for (GameView view : List.of(board(), withSpell(), later)) {
                pump.onCallback(new ClientCallback(ClientCallbackMethod.GAME_UPDATE, GAME, view, false));
            }
            assertTrue(three.await(5, TimeUnit.SECONDS));
        } finally {
            pump.close();
        }
        assertEquals(CASTER, controller(sent.get(1)));
        assertEquals(CASTER, controller(sent.get(2)));
    }

    private static String controller(ServerMsg msg) {
        return ((StateKeyframe) msg).state().path("stack").path(0).path("controllerId").asText();
    }

    private static GameView withSpell() throws Exception {
        GameView view = board();
        view.getStack().putAll(((GameClientMessage) data("game_select.ser")).getGameView().getStack());
        return view;
    }

    private static GameView board() throws Exception {
        return (GameView) data("game_update.big-board.ser");
    }

    private static Object data(String fixture) throws Exception {
        ClientCallback cb = GoldenFixtures.readFixture(GoldenFixtures.DIR.resolve(fixture));
        cb.decompressData();
        return cb.getData();
    }

    private static SeatSession seat() {
        Session session = (Session) Proxy.newProxyInstance(
                Session.class.getClassLoader(), new Class<?>[]{Session.class},
                (proxy, method, args) -> {
                    Class<?> r = method.getReturnType();
                    return r == boolean.class ? false : r == int.class ? 0 : r == Optional.class ? Optional.empty() : null;
                });
        return new SeatSession("seatA", session);
    }
}
