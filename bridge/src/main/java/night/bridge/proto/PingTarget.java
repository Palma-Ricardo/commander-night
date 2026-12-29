package night.bridge.proto;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * What a ping points at (protocol §10.1). The wire has no discriminator: the
 * fields present pick the shape. Jackson's DEDUCTION settles on the first
 * distinguishing field and would accept a target carrying both shapes, so
 * {@link #of} decides instead.
 */
public sealed interface PingTarget {

    /** A public card or permanent, by id. */
    record Card(String card) implements PingTarget {

        /** Max id length (protocol §10.1; the relay checks it). XMage's ids are 36-character UUIDs. */
        public static final int MAX_LENGTH = 64;
    }

    /** A point inside a seat's quadrant; {@code u}, {@code v} in [0,1] (the relay checks the range). */
    record Point(String seat, double u, double v) implements PingTarget {
    }

    @JsonCreator
    static PingTarget of(
            @JsonProperty("card") String card,
            @JsonProperty("seat") String seat,
            @JsonProperty("u") Double u,
            @JsonProperty("v") Double v) {
        if (card != null && seat == null && u == null && v == null) {
            return new Card(card);
        }
        if (card == null && seat != null && u != null && v != null) {
            return new Point(seat, u, v);
        }
        throw new IllegalArgumentException("ping target must be {card} or {seat, u, v}");
    }
}
