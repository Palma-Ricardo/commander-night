package night.bridge.proto;

import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.Objects;

/** Lays the sender's cards out again on the default grid (protocol §10.2). */
public record TableTidy(
        @JsonProperty(required = true) String id,
        @JsonProperty(required = true) String gameId) implements ClientMsg {

    public TableTidy {
        Objects.requireNonNull(gameId, "gameId");
    }
}
