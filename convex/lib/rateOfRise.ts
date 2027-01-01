/**
 * Rate of Rise: how fast the water at a Station is climbing (#138). Shown in the app
 * and used by the Notification rules (ADR-0004), so there is one calculation.
 *
 * Pure, like `stationRules.ts`: callers pass `now` in; this module never reads the clock.
 */
import type { TrendPoint } from "./snapshotContract";
import { evaluateStation, isReadingStale, type StationRulesInput } from "./stationRules";

const MIN = 60_000;
/** The Reading compared against is the one closest to this long before the Reading the rise is measured to. */
const TARGET_GAP_MS = 60 * MIN;
const MIN_GAP_MS = 40 * MIN;
const MAX_GAP_MS = 90 * MIN;
const MIN_READINGS = 3;
const MIN_RISE_METRES = 0.1;
/** A step this big between two Readings may be a sensor glitch: Station 832 once moved 2.25 m in 20 minutes. */
const JUMP_METRES = 1;

/**
 * The real change and the real time between two Readings, never scaled to a neat hour.
 * For metres per hour, divide one by the other.
 */
export interface RateOfRise {
    metres: number;
    minutes: number;
    /**
     * Time of the Reading the rise was measured to, in ms. Earlier than the current
     * Reading when that one is a jump up that nothing confirms yet.
     */
    measuredTo: number;
}

type TrendReading = Pick<TrendPoint, "timestamp" | "currentLevel">;

/**
 * How much the Station rose over about an hour up to its current Reading, or null when
 * there is no rise worth showing or we cannot tell. When the current Reading is an
 * unconfirmed jump up, the rise is measured to the last confirmed one instead: a river
 * climbing 1 m or more at every Reading would otherwise show nothing (#146).
 */
export function rateOfRise(
    station: Pick<StationRulesInput, "station_status" | "current_levels">,
    trend: readonly TrendReading[],
    now: number
): RateOfRise | null {
    const { isStale, isOffline } = evaluateStation(station, now);
    if (!station.current_levels || isStale || isOffline) return null;

    const readings = readingsUpTo(station.current_levels, trend);
    const latest = readings[readings.length - 1];
    if (readings.length < MIN_READINGS) return null;

    const trusted = withoutUnconfirmedJumps(readings);
    // The first Reading is always trusted, so there is an end. It is `latest` unless that jumped.
    const end = trusted[trusted.length - 1];
    if (latest.currentLevel < end.currentLevel || isReadingStale(end.timestamp, now)) return null;

    const gap = (r: TrendReading) => end.timestamp - r.timestamp;
    const offTarget = (r: TrendReading) => Math.abs(gap(r) - TARGET_GAP_MS);
    const [base] = trusted
        .filter((r) => gap(r) >= MIN_GAP_MS && gap(r) <= MAX_GAP_MS)
        .sort((a, b) => offTarget(a) - offTarget(b));
    if (!base) return null;

    const metres = metresBetween(base, end);
    return metres >= MIN_RISE_METRES ? { metres, minutes: gap(base) / MIN, measuredTo: end.timestamp } : null;
}

/**
 * The Station's Readings, oldest first, ending with its own current one. The Trend is a
 * separate file, so it can be a publish behind or ahead of the Station. Go by the
 * Station's own Reading, the height people are shown.
 */
function readingsUpTo(current: { current_level: number; updated_at: string }, trend: readonly TrendReading[]): TrendReading[] {
    const latest: TrendReading = { timestamp: Date.parse(current.updated_at), currentLevel: current.current_level };
    const earlier = trend.filter((r) => r.timestamp < latest.timestamp).sort((a, b) => a.timestamp - b.timestamp);
    return [...earlier, latest];
}

/**
 * The Station's latest Reading that is not an unconfirmed jump, or null without any
 * Reading. Usually the current one.
 */
export function lastConfirmedReading(
    station: Pick<StationRulesInput, "current_levels">,
    trend: readonly TrendReading[]
): TrendReading | null {
    if (!station.current_levels) return null;
    const trusted = withoutUnconfirmedJumps(readingsUpTo(station.current_levels, trend));
    return trusted[trusted.length - 1];
}

/**
 * Drops each Reading that jumped from the last trusted one, unless the next Reading
 * confirms it by being closer to the new height than to the old one, or beyond it.
 */
function withoutUnconfirmedJumps(readings: readonly TrendReading[]): TrendReading[] {
    const trusted: TrendReading[] = [];
    readings.forEach((reading, i) => {
        // Not `.at(-1)`: browsers before Safari 15.4 lack it, and Vite adds no polyfill.
        const previous: TrendReading | undefined = trusted[trusted.length - 1];
        const step = previous ? metresBetween(previous, reading) : 0;
        if (previous && Math.abs(step) >= JUMP_METRES) {
            const next = readings[i + 1];
            const confirmed = next !== undefined && metresBetween(previous, next) / step > 0.5;
            if (!confirmed) return;
        }
        trusted.push(reading);
    });
    return trusted;
}

/** Metres from one Reading to a later one, to the millimetre: 3.3 - 3.2 is 0.0999... in floating point. */
function metresBetween(from: TrendReading, to: TrendReading): number {
    return Math.round((to.currentLevel - from.currentLevel) * 1000) / 1000;
}

/** A height difference to the centimetre, without trailing zeros: "0.6 m", "0.25 m". */
export function formatMetres(metres: number): string {
    return `${Number(metres.toFixed(2))} m`;
}

/** "Rose 0.6 m in 45 min": the same words in the app and in a Notification. */
export function describeRateOfRise(rise: Pick<RateOfRise, "metres" | "minutes">): string {
    return `Rose ${formatMetres(rise.metres)} in ${Math.round(rise.minutes)} min`;
}
