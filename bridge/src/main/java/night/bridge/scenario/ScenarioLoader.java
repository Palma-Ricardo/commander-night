package night.bridge.scenario;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.dataformat.yaml.YAMLFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Reads a scenario file (design §4). Everything wrong with a file is collected
 * and reported together in one {@link ScenarioException}: unknown keys, bad
 * counts, and card names XMage's database doesn't hold. XMage itself only logs
 * a warning and skips an unknown card, so the name check here is what turns a
 * typo into an error instead of a quietly incomplete board.
 */
public final class ScenarioLoader {

    public static final class ScenarioException extends RuntimeException {
        public ScenarioException(String message) {
            super(message);
        }
    }

    private static final ObjectMapper YAML = new ObjectMapper(new YAMLFactory());
    private static final Pattern FILE_NAME = Pattern.compile("[A-Za-z0-9][A-Za-z0-9_-]{0,63}");
    private static final Pattern COUNTED = Pattern.compile("^(.+?)\\s+x(\\d+)$");
    /** XMage's own {@code SET-Card Name} form (SystemUtil.patternCardInfo). */
    private static final Pattern SET_PREFIX = Pattern.compile("^[0-9A-Z]{2,6}-(.+)$");
    private static final int MAX_AI_SEATS = 3;
    private static final int MAX_COUNT = 99;
    private static final int MAX_START_TURN = 5;

    private static final Map<String, Scenario.Zone> ZONES = Map.of(
            "battlefield", Scenario.Zone.BATTLEFIELD,
            "hand", Scenario.Zone.HAND,
            "graveyard", Scenario.Zone.GRAVEYARD,
            "exile", Scenario.Zone.EXILE,
            "library", Scenario.Zone.LIBRARY,
            "commander", Scenario.Zone.COMMANDER,
            "tokens", Scenario.Zone.TOKENS);

    /**
     * Loads {@code <dir>/<name>.yaml}.
     *
     * @param cardExists whether XMage's card database holds a card of exactly this name
     */
    public static Scenario load(Path dir, String name, Predicate<String> cardExists) {
        if (name == null || !FILE_NAME.matcher(name).matches()) {
            throw new ScenarioException("invalid scenario name '" + name + "'");
        }
        Path file = dir.resolve(name + ".yaml");
        String text;
        try {
            text = Files.readString(file);
        } catch (IOException e) {
            throw new ScenarioException("no scenario '" + name + "' (looked for " + file + ")");
        }
        return parse(name, text, cardExists);
    }

    public static Scenario parse(String name, String yaml, Predicate<String> cardExists) {
        JsonNode root;
        try {
            root = YAML.readTree(yaml);
        } catch (IOException e) {
            throw new ScenarioException("scenario '" + name + "' is not valid YAML: " + e.getMessage());
        }
        List<String> problems = new ArrayList<>();
        if (root == null || !root.isObject()) {
            throw new ScenarioException("scenario '" + name + "' is empty");
        }
        for (Iterator<String> it = root.fieldNames(); it.hasNext(); ) {
            String key = it.next();
            if (!List.of("name", "description", "startAt", "opponents", "seats").contains(key)) {
                problems.add("unknown key '" + key + "'");
            }
        }
        if (root.has("name") && !name.equals(root.get("name").asText())) {
            problems.add("name '" + root.get("name").asText() + "' does not match the file name '" + name + "'");
        }
        String description = root.path("description").asText("");

        int startTurn = 1;
        JsonNode startAt = root.get("startAt");
        if (startAt != null) {
            startTurn = startAt.path("turn").asInt(1);
            if (startTurn < 1 || startTurn > MAX_START_TURN) {
                problems.add("startAt.turn must be 1.." + MAX_START_TURN + ", got " + startTurn);
            }
            String step = startAt.path("step").asText("main1");
            if (!"main1".equals(step)) {
                problems.add("startAt.step '" + step + "' is not supported (only main1)");
            }
        }

        boolean heuristic = false;
        String opponents = root.path("opponents").asText("passive");
        switch (opponents) {
            case "passive" -> heuristic = false;
            case "heuristic" -> heuristic = true;
            default -> problems.add("opponents must be 'passive' or 'heuristic', got '" + opponents + "'");
        }

        Map<String, Scenario.Seat> seats = new LinkedHashMap<>();
        JsonNode seatsNode = root.path("seats");
        seats.put(Scenario.HERO, seat(Scenario.HERO, seatsNode.get(Scenario.HERO), cardExists, problems));
        int ai = 0;
        for (Iterator<String> it = seatsNode.fieldNames(); it.hasNext(); ) {
            String seatName = it.next();
            if (Scenario.HERO.equals(seatName)) {
                continue;
            }
            ai++;
            if (!seatName.equals("ai" + ai)) {
                problems.add("seat '" + seatName + "': AI seats are named ai1.." + "ai" + MAX_AI_SEATS
                        + " in order");
                continue;
            }
            if (ai > MAX_AI_SEATS) {
                problems.add("at most " + MAX_AI_SEATS + " AI seats");
                continue;
            }
            seats.put(seatName, seat(seatName, seatsNode.get(seatName), cardExists, problems));
        }
        if (ai == 0) {
            problems.add("at least one AI seat (ai1) is required");
        }
        if (!problems.isEmpty()) {
            throw new ScenarioException("scenario '" + name + "': " + String.join("; ", problems));
        }
        return new Scenario(name, description, startTurn, heuristic, seats);
    }

