package night.bridge.scenario;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import night.bridge.scenario.Printings.Printing;
import org.junit.jupiter.api.Test;

class PrintingsTest {

    @Test
    void prefersAnOrdinaryPrintingAndIgnoresRowOrder() {
        List<Printing> rows = new ArrayList<>(List.of(
                new Printing("40K", "252*"),      // odd collector number
                new Printing("PM21", "12"),       // promo set
                new Printing("M21", "12"),
                new Printing("C21", "263"),
                new Printing("LEA", "1"), new Printing("LEA", "2")));   // two arts in one set
        assertEquals("C21-Sol Ring", Printings.pin("Sol Ring", rows));
        Collections.reverse(rows);
        assertEquals("C21-Sol Ring", Printings.pin("Sol Ring", rows));
    }

    @Test
    void leavesTheNameAloneWhenNoSetPrintsItOnce() {
        assertEquals("Forest", Printings.pin("Forest",
                List.of(new Printing("DTK", "262"), new Printing("DTK", "263"))));
        assertEquals("Forest", Printings.pin("Forest", List.of()));
    }

    @Test
    void skipsSetCodesTheCheatCannotParse() {
        assertEquals("M21-Opt", Printings.pin("Opt",
                List.of(new Printing("H1", "3"), new Printing("M21", "59"))));
    }
}
