package night.bridge.live;

import com.fasterxml.jackson.databind.JsonNode;
import io.javalin.Javalin;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import night.bridge.ai.Brain;
import night.bridge.ai.BrainContext;
import night.bridge.ai.HeuristicBrain;
import night.bridge.config.Config;
import night.bridge.game.Games;
import night.bridge.live.LiveHarness.Client;
import night.bridge.lobby.LobbyService;
import night.bridge.net.Codec;
import night.bridge.net.SessionRegistry;
import night.bridge.net.WsEndpoint;
import night.bridge.proto.Answer;
import night.bridge.proto.Json;
import night.bridge.proto.GamePrompt;
import night.bridge.proto.state.GameState;
import night.bridge.xmage.XmageGateway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;

import static night.bridge.live.LiveHarness.xmageUp;
import static night.bridge.live.ScenarioLiveTest.answer;
import static night.bridge.live.ScenarioLiveTest.idOf;
import static night.bridge.live.ScenarioLiveTest.names;
import static night.bridge.live.ScenarioLiveTest.openScenario;
import static night.bridge.live.ScenarioLiveTest.player;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * The heuristic AI on scripted boards. The test plays the hero seat with the brain
 * under test, so the board under study is the hero's and the hero always takes the
 * first turn; the other seats are passive. The board is built, the stub libraries
 * are all Forests, and the brain is deterministic, so these are hard asserts like
 * the rest of the scenario tier.
 *
 * <p>Requires a local XMage started with {@code -Dxmage.testMode=true}:
 * {@code mvn -Pscenario test}.
 */
@Tag("scenario")
class AiScenarioTest {

    private static final String HERO = "Ricardo";     // ScenarioLiveTest.openScenario joins as this

    /** The bridge's own mapper, lenient about the envelope fields ("t") the records don't carry. */
    private static final ObjectMapper WIRE = Json.MAPPER.copy()
            .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);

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
    void usesEachKindOfActivatedAbility() throws Exception {
        Client c = Client.connect(app.port(), "ai-abilities");
        JsonNode start = openScenario(c, "ai-abilities");
        String hero = start.path("me").path("playerId").asText();
        String bears = idOf(player(start, HERO).path("battlefield"), "Grizzly Bears");

        JsonNode end = playHeroUntil(c, "the end of the hero's turn",
                s -> !hero.equals(s.path("turn").path("activePlayerId").asText()));
        JsonNode me = player(end, HERO);

        assertTrue(names(me.path("graveyard")).containsKey("Evolving Wilds"),
                "fetch: Evolving Wilds was cracked — graveyard " + names(me.path("graveyard")));
        assertTrue(names(me.path("battlefield")).getOrDefault("Forest", 0) >= 5,
                "fetch: it found a land (3 + land drop + fetched) — " + names(me.path("battlefield")));
        assertEquals(bears, permanent(me, "Bonesplitter").path("attachedTo").asText(),
                "equip: Bonesplitter is on the Grizzly Bears");
        assertEquals("4", permanent(me, "Garruk Wildspeaker").path("loyalty").asText(),
                "loyalty: Garruk used his +1, and only that");
        assertTrue(names(player(end, "AI 1").path("graveyard")).containsKey("Llanowar Elves"),
                "removal: the Pyromancer shot AI 1's Elves");
        assertEquals(List.of(), c.auditor.violations, "protocol invariant violations");
    }

    /**
     * Plays the hero seat with the heuristic brain — each prompt and the state it
     * was asked against are decoded from the wire into the bridge's own records,
     * and the brain's answer goes back as a normal {@code game.answer} — until
     * {@code done} holds on the patch-applied state; returns that state.
     */
    private static JsonNode playHeroUntil(Client c, String what, Predicate<JsonNode> done) throws Exception {
        Brain brain = new HeuristicBrain();
        BrainContext ctx = new BrainContext();
        while (true) {
            JsonNode prompt = c.stash.poll();
            if (prompt == null) {
                JsonNode n = c.await(what, 90, f -> "game.prompt".equals(f.path("t").asText())
                        || (c.auditor.applied != null && done.test(c.auditor.applied)));
                if (c.auditor.applied != null && done.test(c.auditor.applied)) {
                    return c.auditor.applied;
                }
                prompt = n;
            }
            GameState state = WIRE.treeToValue(c.auditor.applied, GameState.class);
            GamePrompt asked = WIRE.treeToValue(prompt, GamePrompt.class);
            Answer decided = brain.decide(state, asked, ctx);
            answer(c, prompt, (com.fasterxml.jackson.databind.node.ObjectNode) WIRE.valueToTree(decided));
        }
    }

    private static JsonNode permanent(JsonNode player, String name) {
        for (JsonNode p : player.path("battlefield")) {
            if (name.equals(p.path("name").asText())) {
                return p;
            }
        }
        throw new AssertionError("no " + name + " on " + player.path("name").asText() + "'s battlefield: "
                + names(player.path("battlefield")));
    }
}
