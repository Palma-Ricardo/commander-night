package night.bridge.proto;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonSetter;
import com.fasterxml.jackson.annotation.Nulls;

import java.util.Objects;

/**
 * A drag of one of the sender's cards (protocol §10.2). {@code final_} (wire
 * {@code final}) is false while the drag is still in progress.
 */
public record TableMove(
        @JsonProperty(required = true) String id,
        @JsonProperty(required = true) String gameId,
        @JsonProperty(required = true) String card,
        // required=true still lets an explicit null through, as 0.0 or false
        @JsonProperty(required = true) @JsonSetter(nulls = Nulls.FAIL) double u,
        @JsonProperty(required = true) @JsonSetter(nulls = Nulls.FAIL) double v,
        @JsonProperty(value = "final", required = true) @JsonSetter(nulls = Nulls.FAIL) boolean final_)
        implements ClientMsg {

    public TableMove {
        Objects.requireNonNull(gameId, "gameId");
        Objects.requireNonNull(card, "card");
    }
}
