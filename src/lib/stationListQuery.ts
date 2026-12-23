/**
 * Station list query: the one place that filters, sorts and counts Stations (#116).
 *
 * The list page, the filter dialog, the Status summary and the detail page's prev/next
 * all read from it, so they agree on which Stations are listed, in what order, and how
 * many have each Status.
 *
 * Pure: callers pass `now` and the position in. Status always comes from the Station
 * rules (ADR-0002).
 */
import { evaluateStation, type Status, type StationRulesInput } from "../../convex/lib/stationRules";
import type { PublishedStation } from "../../convex/lib/snapshotContract";
import { districtName } from "@/lib/districtName";
import { calculateDistance, type Coordinates } from "@/utils/locationUtils";

/** The order Statuses are listed in, wherever they are shown with their counts. */
export const STATUS_ORDER: readonly Status[] = ["Normal", "Alert", "Warning", "Danger", "Unknown"];

export type StatusCounts = Record<Status, number>;

export interface StationListCriteria {
    districts: string[];
    alertLevels: Status[];
    sortBy: "name" | "waterLevel" | "lastUpdated" | "district" | "nearest";
    sortOrder: "asc" | "desc";
    showCameraOnly: boolean;
    showOfflineStations: boolean;
    waterLevelRange: {
        min: number | null;
        max: number | null;
    };
}

/** The fields of a published Station this query reads. */
export type StationListItem = StationRulesInput &
    Pick<PublishedStation, "id" | "station_name" | "latitude" | "longitude" | "districts" | "cameras">;

export interface StationListResult<S> {
    /** The Stations matching every filter, sorted. */
    ordered: S[];
    /** Stations per Status. Only which Offline Stations are shown affects these. */
    counts: StatusCounts;
}

export function queryStations<S extends StationListItem>(
    stations: readonly S[],
    criteria: StationListCriteria,
    {
        now,
        position,
        subscribedIds = [],
    }: {
        now: number;
        position: Coordinates | null;
        /**
         * Stations the person is subscribed to. Offline Stations are hidden unless
         * `showOfflineStations` is on, but a subscriber always sees their own (ADR-0001).
         */
        subscribedIds?: readonly string[];
    }
): StationListResult<S> {
    const counts: StatusCounts = { Normal: 0, Alert: 0, Warning: 0, Danger: 0, Unknown: 0 };
    const ordered: S[] = [];

    for (const station of stations) {
        const { status, isOffline } = evaluateStation(station, now);
        const hidden =
            isOffline && !criteria.showOfflineStations && !subscribedIds.includes(String(station.id));
        if (hidden) continue;
        counts[status]++;
        if (matches(station, status, criteria)) ordered.push(station);
    }

    return { ordered: sortStations(ordered, criteria, position), counts };
}

/**
 * Kilometres from `position` to a Station, or null when either is unknown. A coordinate
 * of 0 means JPS gave none: no Station is on the equator or the prime meridian.
 */
export function distanceToStation(
    station: Pick<StationListItem, "latitude" | "longitude">,
    position: Coordinates | null
): number | null {
    if (!position || !station.latitude || !station.longitude) return null;
    return calculateDistance(position, { latitude: station.latitude, longitude: station.longitude });
}

function matches(station: StationListItem, status: Status, criteria: StationListCriteria): boolean {
    const { districts, alertLevels, showCameraOnly, waterLevelRange } = criteria;
    if (districts.length > 0 && !districts.includes(districtName(station))) return false;
    if (alertLevels.length > 0 && !alertLevels.includes(status)) return false;
    if (showCameraOnly && station.cameras === null) return false;

    const { min, max } = waterLevelRange;
    if (min === null && max === null) return true;
    const level = station.current_levels?.current_level;
    if (level === undefined) return false;
    return (min === null || level >= min) && (max === null || level <= max);
}

/**
 * Stations missing the value sorted on go last in both directions. Ties, and the
 * Stations missing the value, are in name order, then by id, so the order never
 * depends on the input's.
 */
function sortStations<S extends StationListItem>(
    stations: S[],
    { sortBy, sortOrder }: StationListCriteria,
    position: Coordinates | null
): S[] {
    const direction = sortOrder === "desc" ? -1 : 1;
    return stations
        .map((station) => ({ station, value: sortValue(station, sortBy, position) }))
        .sort((a, b) => {
            if (a.value === null || b.value === null) {
                if (a.value !== b.value) return a.value === null ? 1 : -1;
            } else {
                const comparison = compare(a.value, b.value);
                if (comparison !== 0) return direction * comparison;
            }
            return (
                compare(a.station.station_name, b.station.station_name) ||
                compare(a.station.id, b.station.id)
            );
        })
        .map(({ station }) => station);
}

/** What a Station sorts on, ascending, or null when it has no such value. */
function sortValue(
    station: StationListItem,
    sortBy: StationListCriteria["sortBy"],
    position: Coordinates | null
): string | number | null {
    switch (sortBy) {
        case "name":
            return station.station_name;
        case "district":
            return districtName(station);
        case "waterLevel":
            return station.current_levels?.current_level ?? null;
        case "lastUpdated": {
            const updatedAt = station.current_levels?.updated_at;
            if (!updatedAt) return null;
            const time = new Date(updatedAt).getTime();
            // Negated: ascending means most recent first.
            return Number.isFinite(time) ? -time : null;
        }
        case "nearest":
            return position ? distanceToStation(station, position) : station.station_name;
    }
}

function compare(a: string | number, b: string | number): number {
    return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
}
