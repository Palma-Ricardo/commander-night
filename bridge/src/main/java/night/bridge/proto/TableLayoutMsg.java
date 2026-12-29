package night.bridge.proto;

import java.util.List;

/** Every card's spot, sent to one seat; replaces what its client holds (protocol §10.2). */
public record TableLayoutMsg(String gameId, List<CardSpot> spots) implements ServerMsg {
}
