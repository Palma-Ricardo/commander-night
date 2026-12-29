package night.bridge.proto;

import java.util.List;

/**
 * These cards are now here (protocol §10.2). {@code by} is the moving player,
 * null for the bridge's default spots; {@code live} is true for a drag still in
 * progress. Both are omitted from the wire when null.
 */
public record TablePlaced(String gameId, List<CardSpot> spots, String by, Boolean live) implements ServerMsg {
}
