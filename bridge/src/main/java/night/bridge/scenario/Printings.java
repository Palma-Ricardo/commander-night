package night.bridge.scenario;

import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;

/**
 * Picks one printing per card name, the same one every run.
 *
 * <p>XMage's cheat takes {@code Card Name} or {@code SET-Card Name} and picks at
 * random among whatever matches, so an unpinned card shows different art on every
 * run and can land on a printing Scryfall has no image for (design §12). It has no
 * way to name a collector number, so the only handle is a set that prints the card
 * exactly once. Among those this prefers an ordinary printing (a plain numeric
 * collector number, a three-letter set code: promo sets use longer ones) and then
 * the lowest set code. The choice is arbitrary but stable; a scenario that cares
 * which art it gets writes {@code SET-Card Name} itself.
 */
public final class Printings {

    /** One row of XMage's card table for a name. */
    public record Printing(String setCode, String cardNumber) {
    }

    /** What XMage's cheat accepts as a set prefix (SystemUtil.patternCardInfo). */
    private static final Pattern CHEAT_SET = Pattern.compile("[0-9A-Z]{3,6}");
    private static final Pattern PLAIN_NUMBER = Pattern.compile("[0-9]+");

    /**
     * @return {@code SET-name}, or {@code name} unchanged when no set prints it
     *         exactly once (basic lands: the cheat stays random among that set's arts)
     */
    public static String pin(String name, List<Printing> printings) {
        Map<String, Integer> perSet = new TreeMap<>();
        for (Printing p : printings) {
            perSet.merge(p.setCode(), 1, Integer::sum);
        }
        return printings.stream()
                .filter(p -> perSet.get(p.setCode()) == 1 && CHEAT_SET.matcher(p.setCode()).matches())
                .min(Comparator
                        .comparing((Printing p) -> !PLAIN_NUMBER.matcher(p.cardNumber()).matches())
                        .thenComparing(p -> p.setCode().length())
                        .thenComparing(Printing::setCode))
                .map(p -> p.setCode() + "-" + name)
                .orElse(name);
    }

    private Printings() {
    }
}
