import type { PublishedStation } from "../shared";

export type HeightRefusal = "no-danger-height" | "not-below-danger" | "too-low";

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
    station: Pick<PublishedStation, "danger_water_level" | "normal_water_level" | "current_levels">,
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
