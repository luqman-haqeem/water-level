import { describe, it, expect } from "vitest";
import { rateOfRise } from "../rateOfRise";

const NOW = Date.parse("2026-09-06T12:00:00.000Z");
const MIN = 60_000;

/**
 * Runs the rule on Readings written as [minutes ago, metres], oldest first. The last
 * one is the Station's current Reading; like the published Snapshot, the Trend holds it too.
 */
function rise(readings: [number, number][], { online = true } = {}) {
    const trend = readings.map(([ago, currentLevel]) => ({ timestamp: NOW - ago * MIN, currentLevel }));
    const last = trend.at(-1);
    return rateOfRise(
        {
            station_status: online,
            current_levels: last
                ? { current_level: last.currentLevel, updated_at: new Date(last.timestamp).toISOString(), alert_level: "0" }
                : null,
        },
        trend,
        NOW
    );
}

/** What was measured, rounded clear of floating-point noise. */
function measured(readings: [number, number][]) {
    const result = rise(readings);
    return result && [Number(result.metres.toFixed(3)), result.minutes];
}

describe("rateOfRise", () => {
    it("measures the rise from the Reading an hour before the latest one", () => {
        expect(measured([[65, 2], [50, 2.1], [35, 2.2], [20, 2.4], [5, 2.6]])).toEqual([0.6, 60]);
    });

    describe("with irregular gaps", () => {
        it("uses the Reading closest to an hour before, and the real time between them", () => {
            expect(measured([[110, 1.5], [50, 2], [5, 2.6]])).toEqual([0.6, 45]);
            expect(measured([[90, 1.8], [50, 2], [30, 2.2], [5, 2.6]])).toEqual([0.6, 45]);
            expect(measured([[75, 1.9], [47, 2], [5, 2.6]])).toEqual([0.7, 70]);
        });

        it("accepts 40 and 90 minutes, and nothing outside them", () => {
            expect(measured([[120, 2], [45, 2], [5, 2.6]])).toEqual([0.6, 40]);
            expect(measured([[95, 2], [15, 2.2], [5, 2.6]])).toEqual([0.6, 90]);
            expect(rise([[96, 2], [44, 2.2], [5, 2.6]])).toBeNull();
        });
    });

    it("needs three Readings", () => {
        expect(rise([])).toBeNull();
        expect(rise([[5, 2.6]])).toBeNull();
        expect(rise([[65, 2], [5, 2.6]])).toBeNull();
    });

    it("is nothing when the latest Reading is Stale", () => {
        expect(measured([[105, 2], [75, 2.3], [45, 2.6]])).toEqual([0.6, 60]);
        expect(rise([[106, 2], [76, 2.3], [46, 2.6]])).toBeNull();
    });

    it("is nothing when the Station is Offline", () => {
        expect(rise([[65, 2], [35, 2.3], [5, 2.6]], { online: false })).toBeNull();
    });

    it("counts a rise from 0.1 m up, and never a fall", () => {
        // 3.3 - 3.2 is 0.0999... in floating point.
        expect(measured([[65, 3.2], [35, 3.2], [5, 3.3]])).toEqual([0.1, 60]);
        expect(rise([[65, 3.2], [35, 3.2], [5, 3.29]])).toBeNull();
        expect(rise([[65, 2.6], [35, 2.3], [5, 2]])).toBeNull();
    });

    it("measures to the Station's current Reading when the Trend is behind or ahead of it", () => {
        const at = (ago: number) => NOW - ago * MIN;
        const station = {
            station_status: true,
            current_levels: { current_level: 2.6, updated_at: new Date(at(20)).toISOString(), alert_level: "0" },
        };
        const older = [{ timestamp: at(80), currentLevel: 2 }, { timestamp: at(50), currentLevel: 2.2 }];
        const newer = { timestamp: at(5), currentLevel: 2.9 };
        for (const trend of [older, [...older, newer]]) {
            const result = rateOfRise(station, trend, NOW);
            expect(result?.metres).toBeCloseTo(0.6);
            expect(result?.minutes).toBe(60);
        }
    });

    describe("a step of 1 m or more", () => {
        it("is not trusted while it is the latest Reading", () => {
            expect(rise([[65, 2], [25, 2], [5, 4.25]])).toBeNull();
            // 3.3 - 2.3 is 0.9999... in floating point.
            expect(rise([[65, 2.3], [25, 2.3], [5, 3.3]])).toBeNull();
            expect(measured([[65, 2.3], [25, 2.3], [5, 3.29]])).toEqual([0.99, 60]);
        });

        it("is trusted once the next Reading stays up there", () => {
            expect(measured([[65, 2], [40, 2], [20, 4.25], [5, 4.2]])).toEqual([2.2, 60]);
            expect(measured([[65, 2], [40, 3.1], [20, 4.2], [5, 4.5]])).toEqual([2.5, 60]);
        });

        it("does not turn the recovery from a false drop into a rise", () => {
            expect(rise([[80, 3], [65, 0.75], [5, 3]])).toBeNull();
            expect(rise([[80, 3], [65, 0.75], [35, 3], [5, 3.02]])).toBeNull();
        });

        it("does not hide a real rise around a false jump", () => {
            expect(measured([[65, 2], [35, 4.25], [5, 2.3]])).toEqual([0.3, 60]);
        });
    });

    describe("when the latest Reading is an unconfirmed jump", () => {
        it("up, measures the rise to the last confirmed Reading and says when that was", () => {
            expect(rise([[60, 2], [40, 3.1], [20, 4.2], [0, 5.3]])).toEqual({
                metres: 2.2, minutes: 40, measuredTo: NOW - 20 * MIN,
            });
        });

        it("picks the Reading closest to an hour before the last confirmed one", () => {
            expect(measured([[100, 1.5], [80, 2], [60, 2.2], [20, 2.6], [0, 4]])).toEqual([0.6, 60]);
            expect(rise([[59, 2], [40, 2.4], [20, 2.8], [0, 4]])).toBeNull();
        });

        it("up, is nothing when that jump is the only rise", () => {
            expect(rise([[85, 2], [65, 2], [45, 2], [25, 2], [5, 4.25]])).toBeNull();
        });

        it("down, is nothing", () => {
            expect(rise([[65, 2], [45, 2.3], [25, 2.6], [5, 1.5]])).toBeNull();
        });

        it("up, is nothing when the last confirmed Reading is Stale", () => {
            expect(measured([[105, 2], [75, 2.3], [45, 2.6], [5, 4]])).toEqual([0.6, 60]);
            expect(rise([[106, 2], [76, 2.3], [46, 2.6], [5, 4]])).toBeNull();
        });
    });

    it("measures to the current Reading otherwise", () => {
        expect(rise([[65, 2], [35, 2.3], [5, 2.6]])?.measuredTo).toBe(NOW - 5 * MIN);
    });
});
