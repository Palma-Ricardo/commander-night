package night.bridge.live;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.javalin.Javalin;
import night.bridge.config.Config;
import night.bridge.game.Games;
import night.bridge.live.LiveHarness.Client;
import night.bridge.lobby.LobbyService;
import night.bridge.net.Codec;
import night.bridge.net.SessionRegistry;
import night.bridge.net.WsEndpoint;
import night.bridge.xmage.XmageGateway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import static night.bridge.live.LiveHarness.json;
import static night.bridge.live.LiveHarness.xmageUp;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * The scenario harness end to end (docs/plans/2026-12-12-scenario-harness.md,
 * milestone S1): a browser-shaped client asks for a scenario and lands on the
 * exact board, with every card the file names where it should be.
 *
 * <p>Everything here is a hard assert. The board is built, not drawn, so nothing
 * depends on chance: the same cards, the same turn, the same prompt every run.
 *
 * <p>Requires a local XMage server on 17171 <b>started with
 * {@code -Dxmage.testMode=true}</b>: run {@code mvn -Pscenario test}. Against a
 * server that is up but not in test mode the tests fail (the bridge refuses the
 * scenario), which is the guard working.
 */
@Tag("scenario")
class ScenarioLiveTest {

    private static final String HERO = "Ricardo";

    private Javalin app;
    private LobbyService lobby;
    private XmageGateway gateway;
    private SessionRegistry registry;

    @BeforeEach
    void boot() {
        assumeTrue(xmageUp(), "local XMage server on 17171 required (vendor/xmage-dist)");
        Config config = new Config("127.0.0.1:0", new Config.Xmage("127.0.0.1", 17171),
                100, new Config.LogBackfill(200, 50), true,
                "../vendor/xmage-dist/xmage/mage-client/sample-decks/Commander", 900,
                new Config.Scenarios(true, "../scenarios",
                        "../vendor/xmage-dist/xmage/mage-server/config"));
        Games games = new Games();
        registry = new SessionRegistry(games);
        gateway = new XmageGateway(config);
        lobby = new LobbyService(registry, gateway, games, config);
        app = new WsEndpoint(new Codec(), registry, lobby, games, gateway::health).buildApp();
        app.start("127.0.0.1", 0);
    }

    @AfterEach
    void stop() {
        if (app != null) {
            app.stop();
            lobby.close();
            gateway.close();
            registry.close();
        }
    }

    @Test
    @Timeout(value = 3, unit = TimeUnit.MINUTES)
    void landsOnTheBoardAndPlaysTheCreatureTypeChoice() throws Exception {
        Client c = Client.connect(app.port(), "scenario");
        JsonNode state = openScenario(c, "creature-type-choice");

        // the board, exactly as scenarios/creature-type-choice.yaml asks
        assertEquals(1, state.path("turn").path("n").asInt());
        String me = state.path("me").path("playerId").asText();
        assertEquals(me, state.path("turn").path("activePlayerId").asText(), "the hero goes first");
        assertEquals(4, state.path("players").size());
        assertEquals(Map.of("Forest", 3), names(player(state, HERO).path("battlefield")));
        assertEquals(Map.of("Forest", 8, "Patchwork Banner", 1), names(state.path("me").path("hand")));
        assertEquals(Map.of("Lightning Bolt", 1), names(player(state, HERO).path("graveyard")));
        assertEquals(Map.of("Grizzly Bears", 2), names(player(state, "AI 1").path("battlefield")));
        assertEquals(8, player(state, "AI 2").path("handSize").asInt(), "7 Forests + the Counterspell");
        assertEquals(Map.of("Sol Ring", 1), names(player(state, "AI 3").path("exile")));
        // library: 99 - 7 opening - 1 draw + the Llanowar Elves put on top
        assertEquals(92, player(state, HERO).path("librarySize").asInt());

        // the hero's prompt is a real priority ask that offers the Banner
        JsonNode prompt = c.await("the hero's priority prompt", 15,
                n -> "game.prompt".equals(n.path("t").asText()));
        assertEquals("priority", prompt.path("kind").asText());
        String banner = idOf(state.path("me").path("hand"), "Patchwork Banner");
        assertTrue(prompt.path("playable").has(banner), "the Banner is castable: " + prompt);

        // play the line: cast it, pay with the three Forests, pass, choose Elf
        answer(c, prompt, json.createObjectNode().put("type", "object").put("objectId", banner));
        boolean chose = false;
        int payments = 0;
        while (!chose) {
            JsonNode p = nextPrompt(c);
            switch (p.path("kind").asText()) {
                case "payMana" -> {
                    payments++;
                    answer(c, p, json.createObjectNode().put("type", "object")
                            .put("objectId", p.path("sources").get(0).asText()));
                }
                case "priority" -> answer(c, p, json.createObjectNode().put("type", "confirm").put("value", false));
                case "chooseOption" -> {
                    assertTrue(p.path("message").asText().contains("creature type"), p.toString());
                    String elf = null;
                    for (JsonNode option : p.path("options")) {
                        if ("Elf".equals(option.path("text").asText())) {
                            elf = option.path("key").asText();
                        }
                    }
                    assertTrue(elf != null, "Elf is offered among " + p.path("options").size() + " types");
                    answer(c, p, json.createObjectNode().put("type", "option").put("key", elf));
                    chose = true;
                }
                default -> throw new AssertionError("unexpected prompt in a scripted line: " + p);
            }
        }
        assertEquals(3, payments, "{3} paid one Forest at a time");
        c.await("the Banner on the battlefield", 15, n -> c.auditor.applied != null
                && names(player(c.auditor.applied, HERO).path("battlefield")).containsKey("Patchwork Banner"));
        assertEquals(List.of(), c.auditor.violations, "protocol invariant violations");
    }

