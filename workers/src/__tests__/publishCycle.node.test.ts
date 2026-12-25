import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cycleConfigFromEnv, describeCycle, runPublishCycle, type CycleConfig, type CyclePorts, type CycleResult } from "../publishCycle";
import { JSON_CACHE_CONTROL, SNAPSHOT_KEYS, type PublishedStation } from "../shared";
import { SYNC_STATE_KEY, type SyncStateRow } from "../syncState";
import { COORDINATES_REFRESH_INTERVAL_MS } from "../districtPlan";
import { HISTORY_CACHE_CONTROL } from "../history";
import { SEND_TIMEOUT_MS, UNSENT_KEY } from "../notify";
import { memorySnapshot, memoryState, routedFetch, type JpsWorld } from "./memoryPorts";

/**
 * The Publish Cycle in plain Node, with every port in memory (#115).
 *
 * Both publishers run this same cycle, so the behaviour tests live here, and the ones
 * that matter most at a handover (failed Districts, meta.json, Notifications) run once
 * per publisher. The adapters keep only wiring tests.
 */

const NOW = Date.parse("2026-09-05T12:00:00.000Z");
const MIN = 60_000;
// Exercise the retry path without paying its 5 s backoff.
const retry = { sleep: async () => {} };

const BASE: Omit<CycleConfig, "publisher"> = { jpsBaseUrl: "https://jps.test/api", siteUrl: "https://site.test" };
const PRIMARY: CycleConfig = { ...BASE, publisher: "primary" };
const STANDBY: CycleConfig = { ...BASE, publisher: "standby" };
const ONESIGNAL = { appId: "app", restApiKey: "key" };

