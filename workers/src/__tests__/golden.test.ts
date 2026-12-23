import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { env } from "cloudflare:test";
import { runSync } from "../sync";
import { SNAPSHOT_KEYS } from "../shared";
import { SYNC_STATE_KEY } from "../syncState";
import golden from "./golden/worker-output.json";

/**
 * The Worker's published output, byte for byte, across a scripted sequence of runs.
 *
 * Captured from the Worker before the Publish Cycle moved into `publishCycle.ts` (#115).
 * The frontend reads these files directly, so any refactor of the cycle must leave them
 * unchanged. If a contract change is intended, regenerate the file deliberately.
 */

const T0 = Date.parse("2026-11-19T08:00:00.000Z");
const MIN = 60_000;
const retry = { sleep: async () => {} };

interface World {
    allLastUpdated: string;
    level: Record<number, number>;
    failDistricts?: Set<number>;
    summaryDown?: boolean;
}

function jpsStation(id: number, district: string, level: number, lastUpdate: string, over: Record<string, unknown> = {}) {
    return {
        id, stationId: String(id), stationName: `S${id}`, stationCode: `C${id}`, referenceName: `R${id}`,
        districtName: district, waterLevel: level, wlth_normal: 5, wlth_alert: 6.5, wlth_warning: 7,
        wlth_danger: 7.5, waterlevelStatus: 0, stationStatus: 1,
        lastUpdate, latitude: "", longitude: "", ...over,
    };
}

function stub(w: World) {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.startsWith("https://api.onesignal.com")) return new Response("{}");
        if (u.endsWith("/StationRiverLevels")) {
            return Response.json([
                { stationId: 101, latitude: "3.1", longitude: "101.5" },
                { stationId: 201, latitude: "3.2", longitude: "101.6" },
            ]);
        }
        if (u.includes("GetWLStationSummary")) {
            if (w.summaryDown) throw new Error("connect ETIMEDOUT");
            return Response.json([1, 2].map((id) => ({
                districtId: id, district: `D${id}`, normal: 1, alert: 0, warning: 0, danger: 0,
                lastUpdated: w.allLastUpdated, allLastUpdated: w.allLastUpdated,
            })));
        }
        const id = Number(u.split("/").pop());
        if (w.failDistricts?.has(id)) throw new Error("522");
        const stations = [jpsStation(id * 100 + 1, `D${id}`, w.level[id], w.allLastUpdated)];
        if (id === 1) stations.push(jpsStation(102, "D1", 1.2, w.allLastUpdated, { stationStatus: 0 }));
        return Response.json({ stations });
    }));
}

async function read(key: string): Promise<string | null> {
    const o = await env.SNAPSHOT.get(key);
    return o ? await o.text() : null;
}

async function capture() {
    const history = (await env.SNAPSHOT.list({ prefix: "history/" })).objects.map((o) => o.key).sort();
    const out: Record<string, string | null> = {};
    for (const k of [SNAPSHOT_KEYS.stations, SNAPSHOT_KEYS.trends, SNAPSHOT_KEYS.meta, ...history]) {
        out[k] = await read(k);
    }
    for (const k of history) await env.SNAPSHOT.delete(k);
    return out;
}

beforeEach(async () => {
    await env.SYNC_STATE.delete(SYNC_STATE_KEY);
    for (const k of Object.values(SNAPSHOT_KEYS)) await env.SNAPSHOT.delete(k);
    await env.SNAPSHOT.put(SNAPSHOT_KEYS.cameras, JSON.stringify({ items: [{
        id: "77", jps_camera_id: "77", camera_name: "C", img_url: "https://jps.test/77.jpg",
        captured_at: "2026-11-19T07:59:00.000Z", districts: { name: "D2" }, station_id: "201" }] }));
});
afterEach(() => vi.unstubAllGlobals());

describe("Worker golden output", () => {
    it("is unchanged across first, changed, partial, unchanged and failed runs", async () => {
        const w: World = { allLastUpdated: "19/11/2026 16:00:00", level: { 1: 1.0, 2: 2.0 } };
        const runs: Record<string, Record<string, string | null>> = {};

        stub(w);
        await runSync(env, { now: () => T0, retry });
        runs.first = await capture();

        w.allLastUpdated = "19/11/2026 16:15:00";
        w.level = { 1: 1.5, 2: 2.5 };
        w.failDistricts = new Set([2]);
        stub(w);
        await runSync(env, { now: () => T0 + 15 * MIN, retry });
        runs.partial = await capture();

        w.failDistricts = undefined;
        stub(w);
        await runSync(env, { now: () => T0 + 30 * MIN, retry });
        runs.recovered = await capture();

        await runSync(env, { now: () => T0 + 45 * MIN, retry });
        runs.unchanged = await capture();

        w.summaryDown = true;
        stub(w);
        await runSync(env, { now: () => T0 + 60 * MIN, retry });
        runs.summaryDown = await capture();

        w.summaryDown = false;
        w.allLastUpdated = "19/11/2026 17:00:00";
        w.failDistricts = new Set([1, 2]);
        stub(w);
        await runSync(env, { now: () => T0 + 75 * MIN, retry });
        runs.allDistrictsDown = await capture();

        expect(runs).toEqual(golden);
    });
});