    private static Scenario.Seat seat(String seatName, JsonNode node, Predicate<String> cardExists,
                                      List<String> problems) {
        Map<Scenario.Zone, List<Scenario.Entry>> zones = new EnumMap<>(Scenario.Zone.class);
        String deck = null;
        if (node == null || node.isNull()) {
            return new Scenario.Seat(null, zones);
        }
        for (Iterator<Map.Entry<String, JsonNode>> it = node.fields(); it.hasNext(); ) {
            Map.Entry<String, JsonNode> field = it.next();
            String key = field.getKey();
            if ("deck".equals(key)) {
                deck = field.getValue().asText();
                continue;
            }
            Scenario.Zone zone = ZONES.get(key.toLowerCase(Locale.ROOT));
            if (zone == null) {
                problems.add(seatName + ": unknown zone '" + key + "'");
                continue;
            }
            List<Scenario.Entry> entries = new ArrayList<>();
            for (JsonNode item : field.getValue()) {
                Scenario.Entry entry = entry(item.asText().strip());
                if (entry.count() < 1 || entry.count() > MAX_COUNT) {
                    problems.add(seatName + "." + key + ": count of '" + entry.name() + "' must be 1.."
                            + MAX_COUNT);
                } else if (zone != Scenario.Zone.TOKENS && !knownCard(entry.name(), cardExists)) {
                    problems.add(seatName + "." + key + ": unknown card '" + entry.name() + "'");
                } else if (entry.name().contains(":")) {
                    // ':' is the init.txt field separator; no XMage card name carries one
                    problems.add(seatName + "." + key + ": '" + entry.name() + "' contains ':'");
                } else {
                    entries.add(entry);
                }
            }
            zones.put(zone, List.copyOf(entries));
        }
        return new Scenario.Seat(deck, zones);
    }

    static Scenario.Entry entry(String text) {
        Matcher m = COUNTED.matcher(text);
        return m.matches()
                ? new Scenario.Entry(m.group(1).strip(), Integer.parseInt(m.group(2)))
                : new Scenario.Entry(text, 1);
    }

    /** The card name without a {@code SET-} prefix, for matching against game state. */
    public static String bareName(String name, Predicate<String> cardExists) {
        if (cardExists.test(name)) {
            return name;
        }
        Matcher m = SET_PREFIX.matcher(name);
        return m.matches() ? m.group(1) : name;
    }

    private static boolean knownCard(String name, Predicate<String> cardExists) {
        return cardExists.test(bareName(name, cardExists));
    }

    private ScenarioLoader() {
    }
}
