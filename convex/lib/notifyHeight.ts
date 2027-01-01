import type { PublishedStation } from "./stationRules";

/**
 * Which Notify Heights a Station allows (#81). The app offers only these, and wl-heights
 * checks them again.
 */

export type HeightRefusal = "no-danger-height" | "not-below-danger" | "too-low";

/** What the rules need to know about a Station. */
export type HeightStation = Pick<PublishedStation, "danger_water_level" | "normal_water_level" | "current_levels">;

export type HeightCheck =
    | {
          ok: true;
          /** In whole centimetres, as metres. */
          height: number;
          /** The last Reading is already at or above it, so choosing it must not notify. */
          alreadyReached: boolean;
      }
    | { ok: false; reason: HeightRefusal };

/**
 * Whether someone may pick this Notify Height at this Station.
 *
 * It has to be below Danger, because the Danger Notification covers the rest. It also has
 * to be above the last Reading or the Normal height, whichever is lower, or the river's
 * everyday level would reach it. A Stale Reading still counts: it is the best we know.
 */
export function checkHeight(
    station: HeightStation,
    metres: number
): HeightCheck {
    const height = Math.round(metres * 100) / 100;
    const danger = station.danger_water_level;
    if (danger === null) return { ok: false, reason: "no-danger-height" };
    if (height >= danger) return { ok: false, reason: "not-below-danger" };

    const current = station.current_levels?.current_level ?? null;
    const floors = [current, station.normal_water_level].filter((v): v is number => v !== null);
    if (floors.length > 0 && height <= Math.min(...floors)) return { ok: false, reason: "too-low" };

    return { ok: true, height, alreadyReached: current !== null && current >= height };
}

/** The app offers heights this many metres apart, counted down from Danger. */
export const HEIGHT_STEP_METRES = 0.1;

/** The height this many steps below Danger, in whole centimetres as the server stores it. */
export function stepsToHeight(danger: number, steps: number): number {
    return Math.round((danger - steps * HEIGHT_STEP_METRES) * 100) / 100;
}

/** How many steps below Danger someone can go, or 0 when the Station allows none. */
export function maxStepsBelowDanger(station: HeightStation): number {
    const danger = station.danger_water_level;
    if (danger === null) return 0;
    // With nothing to say where the river usually is, stop above zero.
    const unknown = station.normal_water_level === null && !station.current_levels;
    const allowed = (steps: number) => {
        const height = stepsToHeight(danger, steps);
        return checkHeight(station, height).ok && (!unknown || height > 0);
    };
    let steps = 0;
    while (allowed(steps + 1)) steps++;
    return steps;
}
