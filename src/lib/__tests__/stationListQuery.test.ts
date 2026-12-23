// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
    distanceToStation,
    queryStations,
    type StationListCriteria,
    type StationListItem,
} from "@/lib/stationListQuery";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const NO_FILTERS: StationListCriteria = {
    districts: [],
    alertLevels: [],
    sortBy: "name",
    sortOrder: "asc",
    showCameraOnly: false,
    showOfflineStations: false,
    waterLevelRange: { min: null, max: null },
};

const reading = (current_level: number, alert_level = "0", updated_at: string | undefined = minutesAgo(5)) => ({
    current_level,
    alert_level,
    updated_at,
});

function station(id: string, overrides: Partial<StationListItem> = {}): StationListItem {
    return {
        id,
        station_name: id,
        station_status: true,
        latitude: 0,
        longitude: 0,
        districts: { name: "Klang" },
        current_levels: reading(1),
        cameras: null,
        ...overrides,
    };
}

const run = (
    stations: StationListItem[],
    criteria: Partial<StationListCriteria> = {},
    position: { latitude: number; longitude: number } | null = null,
    subscribedIds: readonly string[] = []
) => {
    const { ordered, counts } = queryStations(stations, { ...NO_FILTERS, ...criteria }, { now: NOW, position, subscribedIds });
    return { ids: ordered.map((s) => s.id), counts };
};

const mixed = [
    station("normal"),
    station("alert", { current_levels: reading(2, "1"), districts: { name: "Gombak" } }),
    station("warning", { current_levels: reading(3, "2") }),
    station("danger", { current_levels: reading(4, "3"), cameras: { jps_camera_id: "1", img_url: "", is_enabled: true, captured_at: null } }),
    station("stale", { current_levels: reading(5, "3", minutesAgo(46)) }),
    station("no-reading", { current_levels: null }),
    station("offline", { station_status: false, current_levels: reading(6, "3") }),
];

describe("filters", () => {
    it("hides Offline Stations unless asked", () => {
        expect(run(mixed).ids).not.toContain("offline");
        expect(run(mixed, { showOfflineStations: true }).ids).toContain("offline");
    });

    it("always shows an Offline Station to its subscriber, and counts it (ADR-0001)", () => {
        const { ids, counts } = run(mixed, {}, null, ["offline"]);
        expect(ids).toContain("offline");
        expect(counts.Unknown).toBe(3);
    });

    it("does not let another Station's Subscription show an Offline Station", () => {
        expect(run(mixed, {}, null, ["normal"]).ids).not.toContain("offline");
    });

    it("keeps Stations in any selected district", () => {
        expect(run(mixed, { districts: ["Gombak"] }).ids).toEqual(["alert"]);
        expect(run(mixed, { districts: ["Gombak", "Klang"] }).ids).toHaveLength(6);
    });

    it("keeps Stations with any selected Status", () => {
        expect(run(mixed, { alertLevels: ["Danger", "Alert"] }).ids).toEqual(["alert", "danger"]);
    });

    it("treats Offline Stations, and those with a Stale or no Reading, as Unknown", () => {
        expect(run(mixed, { alertLevels: ["Unknown"], showOfflineStations: true }).ids).toEqual([
            "no-reading",
            "offline",
            "stale",
        ]);
    });

    it("keeps only Stations with a camera", () => {
        expect(run(mixed, { showCameraOnly: true }).ids).toEqual(["danger"]);
    });

    it("bounds the Reading inclusively, leaving out Stations with no Reading", () => {
        expect(run(mixed, { waterLevelRange: { min: 2, max: 3 } }).ids).toEqual(["alert", "warning"]);
        expect(run(mixed, { waterLevelRange: { min: 4, max: null } }).ids).toEqual(["danger", "stale"]);
        expect(run(mixed, { waterLevelRange: { min: null, max: 1 } }).ids).toEqual(["normal"]);
        expect(run(mixed, { waterLevelRange: { min: 0, max: null } }).ids).not.toContain("no-reading");
    });

    it("combines filters", () => {
        expect(run(mixed, { districts: ["Klang"], alertLevels: ["Alert", "Warning"] }).ids).toEqual(["warning"]);
    });
});

