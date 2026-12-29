package night.bridge.golden;

import mage.constants.PlayerAction;
import mage.interfaces.callback.ClientCallback;
import mage.players.net.UserData;
import mage.remote.Connection;
import mage.remote.Session;
import night.bridge.game.GameCoordinator;
import night.bridge.game.Games;
import night.bridge.game.SeatPump;
import night.bridge.net.ClientSink;
import night.bridge.proto.Ack;
import night.bridge.proto.Err;
import night.bridge.proto.ErrorCode;
import night.bridge.proto.GameAction;
import night.bridge.proto.GameAction.Action;
import night.bridge.proto.GameAction.Action.Prefs;
import night.bridge.proto.GameAction.Action.Prefs.StopStep;
import night.bridge.proto.GameAction.Action.Prefs.Stops;
import night.bridge.proto.ServerMsg;
import night.bridge.xmage.SeatSession;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Undo and preferences through a started seat pump: what reaches the XMage session. */
class SeatPumpActionTest {

    private static final Prefs PREFS =
            new Prefs(new Stops(List.of(StopStep.UPKEEP), List.of()), false);

    private final List<PlayerAction> actions = new CopyOnWriteArrayList<>();
    private final List<UserData> preferences = new CopyOnWriteArrayList<>();
    private final List<String> positional = new CopyOnWriteArrayList<>();
    private volatile boolean acceptsPreferences = true;
    private final List<Connection> logins = new CopyOnWriteArrayList<>();
    private SeatSession seat;
    private SeatPump pump;

    @BeforeEach
    void startGame() throws Exception {
        Session session = (Session) Proxy.newProxyInstance(
                Session.class.getClassLoader(), new Class<?>[]{Session.class},
                (proxy, method, args) -> {
                    String name = method.getName();
                    if (name.equals("sendPlayerAction")) {
                        actions.add((PlayerAction) args[0]);
                        return true;
                    }
                    if (name.equals("updatePreferencesForServer")) {
                        preferences.add((UserData) args[0]);
                        return acceptsPreferences;
                    }
                    if (name.equals("connectStart")) {
                        logins.add((Connection) args[0]);
                        return true;
                    }
                    if (name.startsWith("sendPlayer")) {
                        positional.add(name);
                        return true;
                    }
                    Class<?> r = method.getReturnType();
                    return r == boolean.class ? false : r == int.class ? 0 : r == Optional.class ? Optional.empty() : null;
                });
        seat = new SeatSession("seat", session);
        pump = new GameCoordinator("ACTION", new Games(), null, 60_000).addSeat("u", "Ricardo",
                seat, ClientSink.NONE, 200, 50, 100, () -> false);
        // the callbacks before the first ask: the game has started, nothing is pending
        List<ClientCallback> opening = new ArrayList<>();
        GoldenFixtures.readTap(GoldenFixtures.DIR.resolve("replay/k32zyq-ai1-opening.ser"), opening::add);
        for (ClientCallback cb : opening.subList(0, 20)) {
            cb.decompressData();
            pump.onCallback(cb);
        }
    }

    @AfterEach
    void stop() {
        pump.close();
    }

    @Test
    void undoGoesOutAsAPlayerAction() throws Exception {
        assertInstanceOf(Ack.class, send(new Action.Undo()));
        assertEquals(List.of(PlayerAction.UNDO), actions);
        assertEquals(List.of(), positional, "undo is not a positional answer");
    }

    @Test
    void prefsReachTheServerWithAutoPaymentOnByDefault() throws Exception {
        assertInstanceOf(Ack.class, send(PREFS));
        UserData sent = preferences.getFirst();
        assertTrue(sent.getUserSkipPrioritySteps().getYourTurn().isUpkeep());
        assertFalse(sent.isAutoOrderTrigger());
        assertTrue(sent.isManaPoolAutomatic());
        assertEquals(List.of(), positional, "prefs is not a positional answer");
    }

    @Test
    void prefsKeepTheSeatsLastAutoManaChoice() throws Exception {
        send(new Action.AutoMana(false));
        send(PREFS);
        send(new Action.AutoMana(true));
        send(PREFS);
        assertEquals(List.of(false, true), preferences.stream().map(UserData::isManaPoolAutomatic).toList());
    }

    @Test
    void refusedPrefsAreAnError() throws Exception {
        acceptsPreferences = false;
        Err err = assertInstanceOf(Err.class, send(PREFS));
        assertEquals(ErrorCode.UPSTREAM_ERROR, err.code());
        assertEquals("c1", err.re());
    }

    /** XMage copies the login's flag onto the player, so a stale one would undo the toggle. */
    @Test
    void reconnectKeepsAutoManaOffWithoutPrefs() throws Exception {
        send(new Action.AutoMana(false));
        seat.reconnect();
        assertFalse(logins.getLast().getUserData().isManaPoolAutomatic());
    }

    @Test
    void reconnectKeepsAutoManaOffToggledAfterPrefs() throws Exception {
        send(PREFS);
        send(new Action.AutoMana(false));
        seat.reconnect();
        UserData login = logins.getLast().getUserData();
        assertFalse(login.isManaPoolAutomatic());
        assertTrue(login.getUserSkipPrioritySteps().getYourTurn().isUpkeep(), "the stops survive the toggle");
    }

    private ServerMsg send(Action action) throws Exception {
        CompletableFuture<ServerMsg> reply = new CompletableFuture<>();
        pump.action(new GameAction("c1", "g1", action), reply::complete);
        return reply.get(5, TimeUnit.SECONDS);
    }
}
