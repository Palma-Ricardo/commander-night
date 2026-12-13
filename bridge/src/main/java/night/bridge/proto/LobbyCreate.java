package night.bridge.proto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** Create a lobby (protocol §5). Acked with the join code. */
public record LobbyCreate(
        @JsonProperty(required = true) String id,
        @JsonProperty(required = true) String format,
        String name,
        // scenario harness: a scenario file name; the lobby launches it when the host joins
        String scenario) implements ClientMsg {

    public LobbyCreate(String id, String format, String name) {
        this(id, format, name, null);
    }

    public static final String FORMAT_COMMANDER_FFA = "commander-ffa";
}
