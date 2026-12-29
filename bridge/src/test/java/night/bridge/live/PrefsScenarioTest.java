package night.bridge.live;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.javalin.Javalin;
import night.bridge.ai.BrainContext;
import night.bridge.ai.PassiveBrain;
import night.bridge.config.Config;
import night.bridge.game.Games;
import night.bridge.live.LiveHarness.Client;
import night.bridge.lobby.LobbyService;
import night.bridge.net.Codec;
import night.bridge.net.SessionRegistry;
import night.bridge.net.WsEndpoint;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.Json;
import night.bridge.proto.state.GameState;
import night.bridge.xmage.XmageGateway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;

import static night.bridge.live.LiveHarness.json;
import static night.bridge.live.LiveHarness.xmageUp;
import static night.bridge.live.ScenarioLiveTest.answer;
import static night.bridge.live.ScenarioLiveTest.nextPrompt;
import static night.bridge.live.ScenarioLiveTest.openScenario;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * Stop preferences on a running game (protocol §9 {@code prefs}): XMage applies them to the
 * seat's player mid-game. The hero only ever passes and discards on an empty board, so the
 * steps it is asked in depend on nothing but its stops.
 *
 * <p>Requires a local XMage server on 17171 in test mode, like {@link ScenarioLiveTest}.
 */
@Tag("scenario")
class PrefsScenarioTest {

    private static final ObjectMapper WIRE = Json.MAPPER.copy()
            .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
    private static final int SEATS = 4;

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
    @Timeout(value = 4, unit = TimeUnit.MINUTES)
    void anUpkeepStopAppliesMidGame() throws Exception {
        Client c = Client.connect(app.port(), "prefs");
        int turn = openScenario(c, "controls-upkeep-stop").path("turn").path("n").asInt();

        // XMage's default stops: a full cycle, up to the main phase of the hero's next turn
        List<String> asked = new ArrayList<>();
        JsonNode main = passUntilMainOf(c, turn + SEATS, asked);
        assertFalse(asked.contains("UPKEEP"), "no upkeep stop by default, asked in " + asked);

        ObjectNode action = json.createObjectNode().put("kind", "prefs").put("autoOrderTriggers", true);
        ObjectNode stops = action.putObject("stops");
        stops.putArray("mine").add("UPKEEP").add("PRE_MAIN").add("POST_MAIN");
        stops.putArray("theirs").add("PRE_MAIN").add("POST_MAIN");
        c.awaitAck("prefs", c.send("game.action",
                Map.of("gameId", main.path("gameId").asText(), "action", action)));

        // the same cycle again, starting from the ask still pending
        c.stash.addFirst(main);
        asked.clear();
        passUntilMainOf(c, turn + 2 * SEATS, asked);
        assertTrue(asked.contains("UPKEEP"), "the new stop applies on the hero's next turn, asked in " + asked);

        assertEquals(List.of(), c.auditor.violations, "protocol invariant violations");
    }

    /**
     * Passes (and discards at cleanup) up to the hero's precombat main of game turn
     * {@code turn}, whose prompt is returned unanswered. Adds to {@code asked} the step
     * of every priority prompt the hero got on their own turns along the way.
     */
    private static JsonNode passUntilMainOf(Client c, int turn, List<String> asked) throws Exception {
        PassiveBrain passive = new PassiveBrain("Ricardo", Set.of("Forest"));
        BrainContext ctx = new BrainContext();
        while (true) {
            JsonNode prompt = nextPrompt(c);
            JsonNode state = c.auditor.applied;
            JsonNode now = state.path("turn");
            String step = now.path("step").asText();
            if ("priority".equals(prompt.path("kind").asText())
                    && now.path("activePlayerId").asText().equals(state.path("me").path("playerId").asText())) {
                asked.add(step);
                if (now.path("n").asInt() == turn && "PRE_MAIN".equals(step)) {
                    return prompt;
                }
            }
            assertTrue(now.path("n").asInt() <= turn, "ran past turn " + turn + ", asked in " + asked);
            answer(c, prompt, WIRE.valueToTree(passive.decide(WIRE.treeToValue(state, GameState.class),
                    WIRE.treeToValue(prompt, GamePrompt.class), ctx)));
        }
    }
}