describe("counts", () => {
    it("counts Offline Stations, as Unknown, only when they are shown", () => {
        expect(run(mixed).counts).toEqual({ Normal: 1, Alert: 1, Warning: 1, Danger: 1, Unknown: 2 });
        expect(run(mixed, { showOfflineStations: true }).counts).toEqual({
            Normal: 1, Alert: 1, Warning: 1, Danger: 1, Unknown: 3,
        });
    });

    it.each<[string, Partial<StationListCriteria>]>([
        ["district", { districts: ["Gombak"] }],
        ["Status", { alertLevels: ["Danger"] }],
        ["camera", { showCameraOnly: true }],
        ["water level", { waterLevelRange: { min: 3, max: 4 } }],
    ])("is not changed by the %s filter", (_name, criteria) => {
        expect(run(mixed, criteria).counts).toEqual({ Normal: 1, Alert: 1, Warning: 1, Danger: 1, Unknown: 2 });
    });

    it.each(["Normal", "Alert", "Warning", "Danger", "Unknown"] as const)(
        "matches the list length when only %s is selected",
        (status) => {
            for (const showOfflineStations of [false, true]) {
                const { ids, counts } = run(mixed, { alertLevels: [status], showOfflineStations });
                expect(ids).toHaveLength(counts[status]);
            }
        }
    );
});

describe("sorting", () => {
    // Input order is deliberately not any sorted order.
    const stations = [
        station("c", { station_name: "Cheras", districts: { name: "Klang" }, current_levels: reading(2, "0", minutesAgo(10)), latitude: 3.3, longitude: 101.5 }),
        station("x", { station_name: "Xavier", districts: { name: "Petaling" }, current_levels: null }),
        station("a", { station_name: "Ampang", districts: { name: "Sepang" }, current_levels: reading(-1, "0", minutesAgo(1)), latitude: 3.2, longitude: 101.5 }),
        station("m", { station_name: "Morib", districts: { name: "Hulu" }, current_levels: null }),
        station("b", { station_name: "Bangi", districts: { name: "Gombak" }, current_levels: reading(9, "0", minutesAgo(30)), latitude: 3.1, longitude: 101.5 }),
    ];
    const here = { latitude: 3.0, longitude: 101.5 };

    it.each<[StationListCriteria["sortBy"], string[], string[]]>([
        ["name", ["a", "b", "c", "m", "x"], ["x", "m", "c", "b", "a"]],
        ["district", ["b", "m", "c", "x", "a"], ["a", "x", "c", "m", "b"]],
        // Missing values stay last, in name order, in both directions.
        ["waterLevel", ["a", "c", "b", "m", "x"], ["b", "c", "a", "m", "x"]],
        ["lastUpdated", ["a", "c", "b", "m", "x"], ["b", "c", "a", "m", "x"]],
        ["nearest", ["b", "a", "c", "m", "x"], ["c", "a", "b", "m", "x"]],
    ])("sorts by %s in both directions", (sortBy, asc, desc) => {
        expect(run(stations, { sortBy, sortOrder: "asc" }, here).ids).toEqual(asc);
        expect(run(stations, { sortBy, sortOrder: "desc" }, here).ids).toEqual(desc);
    });

    it.each(["", "not a date", undefined])("puts a Reading timed %j last by last updated", (updated_at) => {
        const untimed = station("untimed", { station_name: "Aaa", current_levels: { ...reading(1), updated_at: updated_at as string } });
        for (const sortOrder of ["asc", "desc"] as const) {
            expect(run([untimed, station("timed")], { sortBy: "lastUpdated", sortOrder }).ids).toEqual(["timed", "untimed"]);
        }
    });

    it("falls back to name order for nearest without a position", () => {
        expect(run(stations, { sortBy: "nearest" }).ids).toEqual(["a", "b", "c", "m", "x"]);
    });

    it("breaks ties by name, then id, whatever the input order", () => {
        const tied = [
            station("3", { station_name: "Same" }),
            station("1", { station_name: "Same" }),
            station("2", { station_name: "First" }),
        ];
        for (const sortBy of ["waterLevel", "lastUpdated", "district", "nearest"] as const) {
            expect(run(tied, { sortBy }, here).ids).toEqual(["2", "1", "3"]);
            expect(run([...tied].reverse(), { sortBy }, here).ids).toEqual(["2", "1", "3"]);
        }
    });

    it("leaves the input untouched", () => {
        run(stations, { sortBy: "name" });
        expect(stations.map((s) => s.id)).toEqual(["c", "x", "a", "m", "b"]);
    });
});

describe("distanceToStation", () => {
    it("gives the distance in kilometres", () => {
        // One degree of latitude is about 111.19 km.
        expect(distanceToStation({ latitude: 4, longitude: 101 }, { latitude: 3, longitude: 101 })).toBeCloseTo(111.19, 1);
    });

    it("has no answer without a position or without coordinates", () => {
        expect(distanceToStation({ latitude: 4, longitude: 101 }, null)).toBeNull();
        // JPS gives 0 when it has no coordinates.
        expect(distanceToStation({ latitude: 0, longitude: 0 }, { latitude: 3, longitude: 101 })).toBeNull();
    });
});
