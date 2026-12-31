package night.bridge.golden;

import mage.interfaces.callback.ClientCallback;
import mage.interfaces.callback.ClientCallbackMethod;
import mage.remote.Session;
import mage.view.AbilityPickerView;
import mage.view.GameClientMessage;
import night.bridge.game.GameCoordinator;
import night.bridge.game.Games;
import night.bridge.game.SeatPump;
import night.bridge.proto.Answer;
import night.bridge.proto.Err;
import night.bridge.proto.ErrorCode;
import night.bridge.proto.GameAnswer;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.PromptDone;
import night.bridge.proto.ServerMsg;
import night.bridge.xmage.SeatSession;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;

/**
 * XMage's ability picker through a started seat pump: one whose only choice is to cast
 * the spell is answered by the bridge, and every other one is shown to the player.
 */
class SeatPumpAbilityPickerTest {

    /** As HumanPlayer.activateAbility words it: the question, then the object's log name. */
    private static final String PLAY =
            "Choose spell or ability to play<br><font color='#B0C4DE'>Stonecoil Serpent [0f1]</font>";
    private static final UUID FIRST = new UUID(1, 1);
    private static final UUID SECOND = new UUID(1, 2);

    /** Every positional send: the method and what it carried. */
    private final List<String> sent = new CopyOnWriteArrayList<>();
    private final List<ServerMsg> toClient = new CopyOnWriteArrayList<>();
    private UUID gameId;
    private SeatSession seat;
    private SeatPump pump;

    @BeforeEach
    void startGame() throws Exception {
        Session session = (Session) Proxy.newProxyInstance(
                Session.class.getClassLoader(), new Class<?>[]{Session.class},
                (proxy, method, args) -> {
                    String name = method.getName();
                    if (name.startsWith("sendPlayer") && !name.equals("sendPlayerAction")) {
                        sent.add(name + " " + args[1]);
                        return true;
                    }
                    Class<?> r = method.getReturnType();
                    return r == boolean.class ? false : r == int.class ? 0 : r == Optional.class ? Optional.empty() : null;
                });
        seat = new SeatSession("seat", session);
        pump = new GameCoordinator("PICKER", new Games(), null, 60_000).addSeat("u", "Ricardo",
                seat, toClient::add, 200, 50, 100, () -> false);
        // the callbacks before the first ask: the game has started, XMage waits for nothing
        List<ClientCallback> opening = new ArrayList<>();
        GoldenFixtures.readTap(GoldenFixtures.DIR.resolve("replay/k32zyq-ai1-opening.ser"), opening::add);
        for (ClientCallback cb : opening.subList(0, 20)) {
            cb.decompressData();
            pump.onCallback(cb);
        }
        gameId = opening.getFirst().getObjectId();
        settle();
        toClient.clear();
    }

    @AfterEach
    void stop() {
        pump.close();
        seat.close();   // ends a reconnect that a test began
    }

    @Test
    void castAsTheOnlyChoiceIsAnsweredAndNotShown() throws Exception {
        picker(PLAY, "1. Cast Stonecoil Serpent");
        settle();
        assertEquals(List.of("sendPlayerUUID " + FIRST), sent, "one answer for the one ask");
        assertEquals(List.of(), prompts());
    }

    @Test
    void theAskAfterAnAnsweredPickerIsShownAndAnsweredAsUsual() throws Exception {
        picker(PLAY, "1. Cast Stonecoil Serpent");
        ask("Pay the cost?");
        settle();
        GamePrompt next = prompts().getFirst();
        assertEquals(List.of("Pay the cost?"), prompts().stream().map(GamePrompt::message).toList());
        assertEquals(List.of(), done(), "nothing was pending for the next ask to supersede");

        reply(next.promptId(), new Answer.Confirm(true));
        assertEquals(List.of("sendPlayerUUID " + FIRST, "sendPlayerBoolean true"), sent);
    }

    /** The client may still hold an older prompt: it ends, and its answer never reaches XMage. */
    @Test
    void anAnsweredPickerSupersedesThePromptBeforeIt() throws Exception {
        ask("Pay the cost?");
        picker(PLAY, "1. Cast Stonecoil Serpent");
        settle();
        long stale = prompts().getFirst().promptId();
        assertEquals(List.of(stale), done().stream().map(PromptDone::promptId).toList());
        assertEquals(PromptDone.Reason.SUPERSEDED, done().getFirst().reason());

        Err err = assertInstanceOf(Err.class, reply(stale, new Answer.Confirm(true)));
        assertEquals(ErrorCode.PROMPT_STALE, err.code());
        assertEquals(List.of("sendPlayerUUID " + FIRST), sent);
    }

    /** For an activated ability with no mana cost, the picker is the only confirmation. */
    @Test
    void anyOtherOnlyChoiceIsShown() throws Exception {
        picker(PLAY, "1. Sacrifice {this}: Draw a card.");
        assertShownUnanswered(1);
    }

    @Test
    void twoChoicesAreShown() throws Exception {
        picker(PLAY, "1. Cast Far", "2. Cast Away");
        assertShownUnanswered(2);
    }

    /** A mode picker rides the same callback; a mode's text may start with anything. */
    @Test
    void aPickerThatAsksSomethingElseIsShown() throws Exception {
        picker("Choose mode", "1. Cast that card without paying its mana cost.");
        assertShownUnanswered(1);
    }

    /** While the seat reconnects no answer goes to XMage, the player's or the pump's own. */
    @Test
    void castAsTheOnlyChoiceIsShownWhileTheSeatRecovers() throws Exception {
        pump.onXmageDisconnected();
        picker(PLAY, "1. Cast Stonecoil Serpent");
        assertShownUnanswered(1);
    }

    private void assertShownUnanswered(int options) throws Exception {
        settle();
        assertEquals(List.of(), sent);
        assertEquals(List.of(GamePrompt.Kind.CHOOSE_ABILITY), prompts().stream().map(GamePrompt::kind).toList());
        assertEquals(options, prompts().getFirst().options().size());
    }

    private void picker(String message, String... choices) {
        Map<UUID, String> byId = new LinkedHashMap<>();
        UUID[] ids = {FIRST, SECOND};
        for (int i = 0; i < choices.length; i++) {
            byId.put(ids[i], choices[i]);
        }
        callback(ClientCallbackMethod.GAME_CHOOSE_ABILITY, new AbilityPickerView(null, byId, message));
    }

    private void ask(String message) {
        callback(ClientCallbackMethod.GAME_ASK, new GameClientMessage(null, null, message));
    }

    private void callback(ClientCallbackMethod method, Object data) {
        pump.onCallback(new ClientCallback(method, gameId, data, false));
    }

    private List<GamePrompt> prompts() {
        return toClient.stream().filter(GamePrompt.class::isInstance).map(GamePrompt.class::cast).toList();
    }

    private List<PromptDone> done() {
        return toClient.stream().filter(PromptDone.class::isInstance).map(PromptDone.class::cast).toList();
    }

    private ServerMsg reply(long promptId, Answer answer) throws Exception {
        CompletableFuture<ServerMsg> reply = new CompletableFuture<>();
        pump.answer(new GameAnswer("c1", "g1", promptId, answer), reply::complete);
        return reply.get(5, TimeUnit.SECONDS);
    }

    /** A round trip through the pump: every callback before it has run. The answer itself is refused. */
    private void settle() throws Exception {
        assertInstanceOf(Err.class, reply(-1, new Answer.Confirm(true)));
    }
}
