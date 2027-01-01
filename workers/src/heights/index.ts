/**
 * wl-heights: the API behind Notify Heights (#81, ADR-0005).
 *
 *   GET    /heights              the key's Notify Heights
 *   PUT    /heights/{stationId}  { height, deviceId }  add or change one
 *   DELETE /heights/{stationId}  remove one
 *   PUT    /device               { deviceId }  the device's OneSignal id changed
 *
 * There is no login. The app makes a random key once, keeps it, and sends it with every
 * request as `Authorization: Bearer <key>`. Rows are only ever found by that key, so no id
 * a caller sends can reach someone else's. The app makes the key rather than this Worker,
 * so a lost response can be retried without leaving a row nobody can remove.
 *
 * Errors are `{ "error": "<code>" }`.
 */
import { SNAPSHOT_KEYS, checkHeight, type PublishedStation, type StationsSnapshot } from "../shared";
import { deleteHeight, hashKey, listHeights, moveToDevice, saveHeight } from "./store";

export interface HeightsEnv {
    HEIGHTS: D1Database;
    SNAPSHOT: R2Bucket;
    RATE_LIMITER: RateLimit;
}

/** 32 random bytes in base64url. */
const KEY = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_BODY_LENGTH = 1024;

/** The site, its deploy previews and local development. Keeps other sites' pages out; the key is what protects the data. */
const ALLOWED_ORIGIN = /^(https:\/\/([a-z0-9-]+--)?riverlevel\.netlify\.app|http:\/\/localhost:(5173|4173))$/;

export default {
    async fetch(request: Request, env: HeightsEnv): Promise<Response> {
        const cors = corsHeaders(request);
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

        let response: Response;
        try {
            response = await handle(request, env);
        } catch (error) {
            // The database or the Snapshot. The app tells the person nothing was saved.
            console.error(`wl-heights: ${request.method} failed:`, error);
            response = refuse(503, "unavailable");
        }
        for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
        response.headers.set("Cache-Control", "no-store");
        return response;
    },
};

async function handle(request: Request, env: HeightsEnv): Promise<Response> {
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (!(await env.RATE_LIMITER.limit({ key: ip })).success) return refuse(429, "too-many-requests");

    const route = matchRoute(new URL(request.url).pathname);
    if (!route) return refuse(404, "not-found");

    const key = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "";
    if (!KEY.test(key)) return refuse(401, "bad-key");
    const keyHash = await hashKey(key);

    if (route.name === "list" && request.method === "GET") {
        return Response.json({ items: await listHeights(env.HEIGHTS, keyHash) });
    }
    if (route.name === "height" && request.method === "PUT") {
        return await putHeight(request, env, keyHash, route.stationId);
    }
    if (route.name === "height" && request.method === "DELETE") {
        await deleteHeight(env.HEIGHTS, keyHash, route.stationId);
        return new Response(null, { status: 204 });
    }
    if (route.name === "device" && request.method === "PUT") {
        const body = await readBody(request);
        if (!isDeviceId(body?.deviceId)) return refuse(400, "bad-request");
        await moveToDevice(env.HEIGHTS, keyHash, body.deviceId);
        return new Response(null, { status: 204 });
    }
    return refuse(405, "method-not-allowed");
}

type Route = { name: "list" } | { name: "device" } | { name: "height"; stationId: string };

function matchRoute(path: string): Route | null {
    if (path === "/heights") return { name: "list" };
    if (path === "/device") return { name: "device" };
    const stationId = /^\/heights\/(\d{1,10})$/.exec(path)?.[1];
    return stationId ? { name: "height", stationId } : null;
}

async function putHeight(request: Request, env: HeightsEnv, keyHash: string, stationId: string): Promise<Response> {
    const body = await readBody(request);
    if (!isDeviceId(body?.deviceId) || typeof body.height !== "number" || !Number.isFinite(body.height)) {
        return refuse(400, "bad-request");
    }
    const station = (await readStations(env.SNAPSHOT)).find((s) => s.id === stationId);
    if (!station) return refuse(404, "unknown-station");

    const check = checkHeight(station, body.height);
    if (!check.ok) return refuse(422, check.reason);

    const { height, alreadyReached } = check;
    const saved = await saveHeight(env.HEIGHTS, {
        keyHash, stationId, deviceId: body.deviceId, height, armed: !alreadyReached, now: Date.now(),
    });
    // Also true for a height saved again after it notified, while the river is below it.
    return saved ? Response.json({ stationId, height, mustDropFirst: !saved.armed }) : refuse(409, "limit-reached");
}

/** Throws when the Snapshot cannot be read: that says nothing about whether the Station exists. */
async function readStations(bucket: R2Bucket): Promise<PublishedStation[]> {
    const object = await bucket.get(SNAPSHOT_KEYS.stations);
    if (!object) throw new Error("stations.json is missing");
    return (await object.json<StationsSnapshot>()).items;
}

/** The JSON object sent, or null when it is anything else. */
async function readBody(request: Request): Promise<Record<string, unknown> | null> {
    if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_LENGTH) return null;
    try {
        const body: unknown = await request.json();
        return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

const isDeviceId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

const refuse = (status: number, error: string) => Response.json({ error }, { status });

function corsHeaders(request: Request): Record<string, string> {
    const origin = request.headers.get("Origin") ?? "";
    if (!ALLOWED_ORIGIN.test(origin)) return { Vary: "Origin" };
    return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, PUT, DELETE",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
    };
}
