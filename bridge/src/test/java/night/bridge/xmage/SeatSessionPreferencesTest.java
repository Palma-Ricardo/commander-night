package night.bridge.xmage;

import mage.players.net.UserData;
import mage.remote.Connection;
import mage.remote.Session;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * XMage takes a seat's UserData at every login and shares it with the seat's player,
 * so a login has to carry the preferences the seat currently has.
 */
class SeatSessionPreferencesTest {

    private final List<Connection> logins = new ArrayList<>();
    private boolean accepts = true;
    private final SeatSession seat = new SeatSession("seat", (Session) Proxy.newProxyInstance(
            Session.class.getClassLoader(), new Class<?>[]{Session.class},
            (proxy, method, args) -> switch (method.getName()) {
                case "connectStart" -> {
                    logins.add((Connection) args[0]);
                    yield true;
                }
                case "updatePreferencesForServer" -> accepts;
                case "getSessionId" -> "session-1";
                default -> null;
            }));

    @Test
    void firstLoginCarriesUserDataForLaterUpdatesToReachThePlayer() {
        seat.connect("localhost", 1);
        assertNotNull(logins.getFirst().getUserData());
    }

    @Test
    void reconnectCarriesTheLastAcceptedPreferences() {
        seat.connect("localhost", 1);
        UserData accepted = UserData.getDefaultUserDataView();
        assertTrue(seat.updatePreferences(accepted));
        accepts = false;
        assertFalse(seat.updatePreferences(UserData.getDefaultUserDataView()));

        seat.reconnect();
        assertSame(accepted, logins.getLast().getUserData());
    }
}
