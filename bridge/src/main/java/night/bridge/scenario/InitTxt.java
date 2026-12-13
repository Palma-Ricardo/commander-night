package night.bridge.scenario;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.UnaryOperator;

/**
 * Renders a {@link Scenario} as the single command group XMage's cheat reads
 * from {@code config/init.txt} (design §3): one {@code zone:Player:Card:count}
 * line per entry, players named by their XMage username.
 */
public final class InitTxt {

    /**
     * @param group     the group header; the director picks it back out of XMage's group choice
     * @param usernames scenario seat name → XMage username
     * @param printing  card name → the name to hand the cheat, usually with a set
     *                  pinned ({@link Printings}); not applied to token class names
     */
    public static String render(Scenario scenario, String group, Map<String, String> usernames,
                                UnaryOperator<String> printing) {
        List<String> lines = new ArrayList<>();
        lines.add("[" + group + "]");
        for (Map.Entry<String, Scenario.Seat> seat : scenario.seats().entrySet()) {
            String player = usernames.get(seat.getKey());
            if (player == null) {
                throw new IllegalArgumentException("no username for seat " + seat.getKey());
            }
            for (Scenario.Zone zone : Scenario.Zone.values()) {
                List<Scenario.Entry> entries = seat.getValue().zone(zone);
                if (zone == Scenario.Zone.LIBRARY) {
                    // each command puts its cards on top, so the first listed goes in last
                    entries = entries.reversed();
                }
                for (Scenario.Entry e : entries) {
                    String card = zone == Scenario.Zone.TOKENS ? e.name() : printing.apply(e.name());
                    lines.add(zone.command() + ":" + player + ":" + card + ":" + e.count());
                }
            }
        }
        return String.join("\n", lines) + "\n";
    }

    private InitTxt() {
    }
}
