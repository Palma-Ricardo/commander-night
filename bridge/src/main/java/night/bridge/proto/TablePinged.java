package night.bridge.proto;

/**
 * A ping relayed to every seat, the sender included (protocol §10.1).
 * {@code playerId} is the sender.
 */
public record TablePinged(String gameId, String playerId, PingTarget target) implements ServerMsg {
}
