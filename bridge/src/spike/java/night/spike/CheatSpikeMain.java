package night.spike;

import mage.cards.decks.DeckCardInfo;
import mage.cards.decks.DeckCardLists;
import mage.choices.Choice;
import mage.interfaces.callback.ClientCallback;
import mage.view.CardView;
import mage.view.GameClientMessage;
import mage.view.GameView;
import mage.view.PermanentView;
import mage.view.PlayerView;
import mage.view.TableClientMessage;
import night.bridge.xmage.CallbackTap;
import night.bridge.xmage.SeatSession;
import night.bridge.xmage.TableRecipe;

import java.io.PrintWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

/**
 * Scenario-harness spike S0 (docs/plans/2026-12-12-scenario-harness.md §8).
 *
 * Needs a local XMage started with {@code -Dxmage.testMode=true}. Seats four
 * HUMAN sessions with stub decks (one commander + 99 Forest), scripts the
 * opening, fires {@code cheatShow} from the hero seat on its first priority,
 * and records what XMage does. Questions it answers:
 *
 * <ol>
 *   <li>Does the stub deck load, and is the opening hand all Forests?</li>
 *   <li>Can a bridge seat always make the hero the starting player?</li>
 *   <li>Does the cheat arrive as a "Choose commands group" choice ask, and do
 *       the commands land in the named zones for every seat?</li>
 *   <li>After the cheat, does XMage re-fire the interrupted priority ask
 *       (design §3.2), and does the ask accept a card the cheat just added?</li>
 * </ol>
 *
 * Run: {@code mvn -Pspike -Dspike.main=night.spike.CheatSpikeMain compile exec:exec}
 */
public final class CheatSpikeMain {

    private static final String HOST = "127.0.0.1";
    private static final int PORT = 17171;
    private static final Path INIT_TXT = Path.of("vendor/xmage-dist/xmage/mage-server/config/init.txt");
    private static final String GROUP = "night-spike";
    private static final String GROUP_ASK = "Choose commands group to run";
    private static final String[] NAMES = {"spike_hero", "spike_ai1", "spike_ai2", "spike_ai3"};
    private static final int HERO = 0;
    private static final long PACE_MILLIS = 200;
    private static final long REFIRE_WAIT_MILLIS = 5_000;
    private static final long DEADLINE_MILLIS = 150_000;

    private record Event(int seat, ClientCallback cb) {
    }

    private static final LinkedBlockingQueue<Event> queue = new LinkedBlockingQueue<>();
    private static final long t0 = System.currentTimeMillis();
    private static PrintWriter out;

    private static final SeatSession[] seats = new SeatSession[4];
    private static final UUID[] playerIds = new UUID[4];
    private static final GameView[] views = new GameView[4];
    private static UUID gameId;

    // hero script state
    private static boolean cheatFired;
    private static long cheatFiredAt;
    private static boolean groupAnswered;
    private static long groupAnsweredAt;
    private static int heroSelectsAfterGroup;
    private static boolean castSent;
    private static boolean typeChosen;
    private static int heroSelectsAfterType;

    public static void main(String[] args) throws Exception {
        long stamp = System.currentTimeMillis();
        Path logFile = Path.of("bridge/logs/cheat-spike-" + stamp + ".log");
        Files.createDirectories(logFile.getParent());
        out = new PrintWriter(Files.newBufferedWriter(logFile), true);
        say("logging to " + logFile);

        for (int i = 0; i < 4; i++) {
            int seat = i;
            SeatSession s = new SeatSession(NAMES[i]);
            s.sink(cb -> queue.add(new Event(seat, cb)));
            s.tap(CallbackTap.open(Path.of("bridge/logs/tap"), "cheat-spike-" + stamp + "-" + NAMES[i]));
            if (!s.connect(HOST, PORT)) {
                say("FAILED to connect " + NAMES[i] + " (is XMage running?)");
                System.exit(1);
            }
            seats[i] = s;
        }
        boolean testMode = seats[HERO].session().isTestMode();
        say("server testMode=" + testMode);
        if (!testMode) {
            say("server is not in test mode; start it with -Dxmage.testMode=true");
            System.exit(1);
        }

        List<TableRecipe.HumanSeat> humans = new ArrayList<>();
        for (SeatSession s : seats) {
            humans.add(new TableRecipe.HumanSeat(s, stubDeck()));
        }
        UUID tableId = TableRecipe.createAndStart("cheat spike", humans);
        say("table " + tableId + " started");

        int exit = 1;
        try {
            exit = run();
        } finally {
            for (SeatSession s : seats) {
                s.close();
            }
            out.close();
        }
        System.exit(exit);
    }

    /** One commander + 99 Forest: only legal because test mode skips deck validation. */
    private static DeckCardLists stubDeck() {
        DeckCardLists deck = new DeckCardLists();
        for (int i = 0; i < 99; i++) {
            deck.getCards().add(new DeckCardInfo("Forest", "262", "DTK"));
        }
        deck.getSideboard().add(new DeckCardInfo("Chishiro, the Shattered Blade", "1", "NEC"));
        return deck;
    }

