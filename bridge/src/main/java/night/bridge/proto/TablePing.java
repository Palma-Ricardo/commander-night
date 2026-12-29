package night.bridge.proto;

import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.Objects;

/**
 * A ping at the table (protocol §10.1). The bridge relays it itself, never
 * through XMage; it returns to every seat as a {@link TablePinged}.
 */
public record TablePing(
        @JsonProperty(required = true) String id,
        @JsonProperty(required = true) String gameId,
        @JsonProperty(required = true) PingTarget target) implements ClientMsg {

    public TablePing {
        // required=true still lets an explicit "target": null through
        Objects.requireNonNull(target, "target");
    }
}
