import { READING_STALE_AFTER_MS, type TrendPoint } from "./shared";

/** How long a Station has stayed below some height. Used for Rises and Notify Heights. */
export interface BelowClock {
    /** Reading time, epoch ms, moved later by any silence that must not count. */
    belowSince?: number;
    /** The Reading that ended the last such silence, so it is discounted only once. */
    resumedAt?: number;
}

/**
 * The clock after a Reading below the height, taken at `at`. The same object when nothing
 * changed. Callers drop the clock themselves on a Reading that is not below.
 */
export function advanceBelowClock(
    clock: BelowClock,
    at: number,
    trend: TrendPoint[],
    isBelow: (reading: TrendPoint) => boolean
): BelowClock & { belowSince: number } {
    const previous = trend.filter((p) => p.timestamp < at).sort((a, b) => b.timestamp - a.timestamp)[0];
    const { belowSince } = clock;
    // No previous Reading means hours of silence (the Trend holds three), so start again.
    if (belowSince === undefined || !previous || !isBelow(previous)) return { belowSince: at };

    // A Reading speaks for the time until it is Stale. Silence after that does not count
    // as below, but does not start the clock again either: gaps of 45 to 60 minutes are
    // routine, and the wait would then hardly ever end.
    const silence = at - previous.timestamp - READING_STALE_AFTER_MS;
    const discount = silence > 0 && belowSince < at && clock.resumedAt !== at;
    return discount ? { belowSince: belowSince + silence, resumedAt: at } : { ...clock, belowSince };
}
