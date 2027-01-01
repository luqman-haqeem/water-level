import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { runStandbyPublish, standbyPortsFromEnv, type StandbyPorts } from "../publisher";
import type { R2Client } from "../../lib/r2";
import { SNAPSHOT_KEYS } from "../../sync/snapshotBuilder";
import { memoryHeights, memoryState, routedFetch, type JpsWorld } from "../../../workers/src/__tests__/memoryPorts";

/**
 * Wiring only: the Standby gates, then delegates to the shared Publish Cycle. What the
 * cycle does, for both publishers, is tested in workers/src/__tests__/publishCycle.node.test.ts.
 */

const NOW = Date.parse("2026-09-12T12:00:00.000Z");
const STALE_META = JSON.stringify({
    syncedAt: "2026-09-12T06:00:00.000Z",
    attemptedAt: "2026-09-12T06:00:00.000Z",
    jpsLastUpdate: "2026-09-12T06:00:00.000Z",
    status: "ok",
});

const jps = (): JpsWorld => ({
    summary: [{ districtId: 1, district: "GOMBAK", normal: 0, alert: 0, warning: 0, danger: 1,
        lastUpdated: "12/09/2026 19:55:00", allLastUpdated: "12/09/2026 19:55:00" }],
    districts: { 1: { stations: [{
        id: 101, stationId: "101", stationName: "Sungai Test", stationCode: "ST1", referenceName: "Test",
        districtName: "GOMBAK", waterLevel: 41, wlth_normal: 10, wlth_alert: 20, wlth_warning: 30, wlth_danger: 40,
        waterlevelStatus: 3, stationStatus: 1, lastUpdate: "12/09/2026 19:55:00", latitude: "", longitude: "",
    }] } },
    index: [],
});

/** R2 double over the S3 client's interface: records writes, serves what is seeded. */
function fakeR2(seed: Record<string, string> = {}) {
    const store: Record<string, string> = { ...seed };
    const puts: Array<{ key: string; contentType: string; cacheControl: string }> = [];
    const client: R2Client = {
        async getObject(key) {
            return store[key] ?? null;
        },
        async putObject(key, body, options) {
            puts.push({ key, ...options });
            store[key] = typeof body === "string" ? body : new TextDecoder().decode(body);
        },
    };
    return { client, store, puts };
}

function ports(r2: R2Client, world: JpsWorld = jps()) {
    const state = memoryState(() => NOW);
    const fetch = routedFetch(world);
    const p: StandbyPorts = {
        r2, state: state.store, fetch: fetch.fetch,
        config: { jpsBaseUrl: "https://jps.test/api", siteUrl: "https://site.test", oneSignal: { appId: "a", restApiKey: "k" } },
        now: () => NOW, retry: { retries: 0, backoffMs: 0 },
    };
    return { ports: p, state, fetch };
}

beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("runStandbyPublish", () => {
    it("stands down without touching JPS while the Worker is healthy", async () => {
        const fresh = JSON.stringify({ attemptedAt: new Date(NOW - 60_000).toISOString(), status: "ok" });
        const r2 = fakeR2({ [SNAPSHOT_KEYS.meta]: fresh });
        const { ports: p, fetch } = ports(r2.client);

        const result = await runStandbyPublish(p);

        expect(result).toEqual({ reason: "worker-healthy", ageMs: 60_000 });
        expect(r2.puts).toEqual([]);
        expect(fetch.calls).toEqual([]);
    });

    it("skips the cycle when R2 cannot be read, since it could not be written either", async () => {
        const client: R2Client = {
            async getObject() { throw new Error("R2 GET meta.json failed: HTTP 403"); },
            async putObject() { throw new Error("should not be called"); },
        };
        const { ports: p, fetch } = ports(client);

        expect(await runStandbyPublish(p)).toEqual({ reason: "r2-unreachable" });
        expect(fetch.calls).toEqual([]);
    });

    it("runs the shared cycle as the Standby once the snapshot is stale", async () => {
        const r2 = fakeR2({ [SNAPSHOT_KEYS.meta]: STALE_META });
        const { ports: p, state, fetch } = ports(r2.client);

        const result = await runStandbyPublish(p);

        expect(result).toMatchObject({
            reason: "snapshot-stale",
            cycle: { outcome: "published", stationsCount: 1, notifications: { sent: 1, skipped: 0 } },
        });
        // Through the S3 client, with the cycle's headers.
        expect(r2.puts.map((x) => x.key).slice(0, 3)).toEqual([SNAPSHOT_KEYS.trends, SNAPSHOT_KEYS.stations, SNAPSHOT_KEYS.meta]);
        expect(r2.puts[0].contentType).toBe("application/json");
        expect(JSON.parse(r2.store[SNAPSHOT_KEYS.meta]).publisher).toBe("standby");
        // Through the shared state: sync state and what was sent.
        expect(state.values.has("syncState:waterLevels")).toBe(true);
        expect(state.values.has("notifRises")).toBe(true);
        expect(fetch.oneSignalCalls()).toHaveLength(1);
    });

    it("keeps publishing on the next cycle once it has taken over", async () => {
        const r2 = fakeR2({ [SNAPSHOT_KEYS.meta]: STALE_META });
        const { ports: p } = ports(r2.client);
        await runStandbyPublish(p);

        const next = await runStandbyPublish({ ...p, now: () => NOW + 15 * 60_000 });

        expect(next).toMatchObject({ reason: "standby-active", cycle: { outcome: "unchanged" } });
    });
});