    private static int run() throws Exception {
        while (System.currentTimeMillis() - t0 < DEADLINE_MILLIS) {
            Event e = queue.poll(250, TimeUnit.MILLISECONDS);
            if (e != null) {
                if (handle(e)) {
                    return 0;
                }
                continue;
            }
            // quiet: was the interrupted priority ask re-fired after the cheat?
            if (groupAnswered && !castSent && heroSelectsAfterGroup == 0
                    && System.currentTimeMillis() - groupAnsweredAt > REFIRE_WAIT_MILLIS) {
                say("FINDING 3.2: NO re-fire of the hero's priority ask within "
                        + REFIRE_WAIT_MILLIS + " ms of the cheat finishing");
                castBanner("into the HELD (pre-cheat) ask");
            }
        }
        say("DEADLINE hit without finishing the script");
        return 1;
    }

    /** Returns true when the script is complete. */
    private static boolean handle(Event e) throws Exception {
        int seat = e.seat();
        ClientCallback cb = e.cb();
        Object data = cb.getData();
        String who = NAMES[seat];
        switch (cb.getMethod()) {
            case START_GAME -> {
                TableClientMessage msg = (TableClientMessage) data;
                gameId = msg.getGameId();
                playerIds[seat] = msg.getPlayerId();
                seats[seat].session().joinGame(gameId);
                say(who + " START_GAME player=" + msg.getPlayerId());
            }
            case GAME_INIT -> {
                views[seat] = (GameView) data;
                if (seat == HERO) {
                    say("hero GAME_INIT " + board(views[HERO]));
                }
            }
            case GAME_UPDATE -> {
                views[seat] = (GameView) data;
                if (seat == HERO) {
                    say("hero GAME_UPDATE " + board(views[HERO]));
                }
            }
            case GAME_UPDATE_AND_INFORM, GAME_INFORM_PERSONAL -> {
                GameClientMessage msg = (GameClientMessage) data;
                if (msg.getGameView() != null) {
                    views[seat] = msg.getGameView();
                }
                if (seat == HERO) {
                    say("hero " + cb.getMethod() + " \"" + msg.getMessage() + "\"");
                }
            }
            case GAME_TARGET -> {
                GameClientMessage msg = (GameClientMessage) data;
                view(seat, msg);
                say(who + " GAME_TARGET \"" + msg.getMessage() + "\" targets=" + size(msg.getTargets()));
                UUID pick = msg.getMessage() != null && msg.getMessage().contains("starting player")
                        ? heroPlayerId()
                        : msg.getTargets().iterator().next();
                pace();
                seats[seat].session().sendPlayerUUID(gameId, pick);
                say(who + " -> uuid " + pick + (pick.equals(heroPlayerId()) ? " (hero)" : ""));
            }
            case GAME_ASK -> {
                GameClientMessage msg = (GameClientMessage) data;
                view(seat, msg);
                say(who + " GAME_ASK \"" + msg.getMessage() + "\" -> false");
                pace();
                seats[seat].session().sendPlayerBoolean(gameId, false);
            }
            case GAME_SELECT -> {
                GameClientMessage msg = (GameClientMessage) data;
                view(seat, msg);
                if (seat != HERO) {
                    pace();
                    seats[seat].session().sendPlayerBoolean(gameId, false);
                    return false;
                }
                return heroSelect(msg);
            }
            case GAME_PLAY_MANA -> {
                GameClientMessage msg = (GameClientMessage) data;
                view(seat, msg);
                UUID forest = untappedForest(views[seat], who);
                say(who + " GAME_PLAY_MANA \"" + msg.getMessage() + "\" -> forest " + forest);
                pace();
                seats[seat].session().sendPlayerUUID(gameId, forest);
            }
            case GAME_CHOOSE_CHOICE -> {
                GameClientMessage msg = (GameClientMessage) data;
                Choice choice = msg.getChoice();
                String message = choice.getMessage();
                if (GROUP_ASK.equals(message)) {
                    String key = null;
                    for (Map.Entry<String, String> entry : choice.getKeyChoices().entrySet()) {
                        say("  group " + entry.getKey() + " = " + entry.getValue());
                        if (entry.getValue().startsWith(GROUP)) {
                            key = entry.getKey();
                        }
                    }
                    say(who + " GAME_CHOOSE_CHOICE \"" + message + "\" (+"
                            + (System.currentTimeMillis() - cheatFiredAt) + " ms after cheatShow) -> key " + key);
                    pace();
                    seats[seat].session().sendPlayerString(gameId, key);
                    groupAnswered = true;
                    groupAnsweredAt = System.currentTimeMillis();
                } else {
                    boolean keyed = choice.isKeyChoice();
                    int n = keyed ? choice.getKeyChoices().size() : choice.getChoices().size();
                    boolean elf = keyed ? choice.getKeyChoices().containsValue("Elf") : choice.getChoices().contains("Elf");
                    say(who + " GAME_CHOOSE_CHOICE \"" + message + "\" keyed=" + keyed + " options=" + n
                            + " hasElf=" + elf + " -> Elf");
                    pace();
                    seats[seat].session().sendPlayerString(gameId, "Elf");
                    typeChosen = true;
                }
            }
            case GAME_OVER, GAME_ERROR -> say(who + " " + cb.getMethod() + " " + data);
            default -> {
                if (seat == HERO) {
                    say("hero (" + cb.getMethod() + ")");
                }
            }
        }
        return false;
    }

