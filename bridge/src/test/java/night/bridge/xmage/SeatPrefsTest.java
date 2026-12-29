package night.bridge.xmage;

import mage.players.net.UserData;
import night.bridge.proto.GameAction.Action.Prefs;
import night.bridge.proto.GameAction.Action.Prefs.StopStep;
import night.bridge.proto.GameAction.Action.Prefs.Stops;
import org.junit.jupiter.api.Test;

import java.util.List;

import static night.bridge.proto.GameAction.Action.Prefs.StopStep.END_TURN;
import static night.bridge.proto.GameAction.Action.Prefs.StopStep.POST_MAIN;
import static night.bridge.proto.GameAction.Action.Prefs.StopStep.UPKEEP;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class SeatPrefsTest {

    @Test
    void stopsMapToXmageFlags() {
        var prefs = new Prefs(new Stops(List.of(UPKEEP, POST_MAIN), List.of(END_TURN)), false);
        UserData ud = SeatPrefs.toUserData(prefs, true);
        var mine = ud.getUserSkipPrioritySteps().getYourTurn();
        var theirs = ud.getUserSkipPrioritySteps().getOpponentTurn();
        assertTrue(mine.isUpkeep());
        assertTrue(mine.isMain2());
        assertFalse(mine.isMain1());
        assertFalse(mine.isDraw());
        assertTrue(theirs.isEndOfTurn());
        assertFalse(theirs.isMain1());
        assertFalse(ud.isAutoOrderTrigger());
        assertTrue(ud.isManaPoolAutomatic());
    }

    /** Each step alone, so two swapped flags cannot cancel out. */
    @Test
    void eachStepSetsExactlyItsOwnFlag() {
        for (StopStep step : StopStep.values()) {
            var stops = SeatPrefs.toUserData(new Prefs(new Stops(List.of(step), List.of()), true), true)
                    .getUserSkipPrioritySteps();
            var mine = stops.getYourTurn();
            List<Boolean> flags = List.of(mine.isUpkeep(), mine.isDraw(), mine.isMain1(),
                    mine.isBeforeCombat(), mine.isEndOfCombat(), mine.isMain2(), mine.isEndOfTurn());
            for (StopStep other : StopStep.values()) {
                assertEquals(other == step, flags.get(other.ordinal()), step + " alone, flag " + other);
            }
            assertFalse(stops.getOpponentTurn().isMain1(), "nothing leaks onto opponents' turns");
        }
    }

    @Test
    void everythingElseKeepsXmageDefaults() {
        UserData ud = SeatPrefs.toUserData(new Prefs(new Stops(List.of(), List.of()), true), false);
        UserData def = UserData.getDefaultUserDataView();
        assertFalse(ud.isManaPoolAutomatic());
        assertTrue(ud.isAutoOrderTrigger());
        assertEquals(def.confirmEmptyManaPool(), ud.confirmEmptyManaPool());
        assertEquals(def.isPassPriorityCast(), ud.isPassPriorityCast());
        assertEquals(def.isPassPriorityActivation(), ud.isPassPriorityActivation());
        assertEquals(def.isUseFirstManaAbility(), ud.isUseFirstManaAbility());
        assertEquals(def.getAutoTargetLevel(), ud.getAutoTargetLevel());
        assertEquals(def.isManaPoolAutomaticRestricted(), ud.isManaPoolAutomaticRestricted());
        assertEquals(def.isUseSameSettingsForReplacementEffects(), ud.isUseSameSettingsForReplacementEffects());
        assertEquals(def.askMoveToGraveOrder(), ud.askMoveToGraveOrder());
        assertEquals(def.isAllowRequestHandToAll(), ud.isAllowRequestHandToAll());
    }
}