it("sends official Notifications as usual when Notify Heights are not configured", async () => {
    const r2 = fakeR2({ [SNAPSHOT_KEYS.meta]: STALE_META });
    const { ports: p } = ports(r2.client);
    p.heights = standbyPortsFromEnv({ R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "i", R2_SECRET_ACCESS_KEY: "s", R2_BUCKET: "b" }).heights;
    expect((await runStandbyPublish(p)).cycle).toMatchObject({ outcome: "published", notifications: { sent: 1 }, heightsSent: 0 });
});

it("sends Notify Heights from the store it is given", async () => {
    const r2 = fakeR2({ [SNAPSHOT_KEYS.meta]: STALE_META });
    const world = jps();
    const [district] = Object.values(world.districts!) as Array<{ stations: Array<Record<string, unknown>> }>;
    Object.assign(district.stations[0], { waterLevel: 25, waterlevelStatus: 1 });
    const { ports: p } = ports(r2.client, world);
    const heights = memoryHeights();
    heights.rows.push({ keyHash: "k", stationId: "101", deviceId: "me", height: 24, armed: true, armedAt: 0 });
    p.heights = heights.store;
    expect((await runStandbyPublish(p)).cycle).toMatchObject({ outcome: "published", heightsSent: 1 });
    expect(heights.rows[0].armed).toBe(false);
});

describe("standbyPortsFromEnv", () => {
    const R2_ENV = { R2_ACCOUNT_ID: "acc", R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "secret", R2_BUCKET: "b" };
    const KV_ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_KV_API_TOKEN: "tok", SYNC_STATE_NAMESPACE_ID: "ns" };

    it("reads OneSignal and the site URL from the Convex env", () => {
        const p = standbyPortsFromEnv({
            ...R2_ENV, ...KV_ENV, ONESIGNAL_APP_ID: "app", ONESIGNAL_REST_API_KEY: "key", SITE_URL: "https://site.test",
        });
        expect(p.config).toEqual({
            jpsBaseUrl: "https://infobanjirjps.selangor.gov.my/JPSAPI/api",
            siteUrl: "https://site.test",
            oneSignal: { appId: "app", restApiKey: "key" },
            publisher: "standby",
        });
    });

    it("leaves OneSignal out unless both of its vars are set", () => {
        expect(standbyPortsFromEnv({ ...R2_ENV, ...KV_ENV, ONESIGNAL_APP_ID: "app" }).config.oneSignal).toBeUndefined();
    });

    it("without the KV vars, gives a state that cannot be read, so the cycle publishes without Notifications", async () => {
        const p = standbyPortsFromEnv(R2_ENV);
        await expect(p.state.get("syncState:waterLevels")).rejects.toThrow(/CLOUDFLARE_KV_API_TOKEN/);
    });

    it("without the database id, gives Notify Heights that cannot be read", async () => {
        const p = standbyPortsFromEnv({ ...R2_ENV, ...KV_ENV });
        await expect(p.heights!.list()).rejects.toThrow(/missing HEIGHTS_DATABASE_ID/);
    });
});
