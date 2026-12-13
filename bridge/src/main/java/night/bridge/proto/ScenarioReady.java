package night.bridge.proto;

import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.List;

/**
 * Scenario harness (protocol §5): the board a {@code lobby.create scenario}
 * asked for is set up and the seat's game messages start now, with a keyframe.
 * {@code problems} lists requested cards that did not land; empty means absent.
 */
public record ScenarioReady(
        @JsonProperty(required = true) String name,
        List<String> problems) implements ServerMsg {

    public ScenarioReady {
        problems = problems == null || problems.isEmpty() ? null : List.copyOf(problems);
    }
}
