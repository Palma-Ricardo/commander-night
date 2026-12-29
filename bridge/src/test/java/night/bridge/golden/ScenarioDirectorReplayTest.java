package night.bridge.golden;

import mage.interfaces.callback.ClientCallback;
import mage.interfaces.callback.ClientCallbackMethod;
import mage.remote.Session;
import night.bridge.ai.PassiveBrain;
import night.bridge.game.GameCoordinator;
import night.bridge.game.Games;
import night.bridge.game.SeatPump;
import night.bridge.net.GatedSink;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.ScenarioReady;
import night.bridge.proto.ServerMsg;
import night.bridge.proto.StateKeyframe;
import night.bridge.proto.TableLayoutMsg;
import night.bridge.scenario.Scenario;
import night.bridge.scenario.ScenarioDirector;
import night.bridge.scenario.ScenarioLoader;
import night.bridge.xmage.SeatSession;
import night.bridge.xmage.XmageAnswers;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.BooleanSupplier;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Replays the hero seat of scenario spike S0 (2026-12-12, a test-mode XMage 1.4.63)
 * through a real seat pump driven by a {@link ScenarioDirector}, against a session
 * that records what the bridge sends. The fixture is the hero's first 19 callbacks:
 * the starting-player ask (#7), the mulligan ask (#8), its first priority (#15), the
 * cheat's "Choose commands group to run" (#16), and the priority XMage re-fires from
 * the built board (#18).
 *
 * <p>What it pins down (design §5.3): one answer per ask and no others, the first
 * priority left unanswered, the cheat requested exactly once with init.txt on disk,
 * and a browser that sees nothing until {@code scenario.ready}, then a keyframe and
 * the pending prompt.
 */
class ScenarioDirectorReplayTest {

    private static final Path SETUP = GoldenFixtures.DIR.resolve("replay/scenario-hero-setup.ser");
    private static final int STARTING_PLAYER = 7;
    private static final int MULLIGAN = 8;
    private static final int FIRST_PRIORITY = 15;
    private static final int GROUP_CHOICE = 16;
    private static final int REFIRED_PRIORITY = 18;

    private record Sent(String method, List<Object> args) {
    }

    @Test
    void buildsTheBoardWithOneAnswerPerAskAndHandsOverWithAKeyframe(@TempDir Path configDir)
            throws Exception {
        List<ClientCallback> tap = new ArrayList<>();
        GoldenFixtures.readTap(SETUP, tap::add);
        assertEquals(19, tap.size());
        assertEquals(ClientCallbackMethod.GAME_TARGET, tap.get(STARTING_PLAYER).getMethod());
        assertEquals(ClientCallbackMethod.GAME_ASK, tap.get(MULLIGAN).getMethod());
        assertEquals(ClientCallbackMethod.GAME_SELECT, tap.get(FIRST_PRIORITY).getMethod());
        assertEquals(ClientCallbackMethod.GAME_CHOOSE_CHOICE, tap.get(GROUP_CHOICE).getMethod());
        assertEquals(ClientCallbackMethod.GAME_SELECT, tap.get(REFIRED_PRIORITY).getMethod());

        List<Sent> sent = new CopyOnWriteArrayList<>();
        List<String> cheats = new CopyOnWriteArrayList<>();
        Path initFile = configDir.resolve("init.txt");
        Session session = (Session) Proxy.newProxyInstance(
                Session.class.getClassLoader(), new Class<?>[]{Session.class},
                (proxy, method, args) -> {
                    if (method.getName().equals("cheatShow")) {
                        // what XMage would read at this moment
                        cheats.add(Files.exists(initFile) ? Files.readString(initFile) : "<no init.txt>");
                        return true;
                    }
                    if (method.getName().startsWith("sendPlayer")) {
                        sent.add(new Sent(method.getName(), args == null ? List.of() : Arrays.asList(args)));
                        return true;
                    }
                    Class<?> r = method.getReturnType();
                    return r == boolean.class ? false : r == int.class ? 0 : r == Optional.class ? Optional.empty() : null;
                });

        // the board the spike's init.txt built, as a scenario
        Scenario scenario = ScenarioLoader.parse("spike", """
                seats:
                  hero:
                    battlefield: [Forest x3]
                    hand: [Patchwork Banner]
                    graveyard: [Lightning Bolt]
                    library: [Llanowar Elves]
                  ai1:
                    battlefield: [Grizzly Bears x2]
                  ai2:
                    hand: [Counterspell]
                  ai3:
                    exile: [Sol Ring]
                """, name -> true);
        Map<String, String> usernames = Map.of(
                "hero", "spike_hero", "ai1", "spike_ai1", "ai2", "spike_ai2", "ai3", "spike_ai3");
        // only the hero is a seat of this coordinator, so the AI names pass through unmapped
        Map<String, String> displayNames = Map.of(
                "hero", "Ricardo", "ai1", "spike_ai1", "ai2", "spike_ai2", "ai3", "spike_ai3");

        List<ServerMsg> browser = new CopyOnWriteArrayList<>();
        GatedSink gate = new GatedSink(browser::add);
        ScenarioDirector director = new ScenarioDirector(scenario, "night-spike", configDir,
                usernames, displayNames, name -> name, name -> name,
                new PassiveBrain("Ricardo", Set.of("Forest")), gate);
        GameCoordinator coordinator = new GameCoordinator("SPIKE", new Games(), null, 60_000);
        SeatPump pump = coordinator.addSeat("u-hero", "Ricardo", new SeatSession("spike_hero", session),
                gate, 200, 50, 100, () -> false);
        pump.driver(director);
        director.attach(pump);
        try {
            // opening: starting player → the hero, then keep
            feed(pump, tap.subList(0, STARTING_PLAYER + 1));
            await(() -> sent.size() == 1, "the starting-player answer: " + sent);
            assertEquals("sendPlayerUUID", sent.get(0).method());
            feed(pump, tap.subList(STARTING_PLAYER + 1, MULLIGAN + 1));
            await(() -> sent.size() == 2, "the mulligan answer: " + sent);
            assertEquals("sendPlayerBoolean", sent.get(1).method());
            assertEquals(false, sent.get(1).args().get(1), "keep");

            // first priority: not answered; the cheat is requested instead
            feed(pump, tap.subList(MULLIGAN + 1, FIRST_PRIORITY + 1));
            await(() -> cheats.size() == 1, "the cheat request");
            String init = cheats.getFirst();
            assertTrue(init.contains("[night-spike]"), init);
            assertTrue(init.contains("hand:spike_hero:Patchwork Banner:1"), init);
            assertTrue(init.contains("battlefield:spike_ai1:Grizzly Bears:2"), init);
            Thread.sleep(500);
            assertEquals(2, sent.size(), "the interrupted priority ask must stay unanswered: " + sent);

            // XMage asks which group; ours is entry 6
            feed(pump, tap.subList(FIRST_PRIORITY + 1, GROUP_CHOICE + 1));
            await(() -> sent.size() == 3, "the group answer: " + sent);
            assertEquals("sendPlayerString", sent.get(2).method());
            assertEquals("6", sent.get(2).args().get(1));
            assertTrue(browser.isEmpty(), "the browser sees none of the setup: " + browser);

            // the board lands and XMage re-fires priority: hand the seat over
            feed(pump, tap.subList(GROUP_CHOICE + 1, REFIRED_PRIORITY + 1));
            await(() -> browser.size() >= 4, "the hand-over: " + browser);
            Thread.sleep(500);
            ScenarioReady ready = assertInstanceOf(ScenarioReady.class, browser.get(0));
            assertEquals("spike", ready.name());
            assertNull(ready.problems(), "every requested card is on the board");
            assertInstanceOf(StateKeyframe.class, browser.get(1));
            assertInstanceOf(TableLayoutMsg.class, browser.get(2));
            GamePrompt prompt = assertInstanceOf(GamePrompt.class, browser.get(3));
            assertEquals(GamePrompt.Kind.PRIORITY, prompt.kind());
            assertTrue(director.isReady());
            for (ServerMsg msg : browser) {
                if (msg instanceof night.bridge.proto.LogEntry line) {
                    assertFalse(line.kind() == night.bridge.proto.LogEntry.Kind.STATUS,
                            "no stale status banner in the hand-over's log tail: " + line.text());
                }
            }

            assertEquals(3, sent.size(), "one answer per ask, and the hero's prompt is the browser's: " + sent);
            assertEquals(1, cheats.size());
            for (Sent s : sent) {
                assertFalse(s.args().contains(XmageAnswers.NUDGE), "no sentinel sends: " + sent);
            }
            assertFalse(Files.exists(initFile), "init.txt is removed once the board is built");
        } finally {
            pump.close();
        }
    }

    private static void feed(SeatPump pump, List<ClientCallback> callbacks) {
        for (ClientCallback cb : callbacks) {
            cb.decompressData();   // SeatSession decompresses before the pump sees a callback
            pump.onCallback(cb);
        }
    }

    private static void await(BooleanSupplier done, String what) throws InterruptedException {
        long deadline = System.nanoTime() + 5_000_000_000L;
        while (!done.getAsBoolean() && System.nanoTime() < deadline) {
            Thread.sleep(20);
        }
        assertTrue(done.getAsBoolean(), "timed out waiting for " + what);
    }
}
