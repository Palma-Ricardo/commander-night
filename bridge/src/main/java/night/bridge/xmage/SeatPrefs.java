package night.bridge.xmage;

import mage.players.net.SkipPrioritySteps;
import mage.players.net.UserData;
import night.bridge.proto.GameAction;
import night.bridge.proto.GameAction.Action.Prefs.StopStep;

import java.util.List;

/** Protocol seat preferences (§9 {@code prefs}) as the XMage UserData that carries them. */
public final class SeatPrefs {

    private SeatPrefs() {
    }

    /**
     * XMage's default UserData with only the stops, trigger auto-order and mana
     * auto-payment changed. {@code autoMana} is the seat's last {@code autoMana}
     * choice: XMage replaces every field with what is sent, so leaving it at the
     * default would turn auto-payment back on.
     */
    public static UserData toUserData(GameAction.Action.Prefs prefs, boolean autoMana) {
        UserData userData = UserData.getDefaultUserDataView();
        setStops(userData.getUserSkipPrioritySteps().getYourTurn(), prefs.stops().mine());
        setStops(userData.getUserSkipPrioritySteps().getOpponentTurn(), prefs.stops().theirs());
        userData.setAutoOrderTrigger(prefs.autoOrderTriggers());
        userData.setManaPoolAutomatic(autoMana);
        return userData;
    }

    /** A true flag means "stop here", despite XMage's class name. */
    private static void setStops(SkipPrioritySteps flags, List<StopStep> stops) {
        flags.setUpkeep(stops.contains(StopStep.UPKEEP));
        flags.setDraw(stops.contains(StopStep.DRAW));
        flags.setMain1(stops.contains(StopStep.PRE_MAIN));
        flags.setBeforeCombat(stops.contains(StopStep.BEGIN_COMBAT));
        flags.setEndOfCombat(stops.contains(StopStep.END_COMBAT));
        flags.setMain2(stops.contains(StopStep.POST_MAIN));
        flags.setEndOfTurn(stops.contains(StopStep.END_TURN));
    }
}
