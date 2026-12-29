package night.bridge.proto;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonSubTypes;
import com.fasterxml.jackson.annotation.JsonTypeInfo;

import java.util.List;
import java.util.Objects;

/**
 * A player-initiated action that needs no pending prompt (protocol §9):
 * concede, priority skips, rollback request, mana auto-payment toggle,
 * trigger-order reset, undo, seat preferences. Maps onto XMage's {@code sendPlayerAction} channel
 * (protocol §15); runs on the seat pump so it serializes with answers.
 */
public record GameAction(
        @JsonProperty(required = true) String id,
        @JsonProperty(required = true) String gameId,
        @JsonProperty(required = true) Action action) implements ClientMsg {

    @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, include = JsonTypeInfo.As.PROPERTY, property = "kind")
    @JsonSubTypes({
            @JsonSubTypes.Type(value = Action.Concede.class, name = "concede"),
            @JsonSubTypes.Type(value = Action.Skip.class, name = "skip"),
            @JsonSubTypes.Type(value = Action.RequestRollback.class, name = "requestRollback"),
            @JsonSubTypes.Type(value = Action.AutoMana.class, name = "autoMana"),
            @JsonSubTypes.Type(value = Action.TriggerOrder.class, name = "triggerOrder"),
            @JsonSubTypes.Type(value = Action.Undo.class, name = "undo"),
            @JsonSubTypes.Type(value = Action.Prefs.class, name = "prefs"),
    })
    public sealed interface Action {

        record Concede() implements Action {
        }

        /** Skip priority until…; {@code cancel} clears all active skips. */
        record Skip(@JsonProperty(required = true) Mode mode) implements Action {

            public enum Mode {
                @JsonProperty("stack") STACK,
                @JsonProperty("endOfTurn") END_OF_TURN,
                @JsonProperty("nextMain") NEXT_MAIN,
                @JsonProperty("myNextTurn") MY_NEXT_TURN,
                @JsonProperty("endStepBeforeMyTurn") END_STEP_BEFORE_MY_TURN,
                @JsonProperty("cancel") CANCEL
            }
        }

        /** {@code turns:0} = to the start of the current turn (XMage semantics). */
        record RequestRollback(@JsonProperty(required = true) int turns) implements Action {
        }

        record AutoMana(@JsonProperty(required = true) boolean enabled) implements Action {
        }

        record TriggerOrder(@JsonProperty(required = true) Mode mode) implements Action {

            public enum Mode {
                @JsonProperty("reset") RESET
            }
        }

        /**
         * Take back mana tapped at priority (XMage {@code UNDO}). Only for a plain priority prompt:
         * a cast or activation in progress is taken back by canceling its open prompt instead.
         */
        record Undo() implements Action {
        }

        /** Replaces the seat's stops and trigger auto-order. Nulls are rejected at decode time. */
        record Prefs(@JsonProperty(required = true) Stops stops,
                     @JsonProperty(required = true) boolean autoOrderTriggers) implements Action {

            public Prefs {
                Objects.requireNonNull(stops, "stops");
            }

            /** Steps to stop at on the seat's own turns and on opponents' turns. */
            public record Stops(@JsonProperty(required = true) List<StopStep> mine,
                                @JsonProperty(required = true) List<StopStep> theirs) {

                public Stops {
                    mine = List.copyOf(mine);
                    theirs = List.copyOf(theirs);
                }
            }

            public enum StopStep {
                UPKEEP, DRAW, PRE_MAIN, BEGIN_COMBAT, END_COMBAT, POST_MAIN, END_TURN
            }
        }
    }
}
