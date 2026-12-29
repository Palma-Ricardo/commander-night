package night.bridge.proto;

/**
 * Where a battlefield card lies (protocol §10.2): its center over {@code seat}'s
 * board rectangle, {@code u}, {@code v} in [0,1].
 */
public record CardSpot(String card, String seat, double u, double v) {
}