    private static boolean heroSelect(GameClientMessage msg) throws Exception {
        GameView v = views[HERO];
        say("hero GAME_SELECT turn=" + v.getTurn() + " step=" + v.getStep()
                + " active=" + v.getActivePlayerName() + " \"" + strip(msg.getMessage()) + "\"");
        if (!cheatFired) {
            say("hero opening state " + board(v));
            Files.writeString(INIT_TXT, String.join("\n",
                    "[" + GROUP + "]",
                    "battlefield:" + NAMES[0] + ":Forest:3",
                    "hand:" + NAMES[0] + ":Patchwork Banner:1",
                    "library:" + NAMES[0] + ":Llanowar Elves:1",
                    "graveyard:" + NAMES[0] + ":Lightning Bolt:1",
                    "battlefield:" + NAMES[1] + ":Grizzly Bears:2",
                    "hand:" + NAMES[2] + ":Counterspell:1",
                    "exiled:" + NAMES[3] + ":Sol Ring:1",
                    ""));
            cheatFired = true;
            cheatFiredAt = System.currentTimeMillis();
            boolean ok = seats[HERO].session().cheatShow(gameId, playerIds[HERO]);
            say("hero cheatShow -> " + ok + " (priority ask left unanswered)");
            return false;
        }
        if (groupAnswered && !castSent) {
            heroSelectsAfterGroup++;
            say("FINDING 3.2: priority ask RE-FIRED +" + (System.currentTimeMillis() - groupAnsweredAt)
                    + " ms after the group answer");
            castBanner("into the re-fired ask");
            return false;
        }
        if (typeChosen) {
            heroSelectsAfterType++;
            say("hero final state " + board(v));
            return true;
        }
        // banner on the stack, or anything else: pass
        pace();
        seats[HERO].session().sendPlayerBoolean(gameId, false);
        say("hero -> pass");
        return false;
    }

    private static void castBanner(String how) throws Exception {
        GameView v = views[HERO];
        say("hero post-cheat state " + board(v));
        for (PlayerView p : v.getPlayers()) {
            say("  " + p.getName() + " battlefield=" + names(p.getBattlefield().values())
                    + " graveyard=" + names(p.getGraveyard().values())
                    + " exile=" + names(p.getExile().values())
                    + " hand=" + p.getHandCount() + " library=" + p.getLibraryCount());
        }
        UUID banner = null;
        for (CardView c : v.getMyHand().values()) {
            if ("Patchwork Banner".equals(c.getName())) {
                banner = c.getId();
            }
        }
        castSent = true;
        if (banner == null) {
            say("Patchwork Banner is NOT in the hero's hand view; cannot continue");
            return;
        }
        pace();
        seats[HERO].session().sendPlayerUUID(gameId, banner);
        say("hero -> cast Patchwork Banner " + banner + " " + how);
    }

    private static UUID heroPlayerId() {
        return playerIds[HERO];
    }

    private static void view(int seat, GameClientMessage msg) {
        if (msg.getGameView() != null) {
            views[seat] = msg.getGameView();
        }
    }

    private static UUID untappedForest(GameView v, String owner) {
        for (PlayerView p : v.getPlayers()) {
            if (!p.getName().equals(owner)) {
                continue;
            }
            for (PermanentView perm : p.getBattlefield().values()) {
                if ("Forest".equals(perm.getName()) && !perm.isTapped()) {
                    return perm.getId();
                }
            }
        }
        throw new IllegalStateException("no untapped Forest for " + owner);
    }

    private static String board(GameView v) {
        StringBuilder sb = new StringBuilder("turn=" + v.getTurn() + " step=" + v.getStep()
                + " hand=" + names(v.getMyHand().values()));
        for (PlayerView p : v.getPlayers()) {
            if (p.getName().equals(NAMES[HERO])) {
                sb.append(" battlefield=").append(names(p.getBattlefield().values()));
            }
        }
        return sb.toString();
    }

    private static String names(java.util.Collection<? extends CardView> cards) {
        return cards.stream().collect(Collectors.groupingBy(CardView::getName, java.util.TreeMap::new,
                Collectors.counting())).toString();
    }

    private static int size(java.util.Collection<?> c) {
        return c == null ? 0 : c.size();
    }

    private static String strip(String html) {
        return html == null ? null : html.replaceAll("<[^>]+>", "");
    }

    private static void pace() throws InterruptedException {
        Thread.sleep(PACE_MILLIS);
    }

    private static void say(String line) {
        String stamped = String.format("[%6d ms] %s", System.currentTimeMillis() - t0, line);
        System.out.println(stamped);
        if (out != null) {
            out.println(stamped);
        }
    }

    private CheatSpikeMain() {
    }
}
