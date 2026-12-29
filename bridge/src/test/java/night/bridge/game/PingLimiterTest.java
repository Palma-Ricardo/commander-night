package night.bridge.game;

import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PingLimiterTest {

    private final AtomicLong nanos = new AtomicLong(-5_000_000_000L); // nanoTime may be negative
    private final PingLimiter limiter = new PingLimiter(4, Duration.ofMillis(750), nanos::get);

    private void advance(long millis) {
        nanos.addAndGet(Duration.ofMillis(millis).toNanos());
    }

    private int drain() {
        int taken = 0;
        while (taken < 100 && limiter.tryAcquire()) {
            taken++;
        }
        return taken;
    }

    @Test
    void aBurstOfFourThenNothing() {
        assertEquals(4, drain());
        assertFalse(limiter.tryAcquire());
    }

    @Test
    void oneTokenReturnsEveryRefillPeriod() {
        drain();
        advance(749);
        assertFalse(limiter.tryAcquire());
        advance(1);
        assertTrue(limiter.tryAcquire());
        assertFalse(limiter.tryAcquire());
    }

    @Test
    void partPeriodsAreKeptWhileRefilling() {
        drain();
        advance(1_000); // one token, 250 ms towards the next
        assertEquals(1, drain());
        advance(500);
        assertEquals(1, drain());
    }

    @Test
    void theBucketCapsAtTheBurst() {
        drain();
        advance(10_000);
        assertEquals(4, drain());
    }

    @Test
    void aFullBucketBanksNoExtraTime() {
        advance(700);
        assertEquals(4, drain());
        advance(50);
        assertFalse(limiter.tryAcquire());
    }
}
