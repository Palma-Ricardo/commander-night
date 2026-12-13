package night.bridge.scenario;

import mage.cards.decks.DeckCardInfo;
import mage.cards.decks.DeckCardLists;

/**
 * The default scenario deck (design §4): one commander and 99 copies of one
 * basic land. Every opening hand is seven of that basic, so the only cards
 * that differ from game to game are the ones a scenario puts down. It is not a
 * legal Commander deck; XMage accepts it only in test mode, which skips deck
 * validation, and the scenario harness refuses to run outside test mode.
 */
public final class StubDeck {

    /** The filler card; the passive brain discards these before anything else. */
    public static final String BASIC = "Forest";

    private static final int BASICS = 99;

    public static DeckCardLists build() {
        DeckCardLists deck = new DeckCardLists();
        for (int i = 0; i < BASICS; i++) {
            deck.getCards().add(new DeckCardInfo(BASIC, "262", "DTK"));
        }
        deck.getSideboard().add(new DeckCardInfo("Chishiro, the Shattered Blade", "1", "NEC"));
        return deck;
    }

    private StubDeck() {
    }
}