/** JPS's own date format; "05/09/2026 20:00:00" is 12:00 UTC, i.e. NOW. */
const jpsTime = (ms: number) => {
    const d = new Date(ms + 8 * 60 * MIN);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00`;
};

function summaryRow(districtId: number, at = NOW) {
    const stamp = jpsTime(at);
    return { districtId, district: `D${districtId}`, normal: 1, alert: 0, warning: 0, danger: 0, lastUpdated: stamp, allLastUpdated: stamp };
}

function jpsStation(id: number, district: number, over: Record<string, unknown> = {}) {
    return {
        id, stationId: String(id), stationName: `S${id}`, stationCode: "X", referenceName: "X",
        districtName: `D${district}`, waterLevel: 4.32, wlth_normal: 5, wlth_alert: 6.5,
        wlth_warning: 7, wlth_danger: 7.5, waterlevelStatus: 0, stationStatus: 1,
        // Real district payloads send an empty string for both coordinates, always.
        lastUpdate: jpsTime(NOW), latitude: "", longitude: "", ...over,
    };
}

const danger = { waterLevel: 8.1, waterlevelStatus: 3 };

/** Districts 1 and 2 with one Station each (101, 201), and their pins in the index. */
function world(over: Partial<JpsWorld> = {}): JpsWorld {
    return {
        summary: [summaryRow(1), summaryRow(2)],
        districts: { 1: { stations: [jpsStation(101, 1)] }, 2: { stations: [jpsStation(201, 2)] } },
        index: [
            { stationId: 101, latitude: "3.1", longitude: "101.5" },
            { stationId: 201, latitude: "3.2", longitude: "101.6" },
        ],
        ...over,
    };
}

/** JPS moves on: a new summary stamp and new readings, as a later cron run would see. */
function advance(w: JpsWorld, at: number, levels: Record<number, number> = {}) {
    w.summary = [summaryRow(1, at), summaryRow(2, at)];
    w.districts = Object.fromEntries([1, 2].map((d) => [d, {
        stations: [jpsStation(d * 100 + 1, d, { lastUpdate: jpsTime(at), waterLevel: levels[d] ?? 4.32 })],
    }]));
}

/**
 * A publisher's whole world in memory. `cycle(at)` runs one Publish Cycle at that time
 * against the same bucket, state and JPS, as consecutive cron runs would. `config` can
 * be swapped between cycles to model a handover.
 */
function harness(w: JpsWorld = world(), config: CycleConfig = PRIMARY, seed: Record<string, string> = {}) {
    let clock = NOW;
    const snapshot = memorySnapshot(seed);
    const state = memoryState(() => clock);
    const jps = routedFetch(w);
    const h = {
        world: w, snapshot, state, jps, config,
        cycle: (at = NOW, now?: () => number) => {
            clock = at;
            const ports: CyclePorts = {
                snapshot: snapshot.store, state: state.store, fetch: jps.fetch, config: h.config,
                now: now ?? (() => clock), retry,
            };
            return runPublishCycle(ports);
        },
        stations: () => snapshot.json(SNAPSHOT_KEYS.stations)?.items as PublishedStation[],
        byId: () => Object.fromEntries(h.stations().map((s) => [s.id, s])),
        meta: () => snapshot.json(SNAPSHOT_KEYS.meta),
        syncState: () => JSON.parse(state.values.get(SYNC_STATE_KEY)!.value) as SyncStateRow,
        historyKeys: () => [...snapshot.objects.keys()].filter((k) => k.startsWith("history/")),
        districtCalls: () => jps.jpsCalls().filter((u) => u.includes("GetWLAllStationData")).length,
        indexCalls: () => jps.jpsCalls().filter((u) => u.endsWith("/StationRiverLevels")).length,
    };
    return h;
}

beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("a published cycle", () => {
    it("publishes stations, trends and meta", async () => {
        const h = harness();
        const result = await h.cycle();

        expect(result).toMatchObject({
            outcome: "published", stationsCount: 2, overallStatus: "NORMAL", failedDistricts: [], writeFailures: [],
        });
        expect(h.byId()["101"]).toMatchObject({
            id: "101", station_name: "S101", station_status: true, latitude: 3.1, longitude: 101.5,
            current_levels: { current_level: 4.32, alert_level: "0", updated_at: "2026-09-05T12:00:00.000Z" },
        });
        expect(Object.keys(h.snapshot.json(SNAPSHOT_KEYS.trends).items)).toEqual(["101", "201"]);
        expect(h.meta()).toEqual({
            syncedAt: "2026-09-05T12:00:00.000Z",
            attemptedAt: "2026-09-05T12:00:00.000Z",
            jpsLastUpdate: "2026-09-05T12:00:00.000Z",
            status: "ok",
        });
    });

    it("publishes Stations JPS marks Offline, marked Offline (ADR-0001)", async () => {
        const w = world();
        w.districts![1] = { stations: [jpsStation(101, 1), jpsStation(999, 1, { stationStatus: 0 })] };
        const h = harness(w);
        await h.cycle();
        expect(h.stations().map((s) => [s.id, s.station_status])).toEqual([
            ["101", true], ["201", true], ["999", false],
        ]);
    });

    it("writes data files with the JSON cache header, data first, meta last, then History", async () => {
        const h = harness();
        await h.cycle();
        expect(h.snapshot.writes.map((w) => [w.key, w.options.cacheControl])).toEqual([
            [SNAPSHOT_KEYS.trends, JSON_CACHE_CONTROL],
            [SNAPSHOT_KEYS.stations, JSON_CACHE_CONTROL],
            [SNAPSHOT_KEYS.meta, JSON_CACHE_CONTROL],
            ["history/2026-09-05/120000.json", HISTORY_CACHE_CONTROL],
        ]);
    });

    it("does not write cameras.json, which the camera mirror owns", async () => {
        const h = harness(world(), PRIMARY, { [SNAPSHOT_KEYS.cameras]: JSON.stringify({ items: ["camera data"] }) });
        await h.cycle();
        expect(h.snapshot.json(SNAPSHOT_KEYS.cameras).items).toEqual(["camera data"]);
    });

    it("appends to the published trend window instead of restarting it", async () => {
        const earlier = NOW - 60 * MIN;
        const h = harness(world(), PRIMARY, {
            [SNAPSHOT_KEYS.trends]: JSON.stringify({ generatedAt: "x", items: {
                "101": [{ timestamp: earlier, currentLevel: 4, alertLevel: 0, recordedAt: new Date(earlier).toISOString() }],
            } }),
        });
        await h.cycle();
        expect(h.snapshot.json(SNAPSHOT_KEYS.trends).items["101"]).toHaveLength(2);
    });
});

describe("long-term History (#80)", () => {
    it("writes the cycle's readings to a History object", async () => {
        const h = harness();
        await h.cycle();
        expect(JSON.parse(h.snapshot.objects.get("history/2026-09-05/120000.json")!).items["101"])
            .toEqual([{ t: NOW, v: 4.32, a: 0 }]);
    });

    it("keys the object by the cycle's start time, not when the write lands", async () => {
        const h = harness();
        // The clock advances through the cycle (JPS I/O takes ~50 s in production).
        let t = NOW;
        await h.cycle(NOW, () => (t += 7_000) - 7_000);
        expect(h.historyKeys()).toEqual(["history/2026-09-05/120000.json"]);
    });

    it("writes nothing when JPS has not changed", async () => {
        const h = harness();
        await h.cycle();
        h.snapshot.objects.delete("history/2026-09-05/120000.json");
        await h.cycle(NOW + 15 * MIN);
        expect(h.historyKeys()).toEqual([]);
    });
});

describe("JPS failures", () => {
    const LAST_GOOD = JSON.stringify({ items: ["last good"] });

    it("records upstream_error and writes only meta.json when the summary fails", async () => {
        const h = harness(world({ summary: new Error("connect ETIMEDOUT") }), PRIMARY, { [SNAPSHOT_KEYS.stations]: LAST_GOOD });
        const result = await h.cycle();

        expect(result).toMatchObject({ outcome: "upstream_error", error: "connect ETIMEDOUT", stationsCount: 0 });
        // Last good data must survive an outage — this is the app's whole fallback story.
        expect(h.snapshot.writes.map((w) => w.key)).toEqual([SNAPSHOT_KEYS.meta]);
        expect(h.meta()).toMatchObject({ status: "upstream_error", error: "connect ETIMEDOUT", failingSince: new Date(NOW).toISOString() });
        expect(h.syncState().lastStatus).toBe("upstream_error");
    });

    it("treats every District failing as an outage rather than a sync of zero Stations", async () => {
        const h = harness(world({ districts: { 1: new Error("522"), 2: new Error("522") } }), PRIMARY, { [SNAPSHOT_KEYS.stations]: LAST_GOOD });
        const result = await h.cycle();

        expect(result).toMatchObject({ outcome: "upstream_error", error: "All 2 district fetches failed", failedDistricts: ["D1", "D2"] });
        // Publishing an empty list here would blank every station in the app.
        expect(h.snapshot.writes.map((w) => w.key)).toEqual([SNAPSHOT_KEYS.meta]);
        expect(h.meta().status).toBe("upstream_error");
    });

    it("dates an outage from its first failure, not the latest one", async () => {
        const h = harness(world({ summary: new Error("down") }));
        await h.cycle();
        await h.cycle(NOW + 10 * MIN);
        // Resetting this every cycle would report a two-hour outage as ten minutes old.
        expect(h.meta().failingSince).toBe(new Date(NOW).toISOString());
    });

    it("clears the outage once a cycle succeeds, keeping the last good syncedAt through it", async () => {
        const w = world();
        const h = harness(w);
        await h.cycle();
        const summary = w.summary;
        w.summary = new Error("down");
        await h.cycle(NOW + 10 * MIN);
        // meta.json reports this as "data as of"; clearing it would claim there had
        // never been a successful sync.
        expect(h.meta()).toMatchObject({ status: "upstream_error", syncedAt: new Date(NOW).toISOString() });

        w.summary = summary;
        advance(w, NOW + 20 * MIN);
        await h.cycle(NOW + 20 * MIN);
        expect(h.meta()).toEqual(expect.objectContaining({ status: "ok" }));
        expect(h.meta().failingSince).toBeUndefined();
        expect(h.meta().error).toBeUndefined();
    });

    it("retries after a partial failure even though JPS has nothing new", async () => {
        const w = world();
        const h = harness(w);
        w.districts![2] = new Error("522");
        await h.cycle();
        expect(h.syncState().lastJpsFingerprint).toBeUndefined();

        w.districts![2] = { stations: [jpsStation(201, 2)] };
        const before = h.districtCalls();
        const result = await h.cycle(NOW + 15 * MIN);
        expect(result.outcome).toBe("published");
        expect(h.districtCalls() - before).toBe(2);
    });
});

describe("change detection", () => {
    it("fetches only the summary when JPS has not moved, and still refreshes meta", async () => {
        const h = harness();
        await h.cycle();
        const before = h.jps.jpsCalls().length;

        const result = await h.cycle(NOW + 5 * MIN);

        expect(result).toMatchObject({ outcome: "unchanged", stationsCount: 0 });
        expect(h.jps.jpsCalls().length).toBe(before + 1);
        // So the UI sees we are alive.
        expect(h.meta().attemptedAt).toBe(new Date(NOW + 5 * MIN).toISOString());
        expect(h.meta().syncedAt).toBe(new Date(NOW).toISOString());
    });

    it("rebuilds when a District timestamp advances", async () => {
        const w = world();
        const h = harness(w);
        await h.cycle();
        advance(w, NOW + 15 * MIN, { 1: 5 });
        expect((await h.cycle(NOW + 15 * MIN)).outcome).toBe("published");
        expect(h.byId()["101"].current_levels?.current_level).toBe(5);
    });
});

describe("coordinates", () => {
    it("takes pins from the station index, not the District data", async () => {
        const h = harness();
        await h.cycle();
        expect([h.byId()["101"].latitude, h.byId()["101"].longitude]).toEqual([3.1, 101.5]);
    });

    it("fetches the index at most daily, carrying pins from the published Snapshot meanwhile", async () => {
        const w = world();
        const h = harness(w);
        await h.cycle();
        advance(w, NOW + 15 * MIN);
        await h.cycle(NOW + 15 * MIN);
        expect(h.indexCalls()).toBe(1);
        expect(h.byId()["201"].latitude).toBe(3.2);

        advance(w, NOW + COORDINATES_REFRESH_INTERVAL_MS + MIN);
        await h.cycle(NOW + COORDINATES_REFRESH_INTERVAL_MS + MIN);
        expect(h.indexCalls()).toBe(2);
    });

    it("carries the last known pins forward when the index fetch fails", async () => {
        const w = world();
        const h = harness(w);
        await h.cycle();
        w.index = new Error("522");
        advance(w, NOW + COORDINATES_REFRESH_INTERVAL_MS + MIN);
        const result = await h.cycle(NOW + COORDINATES_REFRESH_INTERVAL_MS + MIN);
        expect(result.outcome).toBe("published");
        expect(h.byId()["101"].latitude).toBe(3.1);
    });

    it("falls back to no pin rather than a wrong one", async () => {
        const h = harness(world({ index: new Error("522") }));
        await h.cycle();
        expect([h.byId()["101"].latitude, h.byId()["101"].longitude]).toEqual([0, 0]);
    });
});

describe.each([
    ["Primary", PRIMARY],
    ["Standby", STANDBY],
])("as the %s", (_name, config) => {
    it("keeps a failed District's last published Stations instead of dropping them", async () => {
        const w = world();
        const h = harness(w, config);
        await h.cycle();

        advance(w, NOW + 15 * MIN, { 1: 1.5, 2: 2.5 });
        w.districts![2] = new Error("522");
        const result = await h.cycle(NOW + 15 * MIN);

        expect(result).toMatchObject({ outcome: "published", stationsCount: 2, failedDistricts: ["D2"] });
        expect(h.byId()["101"].current_levels?.current_level).toBe(1.5);
        expect(h.byId()["201"].current_levels?.current_level).toBe(4.32); // last good reading
        expect(h.byId()["201"].latitude).toBe(3.2);
    });

    it.each([
        ["null", null],
        ["a string", "error"],
        ["without an id", jpsStation(102, 1, { id: undefined })],
        ["without a name", jpsStation(102, 1, { stationName: null })],
    ])("skips a station record that is %s and publishes the rest", async (_, record) => {
        const w = world();
        w.districts![1] = { stations: [record, jpsStation(101, 1, danger)] };
        const h = harness(w, { ...config, oneSignal: ONESIGNAL });

        const result = await h.cycle();

        expect(result).toMatchObject({ outcome: "published", failedDistricts: [], notifications: { sent: 1 } });
        expect(Object.keys(h.byId())).toEqual(["101", "201"]);
        expect(h.meta().status).toBe("ok");
    });

    it("treats a District with no usable station record as failed", async () => {
        const w = world();
        const h = harness(w, config);
        await h.cycle();
        advance(w, NOW + 15 * MIN);
        w.districts![2] = { stations: [null] };

        const result = await h.cycle(NOW + 15 * MIN);

        expect(result).toMatchObject({ outcome: "published", stationsCount: 2, failedDistricts: ["D2"] });
    });

    it.each([
        ["empty", []],
        ["with a null row", [null]],
        ["with a row that names no District", [{ allLastUpdated: "" }]],
    ])("treats a summary %s as an outage, keeping the last Stations", async (_, summary) => {
        const w = world();
        const h = harness(w, config);
        await h.cycle();
        w.summary = summary;

        const result = await h.cycle(NOW + 15 * MIN);

        expect(result.outcome).toBe("upstream_error");
        expect(h.stations()).toHaveLength(2);
        expect(h.meta().status).toBe("upstream_error");
    });

    it("survives a District stamp that is not a string", async () => {
        const w = world();
        w.summary = [{ ...summaryRow(1), allLastUpdated: 5 }, summaryRow(2)];
        expect((await harness(w, config).cycle()).outcome).toBe("published");
    });

    it("treats a District answered without a stations list as failed", async () => {
        const w = world();
        const h = harness(w);
        await h.cycle();
        advance(w, NOW + 15 * MIN);
        w.districts![2] = {};

        const result = await h.cycle(NOW + 15 * MIN);

        expect(result).toMatchObject({ outcome: "published", stationsCount: 2, failedDistricts: ["D2"] });
        expect(h.byId()["201"]).toBeDefined();
    });

    it("refreshes the camera copy on a failed District's Stations so frame times keep moving", async () => {
        const camera = (captured_at: string) => JSON.stringify({ items: [{
            id: "77", jps_camera_id: "77", camera_name: "C", img_url: "https://jps.test/77.jpg",
            captured_at, districts: { name: "D2" }, station_id: "201" }] });
        const w = world();
        const h = harness(w, config, { [SNAPSHOT_KEYS.cameras]: camera("2026-09-05T11:59:00.000Z") });
        await h.cycle();

        h.snapshot.objects.set(SNAPSHOT_KEYS.cameras, camera("2026-09-05T12:14:00.000Z"));
        advance(w, NOW + 15 * MIN);
        w.districts![2] = new Error("522");
        await h.cycle(NOW + 15 * MIN);

        expect(h.byId()["201"].cameras?.captured_at).toBe("2026-09-05T12:14:00.000Z");
    });

    it("writes the same meta.json as the other publisher, apart from `publisher`", async () => {
        const runs = async (c: CycleConfig) => {
            const w = world();
            const h = harness(w, c);
            const metas = [];
            await h.cycle(); metas.push(h.meta());
            await h.cycle(NOW + 15 * MIN); metas.push(h.meta());
            w.summary = new Error("down");
            await h.cycle(NOW + 30 * MIN); metas.push(h.meta());
            return metas;
        };
        const mine = await runs(config);
        const other = await runs(config === PRIMARY ? STANDBY : PRIMARY);
        const strip = ({ publisher: _p, ...rest }: Record<string, unknown>) => rest;

        expect(mine.map(strip)).toEqual(other.map(strip));
        expect(mine.map((m) => m.publisher)).toEqual(
            config.publisher === "standby" ? ["standby", "standby", "standby"] : [undefined, undefined, undefined]
        );
        expect(mine[2]).toMatchObject({ status: "upstream_error", error: "down" });
    });

    it("sends a Danger Notification, then respects the one-hour cooldown", async () => {
        const w = world();
        w.districts![1] = { stations: [jpsStation(101, 1, danger)] };
        const h = harness(w, { ...config, oneSignal: ONESIGNAL });

        expect((await h.cycle()).notifications).toEqual({ sent: 1, skipped: 0 });
        const [call] = h.jps.oneSignalCalls();
        const body = JSON.parse(call.init!.body as string);
        expect(body.filters[0].key).toBe("station_101");
        expect(new URL(body.url).searchParams.get("sent")).toBe(String(NOW));
        expect(h.state.values.get("notif:101")).toEqual({ value: "1", expiresAt: NOW + 3600_000 });

        advance(w, NOW + 15 * MIN);
        w.districts![1] = { stations: [jpsStation(101, 1, { ...danger, lastUpdate: jpsTime(NOW + 15 * MIN) })] };
        expect((await h.cycle(NOW + 15 * MIN)).notifications).toEqual({ sent: 0, skipped: 1 });

        advance(w, NOW + 61 * MIN);
        w.districts![1] = { stations: [jpsStation(101, 1, { ...danger, lastUpdate: jpsTime(NOW + 61 * MIN) })] };
        expect((await h.cycle(NOW + 61 * MIN)).notifications).toEqual({ sent: 1, skipped: 0 });
    });
});

describe("handover", () => {
    it("shares the cooldown, so the Standby does not repeat the Primary's Notification", async () => {
        const w = world();
        w.districts![1] = { stations: [jpsStation(101, 1, danger)] };
        const h = harness(w, { ...PRIMARY, oneSignal: ONESIGNAL });
        await h.cycle();

        h.config = { ...STANDBY, oneSignal: ONESIGNAL };
        advance(w, NOW + 45 * MIN);
        w.districts![1] = { stations: [jpsStation(101, 1, { ...danger, lastUpdate: jpsTime(NOW + 45 * MIN) })] };
        const result = await h.cycle(NOW + 45 * MIN);

        expect(result.notifications).toEqual({ sent: 0, skipped: 1 });
        expect(h.jps.oneSignalCalls()).toHaveLength(1);
    });

    it("lets the Standby carry on from the Primary's state: unchanged JPS is not refetched", async () => {
        const h = harness();
        await h.cycle();
        h.config = STANDBY;
        const result = await h.cycle(NOW + 45 * MIN);
        expect(result.outcome).toBe("unchanged");
        expect(h.meta().publisher).toBe("standby");
    });
});

describe("Notifications", () => {
    function dangerHarness(over: Partial<JpsWorld> = {}, config: CycleConfig = { ...PRIMARY, oneSignal: ONESIGNAL }) {
        const w = world(over);
        w.districts![1] = { stations: [jpsStation(101, 1, danger)] };
        return harness(w, config);
    }

    it("does not silence a Station when OneSignal rejects the send", async () => {
        // Writing the cooldown before confirming delivery would swallow the alert for an
        // hour on a transient 500.
        const h = dangerHarness({ oneSignal: new Response("nope", { status: 500 }) });
        expect((await h.cycle()).notifications.sent).toBe(0);
        expect(h.state.values.has("notif:101")).toBe(false);
    });

    it("does not silence a Station when the request throws", async () => {
        const h = dangerHarness({ oneSignal: new Error("network") });
        expect((await h.cycle()).notifications.sent).toBe(0);
        expect(h.state.values.has("notif:101")).toBe(false);
    });

    it("counts a sent Notification as sent even when its cooldown cannot be written", async () => {
        const h = dangerHarness();
        h.state.setUnwritable();
        expect((await h.cycle()).notifications).toEqual({ sent: 1, skipped: 0 });
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Cooldown write failed"), expect.anything());
    });

    it("skips quietly when OneSignal is not configured", async () => {
        const h = dangerHarness({}, PRIMARY);
        expect((await h.cycle()).notifications.sent).toBe(0);
        expect(h.jps.oneSignalCalls()).toHaveLength(0);
    });
});

describe("retrying Danger Notifications that were not sent", () => {
    const REJECTED = () => new Response("nope", { status: 500 });

    /** Station 101 at Danger; JPS then has nothing new, so later cycles are `unchanged`. */
    function dangerHarness(over: Partial<JpsWorld> = {}, config = PRIMARY) {
        const w = world(over);
        w.districts![1] = { stations: [jpsStation(101, 1, danger)] };
        return harness(w, { ...config, oneSignal: ONESIGNAL });
    }

    it.each([
        ["rejected", REJECTED],
        ["thrown", () => new Error("network")],
    ])("sends a %s Notification next cycle, though JPS has nothing new", async (_, failure) => {
        const h = dangerHarness({ oneSignal: failure() });
        await h.cycle();
        h.world.oneSignal = undefined;

        const result = await h.cycle(NOW + 15 * MIN);

        expect(result).toMatchObject({ outcome: "unchanged", notifications: { sent: 1, skipped: 0 } });
        expect(h.state.values.has("notif:101")).toBe(true);
        // Sent once: the cycle after that has nothing left to retry.
        expect((await h.cycle(NOW + 30 * MIN)).notifications).toEqual({ sent: 0, skipped: 0 });
        expect(h.jps.oneSignalCalls()).toHaveLength(2);
    });

    it("keeps retrying while sends fail", async () => {
        const h = dangerHarness({ oneSignal: REJECTED() });
        await h.cycle();
        await h.cycle(NOW + 15 * MIN);
        h.world.oneSignal = undefined;
        expect((await h.cycle(NOW + 30 * MIN)).notifications.sent).toBe(1);
    });

    it("gives up once the Reading is Stale", async () => {
        const h = dangerHarness({ oneSignal: REJECTED() });
        await h.cycle();
        h.world.oneSignal = undefined;
        expect((await h.cycle(NOW + 46 * MIN)).notifications.sent).toBe(0);
        expect(h.jps.oneSignalCalls()).toHaveLength(1);
    });

    it("retries even when JPS goes down in the meantime", async () => {
        const h = dangerHarness({ oneSignal: REJECTED() });
        await h.cycle();
        h.world.oneSignal = undefined;
        h.world.summary = new Error("down");
        expect(await h.cycle(NOW + 15 * MIN)).toMatchObject({ outcome: "upstream_error", notifications: { sent: 1 } });
    });

    it("lets the Standby send what the Primary could not", async () => {
        const h = dangerHarness({ oneSignal: REJECTED() });
        await h.cycle();
        h.world.oneSignal = undefined;
        h.config = { ...STANDBY, oneSignal: ONESIGNAL };
        expect((await h.cycle(NOW + 15 * MIN)).notifications.sent).toBe(1);
    });

    it("retries only the Stations that failed, not every Station at Danger", async () => {
        const h = dangerHarness();
        h.world.districts![2] = { stations: [jpsStation(201, 2, danger)] };
        // Only 201 is rejected.
        const send = h.jps.fetch;
        h.jps.fetch = async (url, init) =>
            String(init?.body).includes("station_201") ? REJECTED() : send(url, init);
        await h.cycle();
        h.jps.fetch = send;
        h.state.values.delete("notif:101"); // its cooldown lapses: that alone must not re-send it

        expect((await h.cycle(NOW + 15 * MIN)).notifications).toEqual({ sent: 1, skipped: 0 });
        expect(String(h.jps.oneSignalCalls().at(-1)!.init!.body)).toContain("station_201");
    });

    it("sends what an unreadable state held back, once the state can be read", async () => {
        const h = dangerHarness();
        h.state.failNextRead();
        expect((await h.cycle()).notifications).toEqual({ sent: 0, skipped: 1 });
        expect(await h.cycle(NOW + 15 * MIN)).toMatchObject({ outcome: "unchanged", notifications: { sent: 1 } });
    });

    it("moves on to the next Station when OneSignal stalls", async () => {
        const h = dangerHarness();
        h.world.districts![2] = { stations: [jpsStation(201, 2, danger)] };
        const send = h.jps.fetch;
        h.jps.fetch = (url, init) =>
            String(init?.body).includes("station_101")
                ? new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
                : send(url, init);
        vi.useFakeTimers();
        try {
            const running = h.cycle();
            await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
            expect((await running).notifications.sent).toBe(1);
        } finally {
            vi.useRealTimers();
        }
        expect(h.state.values.has("notif:201")).toBe(true);
        expect(h.state.values.has("notif:101")).toBe(false);
    });

    it("reports it when the retry list cannot be written", async () => {
        const h = dangerHarness({ oneSignal: REJECTED() });
        h.state.setUnwritable();
        expect((await h.cycle()).writeFailures).toEqual([SYNC_STATE_KEY, UNSENT_KEY]);
    });
});

describe("when the state cannot be read", () => {
    it("publishes as if there were no previous state, but sends no Notifications", async () => {
        const w = world();
        w.districts![1] = { stations: [jpsStation(101, 1, danger)] };
        const h = harness(w, { ...PRIMARY, oneSignal: ONESIGNAL });
        await h.cycle();
        h.state.values.delete("notif:101"); // the cooldown has lapsed
        // Only the sync-state read fails; the cooldowns would read fine. The cycle
        // must not trust a store it has just seen fail.
        h.state.failNextRead();

        const result = await h.cycle(NOW + 5 * MIN);

        // Same summary as last cycle, yet a full publish: there is no fingerprint to
        // compare against, and the coordinate index is fetched again.
        expect(result.outcome).toBe("published");
        expect(h.districtCalls()).toBe(4);
        expect(h.indexCalls()).toBe(2);
        expect(h.meta().attemptedAt).toBe(new Date(NOW + 5 * MIN).toISOString());
        // Without the cooldown every cycle would re-send.
        expect(result.notifications.sent).toBe(0);
        expect(h.jps.oneSignalCalls()).toHaveLength(1);
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Sync state unreadable"));
    });

    it("restarts failingSince, having no record of when the outage began", async () => {
        const w = world({ summary: new Error("down") });
        const h = harness(w);
        await h.cycle();
        h.state.setUnreadable();
        await h.cycle(NOW + 30 * MIN);
        expect(h.meta().failingSince).toBe(new Date(NOW + 30 * MIN).toISOString());
    });

    it("still writes meta.json when the state cannot be written either, and reports it", async () => {
        const h = harness();
        h.state.setUnreadable();
        h.state.setUnwritable();
        const result = await h.cycle();
        expect(result).toMatchObject({ outcome: "published", writeFailures: [SYNC_STATE_KEY] });
        expect(h.meta().status).toBe("ok");
    });
});

describe("when the Snapshot cannot be written", () => {
    it("stops after a failed data file: no meta, no state, no Notifications, no History", async () => {
        const w = world();
        w.districts![1] = { stations: [jpsStation(101, 1, danger)] };
        const h = harness(w, { ...PRIMARY, oneSignal: ONESIGNAL });
        h.snapshot.failWrites(SNAPSHOT_KEYS.stations);

        const result = await h.cycle();

        expect(result).toMatchObject({ outcome: "write_failed", writeFailures: [SNAPSHOT_KEYS.stations], notifications: { sent: 0 } });
        expect(h.snapshot.writes.map((x) => x.key)).toEqual([SNAPSHOT_KEYS.trends]);
        expect(h.state.values.has(SYNC_STATE_KEY)).toBe(false);
        expect(h.jps.oneSignalCalls()).toHaveLength(0);
    });

    it("redoes the work next cycle, since the fingerprint was not recorded", async () => {
        const h = harness();
        h.snapshot.failWrites(SNAPSHOT_KEYS.trends);
        await h.cycle();
        h.snapshot.healWrites();

        // Same JPS summary as the failed cycle.
        const result = await h.cycle(NOW + 15 * MIN);

        expect(result).toMatchObject({ outcome: "published", writeFailures: [] });
        expect(h.districtCalls()).toBe(4);
        expect(h.meta().status).toBe("ok");
    });

    it("still sends Notifications when only meta.json fails, and reports it", async () => {
        const w = world();
        w.districts![1] = { stations: [jpsStation(101, 1, danger)] };
        const h = harness(w, { ...PRIMARY, oneSignal: ONESIGNAL });
        h.snapshot.failWrites(SNAPSHOT_KEYS.meta);

        const result = await h.cycle();

        expect(result).toMatchObject({ outcome: "published", writeFailures: [SNAPSHOT_KEYS.meta], notifications: { sent: 1 } });
    });

    it("reports a failed History write without failing the cycle", async () => {
        const h = harness();
        h.snapshot.failWrites("history/*");
        const result = await h.cycle();
        expect(result).toMatchObject({ outcome: "published", writeFailures: ["history/2026-09-05/120000.json"] });
        expect(h.meta().status).toBe("ok");
    });
});

describe("describeCycle", () => {
    const RESULT: CycleResult = {
        outcome: "published", attemptedAt: "2026-09-05T12:00:00.000Z", stationsCount: 152, overallStatus: "DANGER",
        failedDistricts: [], notifications: { sent: 2, skipped: 1 }, writeFailures: [],
    };

    // Log searches match on this exact text, so the whole line is pinned.
    it("gives the result as one line of key=value pairs", () => {
        expect(describeCycle(RESULT)).toBe(
            "outcome=published stations=152 status=DANGER failedDistricts=0 notified=2 skipped=1"
        );
    });

    it("adds write failures and the error only when there are any", () => {
        expect(describeCycle({
            ...RESULT, outcome: "upstream_error", stationsCount: 0, overallStatus: null, failedDistricts: ["GOMBAK", "KLANG"],
            notifications: { sent: 0, skipped: 0 }, writeFailures: ["meta.json", "syncState:waterLevels"], error: "HTTP 503",
        })).toBe(
            "outcome=upstream_error stations=0 status=UNKNOWN failedDistricts=2 notified=0 skipped=0" +
                " writeFailures=meta.json,syncState:waterLevels error=HTTP 503"
        );
    });
});

describe("cycleConfigFromEnv", () => {
    const ENV = { JPS_BASE_URL: "https://jps.test/api" };

    it.each(["primary", "standby"] as const)("reads the %s's config from its env", (publisher) => {
        const env = { ...ENV, SITE_URL: "https://site.test", ONESIGNAL_APP_ID: "app", ONESIGNAL_REST_API_KEY: "key" };
        expect(cycleConfigFromEnv(env, publisher)).toEqual({
            jpsBaseUrl: "https://jps.test/api",
            siteUrl: "https://site.test",
            oneSignal: { appId: "app", restApiKey: "key" },
            publisher,
        });
    });

    it("leaves the site URL empty when it is not set", () => {
        expect(cycleConfigFromEnv(ENV, "primary").siteUrl).toBe("");
    });

    it.each([
        ["neither var is set", {}],
        ["only the app id is set", { ONESIGNAL_APP_ID: "app" }],
        ["only the REST key is set", { ONESIGNAL_REST_API_KEY: "key" }],
    ])("leaves OneSignal out when %s", (_, vars) => {
        expect(cycleConfigFromEnv({ ...ENV, ...vars }, "primary").oneSignal).toBeUndefined();
    });
});
