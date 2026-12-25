import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { env } from "cloudflare:test";
import { runSync } from "../sync";
import { JSON_CACHE_CONTROL, SNAPSHOT_KEYS } from "../shared";
import { RISES_KEY, type Rises } from "../rises";
import { SYNC_STATE_KEY, type SyncStateRow } from "../syncState";

/**
 * Wiring only: the Primary binds the Publish Cycle to its R2 bucket and KV namespace.
 * What the cycle does is tested in plain Node (publishCycle.node.test.ts), and the
 * published bytes are pinned by golden.test.ts.
 */

const NOW = Date.parse("2026-09-05T12:00:00.000Z");
const now = () => NOW;
const retry = { sleep: async () => {} };

function stubFetch() {
    const fn = vi.fn(async (url: string | URL, _init?: RequestInit) => {
        const u = String(url);
        if (u.startsWith("https://api.onesignal.com")) return new Response("{}");
        if (u.endsWith("/StationRiverLevels")) return Response.json([{ stationId: 160, latitude: "3.1", longitude: "101.5" }]);
        if (u.includes("GetWLStationSummary")) {
            return Response.json([{ districtId: 1, district: "D1", normal: 0, alert: 0, warning: 0, danger: 1,
                lastUpdated: "05/09/2026 20:00:00", allLastUpdated: "05/09/2026 20:00:00" }]);
        }
        return Response.json({ stations: [{
            id: 160, stationId: "3214401", stationName: "SAUJANA AMAN", stationCode: "X", referenceName: "X",
            districtName: "D1", waterLevel: 8.1, wlth_normal: 5, wlth_alert: 6.5, wlth_warning: 7, wlth_danger: 7.5,
            waterlevelStatus: 3, stationStatus: 1, lastUpdate: "05/09/2026 20:00:00", latitude: "", longitude: "",
        }] });
    });
    vi.stubGlobal("fetch", fn);
    return fn;
}

beforeEach(async () => {
    await env.SYNC_STATE.delete(SYNC_STATE_KEY);
    await env.SYNC_STATE.delete(RISES_KEY);
    for (const k of Object.values(SNAPSHOT_KEYS)) await env.SNAPSHOT.delete(k);
});
afterEach(() => vi.unstubAllGlobals());

describe("runSync (the Primary's adapter)", () => {
    it("publishes to the R2 binding with the JSON content type and cache header", async () => {
        stubFetch();
        const result = await runSync(env, { now, retry });

        expect(result).toMatchObject({ outcome: "published", stationsCount: 1 });
        const stations = await env.SNAPSHOT.get(SNAPSHOT_KEYS.stations);
        expect(stations!.httpMetadata).toMatchObject({ contentType: "application/json", cacheControl: JSON_CACHE_CONTROL });
        const meta = JSON.parse(await (await env.SNAPSHOT.get(SNAPSHOT_KEYS.meta))!.text());
        // The Primary leaves `publisher` out.
        expect(meta).toEqual({
            syncedAt: "2026-09-05T12:00:00.000Z", attemptedAt: "2026-09-05T12:00:00.000Z",
            jpsLastUpdate: "2026-09-05T12:00:00.000Z", status: "ok",
        });
    });

    it("keeps its sync state in the KV binding", async () => {
        stubFetch();
        await runSync(env, { now, retry });
        const state = await env.SYNC_STATE.get<SyncStateRow>(SYNC_STATE_KEY, "json");
        expect(state).toMatchObject({ lastStatus: "ok", lastSyncedAt: "2026-09-05T12:00:00.000Z" });

        // Read back on the next run: an unchanged JPS takes the short path.
        expect((await runSync(env, { now: () => NOW + 300_000, retry })).outcome).toBe("unchanged");
    });

    it("sends Notifications with the OneSignal secrets and remembers them in KV", async () => {
        const fetchFn = stubFetch();
        const withSecrets = { ...env, ONESIGNAL_APP_ID: "app", ONESIGNAL_REST_API_KEY: "key" } as Env;

        const result = await runSync(withSecrets, { now, retry });

        expect(result.notifications).toEqual({ sent: 1, skipped: 0 });
        const send = fetchFn.mock.calls.find(([u]) => String(u).startsWith("https://api.onesignal.com"))!;
        expect((send[1]!.headers as Record<string, string>).Authorization).toBe("Key key");
        expect(JSON.parse(send[1]!.body as string).url).toMatch(/^https:\/\/riverlevel\.netlify\.app\/stations\/160\?/);
        expect((await env.SYNC_STATE.get<Rises>(RISES_KEY, "json"))!["160"].sent.Danger!.at).toBe(NOW);
    });

    it("skips Notifications without the OneSignal secrets", async () => {
        stubFetch();
        expect((await runSync(env, { now, retry })).notifications.sent).toBe(0);
        expect(await env.SYNC_STATE.get(RISES_KEY)).toBeNull();
    });
});
