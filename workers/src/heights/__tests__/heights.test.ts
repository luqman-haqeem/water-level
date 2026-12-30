import { applyD1Migrations, env as testEnv, type D1Migration } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type HeightsEnv } from "../index";
import { MAX_HEIGHTS } from "../store";
import { SNAPSHOT_KEYS, type PublishedStation } from "../../shared";

const env = testEnv as unknown as HeightsEnv & { MIGRATIONS: D1Migration[] };

const KEY = "k".repeat(43);
const OTHER_KEY = "o".repeat(43);
const DEVICE = "11111111-1111-4111-8111-111111111111";
const NEW_DEVICE = "22222222-2222-4222-8222-222222222222";
const SITE = "https://riverlevel.netlify.app";

function station(id: string, over: Partial<PublishedStation> = {}): PublishedStation {
    return {
        id, station_name: `S${id}`, station_status: true, latitude: 3, longitude: 101,
        normal_water_level: 1, alert_water_level: 2, warning_water_level: 2.5, danger_water_level: 3.1,
        districts: null, cameras: null,
        current_levels: { current_level: 1.5, updated_at: "2026-12-30T10:00:00.000Z", alert_level: "0" },
        ...over,
    };
}

const reading = (current_level: number) => ({ current_level, updated_at: "2026-12-30T10:00:00.000Z", alert_level: "0" });

async function publish(stations: PublishedStation[]) {
    await env.SNAPSHOT.put(SNAPSHOT_KEYS.stations, JSON.stringify({ generatedAt: "x", items: stations }));
}

interface Call { key?: string | null; body?: unknown; origin?: string; over?: Partial<HeightsEnv> }

function call(method: string, path: string, { key = KEY, body, origin, over }: Call = {}) {
    const headers = new Headers({ "CF-Connecting-IP": "203.0.113.1" });
    if (key !== null) headers.set("Authorization", `Bearer ${key}`);
    if (origin) headers.set("Origin", origin);
    const payload = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const limiter = { limit: async () => ({ success: true }) } as RateLimit;
    return worker.fetch(new Request(`https://api.test${path}`, { method, headers, body: payload }), {
        HEIGHTS: env.HEIGHTS, SNAPSHOT: env.SNAPSHOT, RATE_LIMITER: limiter, ...over,
    });
}

const put = (stationId: string, height: unknown, options: Call = {}) =>
    call("PUT", `/heights/${stationId}`, { body: { height, deviceId: DEVICE }, ...options });
const list = async (key = KEY) => (await (await call("GET", "/heights", { key })).json<{ items: unknown[] }>()).items;
const rows = async () => (await env.HEIGHTS.prepare("SELECT * FROM notify_heights ORDER BY station_id").all()).results;

async function expectRefusal(response: Response, status: number, error: string) {
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
}

beforeEach(async () => {
    await applyD1Migrations(env.HEIGHTS, env.MIGRATIONS);
    await env.HEIGHTS.exec("DELETE FROM notify_heights");
    await publish([station("1"), station("2")]);
});

describe("saving a Notify Height", () => {
    it("saves, lists, changes and removes it", async () => {
        const saved = await put("1", 2.6);
        expect(saved.status).toBe(200);
        expect(await saved.json()).toEqual({ stationId: "1", height: 2.6, alreadyReached: false });
        expect(await list()).toEqual([{ stationId: "1", height: 2.6 }]);

        await put("1", 2.7);
        expect(await list()).toEqual([{ stationId: "1", height: 2.7 }]);

        expect((await call("DELETE", "/heights/1")).status).toBe(204);
        expect(await list()).toEqual([]);
        // The app retries a removal it is unsure about.
        expect((await call("DELETE", "/heights/1")).status).toBe(204);
    });

    it("says when the river is already there, and does not arm it", async () => {
        await publish([station("1", { current_levels: reading(2.7) })]);
        expect(await (await put("1", 2.6)).json()).toMatchObject({ alreadyReached: true });
        expect(await rows()).toMatchObject([{ armed: 0 }]);
    });

    it("keeps `armed` when the same height is saved again, and works it out anew for another", async () => {
        await publish([station("1", { current_levels: reading(2.7) })]);
        await put("1", 2.6);
        await publish([station("1", { current_levels: reading(1.5) })]);
        await put("1", 2.6);
        expect(await rows()).toMatchObject([{ armed: 0 }]);
        await put("1", 2.8);
        expect(await rows()).toMatchObject([{ armed: 1, height: 2.8 }]);
    });

    it("keeps whole centimetres", async () => {
        expect(await (await put("1", 3.1 - 0.5)).json()).toMatchObject({ height: 2.6 });
    });

    it("stops at the limit, but still lets a saved one change", async () => {
        const ids = Array.from({ length: MAX_HEIGHTS + 1 }, (_, i) => String(i + 1));
        await publish(ids.map((id) => station(id)));
        for (const id of ids.slice(0, MAX_HEIGHTS)) expect((await put(id, 2.6)).status).toBe(200);

        await expectRefusal(await put(ids[MAX_HEIGHTS], 2.6), 409, "limit-reached");
        expect((await put("1", 2.7)).status).toBe(200);
        expect((await put(ids[MAX_HEIGHTS], 2.6, { key: OTHER_KEY })).status).toBe(200);
    });

    it("does not go over the limit when requests arrive together", async () => {
        const ids = Array.from({ length: MAX_HEIGHTS * 2 }, (_, i) => String(i + 1));
        await publish(ids.map((id) => station(id)));
        const statuses = (await Promise.all(ids.map((id) => put(id, 2.6)))).map((r) => r.status);
        expect(statuses.filter((s) => s === 200)).toHaveLength(MAX_HEIGHTS);
        expect(await rows()).toHaveLength(MAX_HEIGHTS);
    });
});

