import { describe, it, expect } from "vitest";
import {
    STATUS_LABEL,
    evaluateStation,
    isReadingStale,
    statusLevel,
    type StationRulesInput,
} from "../stationRules";

const NOW = Date.parse("2026-09-06T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;

const station = (
    over: { alert?: string; ageMs?: number; updatedAt?: string; online?: boolean; level?: number } & Partial<StationRulesInput> = {}
): StationRulesInput => ({
    station_status: over.online ?? true,
    alert_water_level: over.alert_water_level !== undefined ? over.alert_water_level : 3,
    warning_water_level: over.warning_water_level !== undefined ? over.warning_water_level : 4,
    danger_water_level: over.danger_water_level !== undefined ? over.danger_water_level : 5,
    current_levels:
        over.current_levels !== undefined
            ? over.current_levels
            : {
                  current_level: over.level ?? 5.2,
                  alert_level: over.alert ?? "3",
                  updated_at: over.updatedAt ?? ago(over.ageMs ?? 5 * MIN),
              },
});

describe("isReadingStale", () => {
    it("treats a Reading exactly 45:00 old as fresh, and one a millisecond older as Stale", () => {
        expect(isReadingStale(ago(45 * MIN), NOW)).toBe(false);
        expect(isReadingStale(ago(45 * MIN + 1), NOW)).toBe(true);
    });

    it("treats a missing or unparseable time as Stale, because its age is unknown (#100)", () => {
        expect(isReadingStale(undefined, NOW)).toBe(true);
        expect(isReadingStale(null, NOW)).toBe(true);
        expect(isReadingStale("", NOW)).toBe(true);
        expect(isReadingStale("not a date", NOW)).toBe(true);
    });

    it("treats a time in the future as fresh", () => {
        expect(isReadingStale(ago(-10 * MIN), NOW)).toBe(false);
    });

    it("accepts epoch milliseconds", () => {
        expect(isReadingStale(NOW - 46 * MIN, NOW)).toBe(true);
        expect(isReadingStale(NOW - 1000, NOW)).toBe(false);
    });
});

describe("evaluateStation", () => {
    it("shows a fresh Danger Reading on an online Station as Danger, and lets it notify", () => {
        expect(evaluateStation(station(), NOW)).toMatchObject({
            status: "Danger",
            reportedStatus: "Danger",
            isStale: false,
            isOffline: false,
            canNotify: true,
        });
    });

    it("shows an Offline Station with a recent Danger Reading as Unknown, and never notifies", () => {
        expect(evaluateStation(station({ online: false }), NOW)).toMatchObject({
            status: "Unknown",
            reportedStatus: "Danger",
            isStale: false,
            isOffline: true,
            canNotify: false,
        });
    });

    it("shows a Stale Danger Reading as Unknown, and never notifies", () => {
        expect(evaluateStation(station({ ageMs: 46 * MIN }), NOW)).toMatchObject({
            status: "Unknown",
            reportedStatus: "Danger",
            isStale: true,
            isOffline: false,
            canNotify: false,
        });
    });

    it("shows a Station with no Reading as Unknown, never Normal", () => {
        expect(evaluateStation(station({ current_levels: null }), NOW)).toMatchObject({
            status: "Unknown",
            reportedStatus: "Unknown",
            isStale: true,
            canNotify: false,
        });
    });

    it("shows a published -1 or an unrecognised alert_level as Unknown", () => {
        for (const alert of ["-1", "", "4", "danger", "constructor", "toString"]) {
            expect(evaluateStation(station({ alert }), NOW).status, alert).toBe("Unknown");
        }
    });

    it("lets only Danger notify", () => {
        for (const alert of ["0", "1", "2"]) {
            expect(evaluateStation(station({ alert }), NOW).canNotify, alert).toBe(false);
        }
    });
});

describe("evaluateStation thresholdDistance", () => {
    const distance = (over: Parameters<typeof station>[0]) => evaluateStation(station(over), NOW).thresholdDistance;

    it("is none when the Station publishes no Thresholds", () => {
        expect(
            distance({ alert_water_level: null, warning_water_level: null, danger_water_level: null })
        ).toEqual({ kind: "none" });
    });

    it("is none when there is no Reading", () => {
        expect(distance({ current_levels: null })).toEqual({ kind: "none" });
    });

    it("measures how far above Danger it is, from the Danger Threshold up", () => {
        expect(distance({ level: 5 })).toEqual({ kind: "atOrAboveDanger", metres: 0 });
        expect(distance({ level: 6.5 })).toEqual({ kind: "atOrAboveDanger", metres: 1.5 });
    });

    it("measures to Danger once the Warning Threshold is reached", () => {
        expect(distance({ level: 4.5 })).toEqual({ kind: "below", threshold: "Danger", metres: 0.5 });
    });

    it("measures to Warning once the Alert Threshold is reached", () => {
        expect(distance({ level: 3.5 })).toEqual({ kind: "below", threshold: "Warning", metres: 0.5 });
    });

    it("measures to Alert below the Alert Threshold", () => {
        expect(distance({ level: 2.25 })).toEqual({ kind: "below", threshold: "Alert", metres: 0.75 });
    });

    it("measures to the lowest Threshold it has when Alert is not published", () => {
        expect(distance({ level: 2.5, alert_water_level: null })).toEqual({
            kind: "below",
            threshold: "Warning",
            metres: 1.5,
        });
        expect(
            distance({ level: 2.5, alert_water_level: null, warning_water_level: null })
        ).toEqual({ kind: "below", threshold: "Danger", metres: 2.5 });
    });

    it("is computed from the height even when the Reading is Stale", () => {
        expect(distance({ level: 4.5, ageMs: 3 * 60 * MIN })).toEqual({
            kind: "below",
            threshold: "Danger",
            metres: 0.5,
        });
    });
});


describe("Status labels and severity", () => {
    it("labels Unknown as No data", () => {
        expect(STATUS_LABEL.Unknown).toBe("No data");
        expect(STATUS_LABEL.Danger).toBe("Danger");
    });

    it("orders Unknown below Normal, and Danger highest, on the published scale", () => {
        expect(statusLevel("Unknown")).toBe(-1);
        expect(statusLevel("Normal")).toBe(0);
        expect(statusLevel("Alert")).toBe(1);
        expect(statusLevel("Warning")).toBe(2);
        expect(statusLevel("Danger")).toBe(3);
    });
});
