import { describe, expect, it } from "vitest";
import { maxStepsBelowDanger, stepsToHeight } from "../notifyHeight";

const station = (danger: number | null, normal: number | null, current: number | null) => ({
    danger_water_level: danger,
    normal_water_level: normal,
    current_levels: current === null ? null : { current_level: current, updated_at: "2026-09-05T00:00:00.000Z", alert_level: "0" },
});

describe("the heights offered, in steps of 0.1 m below Danger", () => {
    it.each([
        ["stops above the Normal height when the river is over it", station(3.1, 2.5, 2.9), 5],
        ["stops above the current height when that is lower", station(3.1, 2.5, 2.25), 8],
        ["offers nothing when there is no room under Danger", station(3.1, 3.05, 3.06), 0],
        ["offers nothing without a Danger height", station(null, 1, 1), 0],
        ["stops above zero when nothing else is known", station(0.9, null, null), 8],
    ])("%s", (_, given, steps) => {
        expect(maxStepsBelowDanger(given)).toBe(steps);
    });

    it("gives the height in whole centimetres", () => {
        expect(stepsToHeight(3.1, 5)).toBe(2.6);
        expect(stepsToHeight(134.35, 3)).toBe(134.05);
    });
});