describe("which heights are allowed", () => {
    it.each([
        ["at Danger", {}, 3.1, "not-below-danger"],
        ["just under Danger, but at it once rounded", {}, 3.0999, "not-below-danger"],
        ["at the current height, when that is the lower one", { normal_water_level: 2 }, 1.5, "too-low"],
        ["at the Normal height, when that is the lower one", {}, 1, "too-low"],
        ["at a Station without a Danger height", { danger_water_level: null }, 2.6, "no-danger-height"],
    ])("refuses one %s", async (_, over, height, reason) => {
        await publish([station("1", over)]);
        await expectRefusal(await put("1", height), 422, reason);
        expect(await rows()).toEqual([]);
    });

    it.each([
        ["between Normal and a higher current height", { current_levels: reading(2.8) }, 2.6],
        ["at a Station with no Reading or Normal height", { current_levels: null, normal_water_level: null }, 0.2],
        ["below zero, where the Station's scale goes there", { normal_water_level: -2, current_levels: reading(-1.5), danger_water_level: 0 }, -0.5],
    ])("accepts one %s", async (_, over, height) => {
        await publish([station("1", over)]);
        expect((await put("1", height)).status).toBe(200);
    });
});

describe("the key", () => {
    it("is needed for every request", async () => {
        for (const key of [null, "", "short", "k".repeat(44), `${"k".repeat(42)}!`]) {
            await expectRefusal(await call("GET", "/heights", { key }), 401, "bad-key");
            await expectRefusal(await put("1", 2.6, { key }), 401, "bad-key");
            await expectRefusal(await call("DELETE", "/heights/1", { key }), 401, "bad-key");
            await expectRefusal(await call("PUT", "/device", { key, body: { deviceId: DEVICE } }), 401, "bad-key");
        }
    });

    it("reaches only its own rows", async () => {
        await put("1", 2.6);
        expect(await list(OTHER_KEY)).toEqual([]);
        await call("DELETE", "/heights/1", { key: OTHER_KEY });
        await call("PUT", "/device", { key: OTHER_KEY, body: { deviceId: NEW_DEVICE } });
        await put("1", 2.8, { key: OTHER_KEY });

        expect(await list()).toEqual([{ stationId: "1", height: 2.6 }]);
        expect((await rows()).filter((r) => r.height === 2.6)).toMatchObject([{ device_id: DEVICE }]);
    });

    it("is stored only as a hash", async () => {
        await put("1", 2.6);
        const [row] = await rows();
        expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
        expect(JSON.stringify(row)).not.toContain(KEY);
    });
});

it("moves every Notify Height when the device's OneSignal id changes", async () => {
    await put("1", 2.6);
    await put("2", 2.6);
    expect((await call("PUT", "/device", { body: { deviceId: NEW_DEVICE } })).status).toBe(204);
    expect(await rows()).toMatchObject([{ device_id: NEW_DEVICE }, { device_id: NEW_DEVICE }]);
});

describe("bad requests", () => {
    it.each([
        ["text", "not json"],
        ["null", "null"],
        ["no device", { height: 2.6 }],
        ["a device that is not an id", { height: 2.6, deviceId: "x" }],
        ["a height in quotes", { height: "2.6", deviceId: DEVICE }],
        ["an infinite height", `{"height":1e999,"deviceId":"${DEVICE}"}`],
    ])("refuses %s", async (_, body) => {
        await expectRefusal(await call("PUT", "/heights/1", { body }), 400, "bad-request");
    });

    it("refuses unknown Stations, paths and methods", async () => {
        await expectRefusal(await put("999", 2.6), 404, "unknown-station");
        await expectRefusal(await call("GET", "/heights/abc"), 404, "not-found");
        await expectRefusal(await call("GET", "/"), 404, "not-found");
        await expectRefusal(await call("POST", "/heights"), 405, "method-not-allowed");
    });

    it("refuses an address that asks too often", async () => {
        const limit = vi.fn(async () => ({ success: false }));
        await expectRefusal(await call("GET", "/heights", { over: { RATE_LIMITER: { limit } as RateLimit } }), 429, "too-many-requests");
        expect(limit).toHaveBeenCalledWith({ key: "203.0.113.1" });
    });
});

describe("when something is down", () => {
    beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

    it("says so instead of claiming it saved", async () => {
        const broken = { prepare: () => { throw new Error("D1 is down"); } } as unknown as D1Database;
        const response = await put("1", 2.6, { over: { HEIGHTS: broken }, origin: SITE });
        // Without this header the browser would hide the reason from the app.
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe(SITE);
        await expectRefusal(response, 503, "unavailable");
    });

    it("does not call a Station unknown when the Snapshot is missing", async () => {
        await env.SNAPSHOT.delete(SNAPSHOT_KEYS.stations);
        await expectRefusal(await put("1", 2.6), 503, "unavailable");
    });
});

describe("CORS", () => {
    it.each([
        [SITE, true],
        ["https://deploy-preview-81--riverlevel.netlify.app", true],
        ["http://localhost:5173", true],
        ["https://evil.netlify.app", false],
        ["https://riverlevel.netlify.app.evil.com", false],
        ["https://evilriverlevel.netlify.app", false],
    ])("%s allowed: %s", async (origin, allowed) => {
        const preflight = await call("OPTIONS", "/heights/1", { key: null, origin });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(allowed ? origin : null);
    });
});
