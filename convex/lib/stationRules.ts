/**
 * Station rules: the one place that decides a Station's shown Status, whether its
 * Reading is Stale, and whether it can send a Notification (#114, ADR-0002).
 *
 * Status is derived once, at publish time (`computeAlertLevel`), and published as
 * `alert_level`. Everything that depends on the current time is decided here, when
 * the Snapshot is read. Callers pass `now` in; this module never reads the clock.
 *
 * Pure and dependency-free: it loads in workerd, Convex, Deno (the OG edge function)
 * and Vite. The Worker reaches it through `workers/src/shared.ts`.
 */

/** A Reading older than this is Stale: three missed 15-minute sync cycles. */
export const READING_STALE_AFTER_MS = 45 * 60 * 1000;

/**
 * Whether a Reading is too old to act on.
 *
 * Strictly greater than 45 minutes. A missing or unparseable time is unknown age and
 * counts as Stale (#100). A time in the future counts as fresh.
 */
export function isReadingStale(updatedAt: string | number | null | undefined, now: number): boolean {
    if (updatedAt === undefined || updatedAt === null || updatedAt === "") return true;
    const at = typeof updatedAt === "number" ? updatedAt : Date.parse(updatedAt);
    if (!Number.isFinite(at)) return true;
    return now - at > READING_STALE_AFTER_MS;
}

/**
 * How serious a Station's situation is. The published wire format stays the numeric
 * `alert_level` string ("-1".."3"); this is its name in code.
 */
export type Status = "Unknown" | "Normal" | "Alert" | "Warning" | "Danger";

/**
 * A Station as published in `stations.json`: the canonical type. Field names are
 * snake_case because the shape is the frontend's contract. `alert_level` is the Status
 * worked out at publish time ("-1".."3"); read it through `evaluateStation`, never
 * directly.
 */
export interface PublishedStation {
    id: string;
    station_name: string;
    /** false when JPS marks the Station Offline. */
    station_status: boolean;
    latitude: number;
    longitude: number;
    normal_water_level: number | null;
    alert_water_level: number | null;
    warning_water_level: number | null;
    danger_water_level: number | null;
    districts: { name: string } | null;
    current_levels: { current_level: number; updated_at: string; alert_level: string } | null;
    /** The camera watching this Station, if one does. */
    cameras: PublishedStationCamera | null;
}

export interface PublishedStationCamera {
    jps_camera_id: string;
    img_url: string;
    is_enabled: boolean;
    captured_at: string | null;
}

/** What each Status is called on screen. */
export const STATUS_LABEL: Record<Status, string> = {
    Unknown: "No data",
    Normal: "Normal",
    Alert: "Alert",
    Warning: "Warning",
    Danger: "Danger",
};

const LEVEL: Record<Status, -1 | 0 | 1 | 2 | 3> = {
    Unknown: -1,
    Normal: 0,
    Alert: 1,
    Warning: 2,
    Danger: 3,
};

/**
 * The one severity ordering: -1 (Unknown) to 3 (Danger), the same scale as the
 * published `alert_level`. Compare Statuses by this; hold and key on the Status itself.
 */
export function statusLevel(status: Status): -1 | 0 | 1 | 2 | 3 {
    return LEVEL[status];
}

/**
 * The fields of a published Station these rules read. Looser than `PublishedStation`
 * so callers holding older local copies of the type can pass them as they are.
 */
export interface StationRulesInput {
    station_status: boolean;
    current_levels: {
        current_level: number;
        updated_at: string | number | null | undefined;
        alert_level: string;
    } | null;
    alert_water_level?: number | null;
    warning_water_level?: number | null;
    danger_water_level?: number | null;
}

export interface StationEvaluation {
    /** The Status to show, bucket, sort and colour on. Unknown when Stale or Offline. */
    status: Status;
    /** The Status as published in `alert_level`, before Stale and Offline apply. */
    reportedStatus: Status;
    isStale: boolean;
    isOffline: boolean;
    /** Only a shown Danger notifies. Dedup and cooldown stay in the notifier. */
    canNotify: boolean;
    /** From the last Reading's height, whether or not it is Stale. */
    thresholdDistance: ThresholdDistance;
}

/**
 * How far the last Reading is from the next Threshold up. Callers word it themselves.
 *
 * - `none`: no Reading, or the Station publishes no Thresholds at all.
 * - `atOrAboveDanger`: at or above the Danger Threshold.
 * - `below`: `metres` under `threshold`, the next Threshold up that is published.
 */
export type ThresholdDistance =
    | { kind: "none" }
    | { kind: "atOrAboveDanger" }
    | { kind: "below"; threshold: "Alert" | "Warning" | "Danger"; metres: number };

// A Map, not an object literal: a lookup like `obj["constructor"]` would find the
// prototype and turn an unrecognised string into something other than Unknown.
const STATUS_BY_WIRE = new Map<string, Status>([
    ["0", "Normal"],
    ["1", "Alert"],
    ["2", "Warning"],
    ["3", "Danger"],
]);

/** Reads a published `alert_level`. Anything unrecognised, including "-1", is Unknown. */
export function parseStatus(alertLevel: string | null | undefined): Status {
    return (alertLevel != null && STATUS_BY_WIRE.get(alertLevel)) || "Unknown";
}

export function evaluateStation(station: StationRulesInput, now: number): StationEvaluation {
    const reading = station.current_levels;
    const reportedStatus = parseStatus(reading?.alert_level);
    const isStale = isReadingStale(reading?.updated_at, now);
    const isOffline = !station.station_status;
    const status = isStale || isOffline ? "Unknown" : reportedStatus;
    return {
        status,
        reportedStatus,
        isStale,
        isOffline,
        canNotify: status === "Danger",
        thresholdDistance: thresholdDistance(station),
    };
}

/**
 * Moved as-is from the detail page (#114). Every branch needs a Threshold to subtract
 * from, so an absent one is "we cannot answer", never 0: with the old `|| 0`
 * Thresholds a Station with none published was told it was at or above Danger (#73).
 */
function thresholdDistance(station: StationRulesInput): ThresholdDistance {
    if (!station.current_levels) return { kind: "none" };
    const level = station.current_levels.current_level;
    const danger = station.danger_water_level ?? null;
    const warning = station.warning_water_level ?? null;
    const alert = station.alert_water_level ?? null;

    if (danger === null && warning === null && alert === null) return { kind: "none" };

    if (danger !== null && level >= danger) return { kind: "atOrAboveDanger" };
    if (danger !== null && warning !== null && level >= warning) {
        return { kind: "below", threshold: "Danger", metres: danger - level };
    }
    if (warning !== null && alert !== null && level >= alert) {
        return { kind: "below", threshold: "Warning", metres: warning - level };
    }
    if (alert !== null) return { kind: "below", threshold: "Alert", metres: alert - level };
    // Alert not published: measure to the lowest Threshold there is rather than invent one.
    return warning !== null
        ? { kind: "below", threshold: "Warning", metres: warning - level }
        : { kind: "below", threshold: "Danger", metres: danger! - level };
}