    @Test
    @Timeout(value = 3, unit = TimeUnit.MINUTES)
    void turnTwoStartLeavesCreaturesReadyToAttack() throws Exception {
        Client c = Client.connect(app.port(), "scenario-t2");
        JsonNode state = openScenario(c, "turn-two-combat");

        // four players, hero first: the hero's second turn is game turn 5
        assertEquals(5, state.path("turn").path("n").asInt());
        String me = state.path("me").path("playerId").asText();
        assertEquals(me, state.path("turn").path("activePlayerId").asText());
        JsonNode battlefield = player(state, HERO).path("battlefield");
        assertEquals(Map.of("Forest", 3, "Grizzly Bears", 2, "Llanowar Elves", 1), names(battlefield));
        for (JsonNode permanent : battlefield) {
            assertFalse(permanent.path("summoningSick").asBoolean(false),
                    permanent.path("name").asText() + " is past summoning sickness");
            assertFalse(permanent.path("tapped").asBoolean(), permanent.path("name").asText() + " is untapped");
        }
        assertTrue(names(state.path("me").path("hand")).containsKey("Giant Growth"),
                "the scenario's hand card survived the turn-1 cleanup discard");
        assertEquals(Map.of("Grizzly Bears", 1), names(player(state, "AI 1").path("battlefield")));
        for (String ai : List.of("AI 1", "AI 2", "AI 3")) {
            assertEquals(40, player(state, ai).path("life").asInt(), "nobody attacked during setup");
        }

        JsonNode prompt = c.await("the hero's priority prompt", 15,
                n -> "game.prompt".equals(n.path("t").asText()));
        assertEquals("priority", prompt.path("kind").asText());
        assertEquals(List.of(), c.auditor.violations, "protocol invariant violations");
    }

    @Test
    @Timeout(value = 1, unit = TimeUnit.MINUTES)
    void unknownScenarioIsRejectedAtCreate() throws Exception {
        Client c = Client.connect(app.port(), "scenario-bad");
        c.hello(Map.of());
        String id = c.send("lobby.create", Map.of("format", "commander-ffa", "scenario", "no-such-scenario"));
        JsonNode error = c.awaitAllowingErrors("the rejection", 10,
                n -> "error".equals(n.path("t").asText()) && id.equals(n.path("re").asText()));
        assertEquals("LOBBY_STATE", error.path("code").asText());
        assertTrue(error.path("message").asText().contains("no scenario 'no-such-scenario'"), error.toString());
    }

    /**
     * Creates and joins a scenario lobby; returns the keyframe state the seat is
     * handed. Asserts the browser saw no game traffic before {@code scenario.ready}
     * and that the ready message reports no problems.
     */
    private static JsonNode openScenario(Client c, String name) throws Exception {
        c.hello(Map.of());
        c.awaitAck("lobby.create", c.send("lobby.create",
                Map.of("format", "commander-ffa", "scenario", name)));
        String code = c.await("lobby.state with code", 10,
                n -> "lobby.state".equals(n.path("t").asText()) && n.hasNonNull("code")).get("code").asText();
        // the hand-over is the §14 resume shape: a keyframe at whatever seq setup reached
        c.auditor.expectResume();
        String join = c.send("lobby.join", Map.of("code", code, "displayName", HERO));

        List<String> early = new ArrayList<>();
        JsonNode ready = c.await("scenario.ready", 90, n -> {
            String t = n.path("t").asText();
            if (t.startsWith("game.")) {
                early.add(t);
            }
            return "scenario.ready".equals(t);
        });
        assertEquals(List.of(), early, "no game traffic reaches the browser during setup");
        assertEquals(name, ready.path("name").asText());
        assertFalse(ready.has("problems"), "the board matches the scenario: " + ready);
        assertTrue(c.stash.isEmpty());
        assertTrue(join != null);

        JsonNode keyframe = c.await("the hand-over keyframe", 15,
                n -> "game.state".equals(n.path("t").asText()));
        return keyframe.path("state");
    }

    private static JsonNode nextPrompt(Client c) throws Exception {
        JsonNode stashed = c.stash.poll();
        return stashed != null ? stashed
                : c.await("the next prompt", 30, n -> "game.prompt".equals(n.path("t").asText()));
    }

    private static void answer(Client c, JsonNode prompt, ObjectNode answer) {
        c.send("game.answer", Map.of("gameId", prompt.path("gameId").asText(),
                "promptId", prompt.path("promptId").asLong(), "answer", answer));
    }

    private static JsonNode player(JsonNode state, String name) {
        for (JsonNode p : state.path("players")) {
            if (name.equals(p.path("name").asText())) {
                return p;
            }
        }
        throw new AssertionError("no player named " + name + " in " + state.path("players"));
    }

    private static Map<String, Integer> names(JsonNode cards) {
        Map<String, Integer> counts = new java.util.TreeMap<>();
        for (JsonNode card : cards) {
            counts.merge(card.path("name").asText(), 1, Integer::sum);
        }
        return counts;
    }

    private static String idOf(JsonNode cards, String name) {
        for (JsonNode card : cards) {
            if (name.equals(card.path("name").asText())) {
                return card.path("id").asText();
            }
        }
        throw new AssertionError("no " + name + " in " + cards);
    }
}
