package night.bridge.game;

import java.time.Duration;
import java.util.function.LongSupplier;

/**
 * Token bucket for one seat's table pings (protocol §10.1) or its live card moves
 * (§10.2). Not thread-safe: the seat's pump thread owns it.
 */
final class PingLimiter {

    static final int BURST = 4;
    static final Duration REFILL = Duration.ofMillis(750);
    static final int MOVE_BURST = 20;
    static final Duration MOVE_REFILL = Duration.ofMillis(40);

    private final int burst;
    private final long refillNanos;
    private final LongSupplier nanoClock;
    private int tokens;
    private long refilledAt;

    PingLimiter(int burst, Duration refill, LongSupplier nanoClock) {
        this.burst = burst;
        this.refillNanos = refill.toNanos();
        this.nanoClock = nanoClock;
        this.tokens = burst;
        this.refilledAt = nanoClock.getAsLong();
    }

    boolean tryAcquire() {
        long now = nanoClock.getAsLong();
        long earned = (now - refilledAt) / refillNanos;
        tokens = (int) Math.min(burst, tokens + earned);
        // a full bucket banks no time; otherwise keep the part period
        refilledAt = tokens == burst ? now : refilledAt + earned * refillNanos;
        if (tokens == 0) {
            return false;
        }
        tokens--;
        return true;
    }
}
