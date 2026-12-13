package night.bridge.scenario;

import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;

class InitTxtTest {

    @Test
    void rendersOneGroupWithXmageUsernames() {
        Scenario s = ScenarioLoader.parse("demo", """
                seats:
                  hero:
                    hand: [Patchwork Banner]
                    battlefield: [Forest x3]
                    library: [Llanowar Elves, Grizzly Bears x2]
                    tokens: [TreasureToken x2]
                  ai1:
                    exile: [Sol Ring]
                    commander: [Silvercoat Lion]
                """, name -> true);
        assertEquals("""
                [night-ABC123]
                battlefield:cn_ABC123_1:Forest:3
                hand:cn_ABC123_1:Patchwork Banner:1
                library:cn_ABC123_1:Grizzly Bears:2
                library:cn_ABC123_1:Llanowar Elves:1
                token:cn_ABC123_1:TreasureToken:2
                exiled:cn_ABC123_ai1:C21-Sol Ring:1
                commander:cn_ABC123_ai1:Silvercoat Lion:1
                """,
                InitTxt.render(s, "night-ABC123", Map.of("hero", "cn_ABC123_1", "ai1", "cn_ABC123_ai1"),
                        // a pinned printing; the token line is a class name and must pass through
                        name -> name.equals("Sol Ring") || name.equals("TreasureToken") ? "C21-" + name : name));
    }
}
