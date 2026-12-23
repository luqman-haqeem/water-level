import { describe, it, expect, vi } from "vitest";
import { createKvClient, kvConfigFromEnv } from "../kv";

const CONFIG = { accountId: "acc", apiToken: "tok", namespaceId: "ns" };
const VALUES = "https://api.cloudflare.com/client/v4/accounts/acc/storage/kv/namespaces/ns/values";

function fakeFetch(response: Response) {
    return vi.fn(async (_input: string, _init?: RequestInit) => response.clone());
}

describe("createKvClient (Workers KV over the Cloudflare REST API, ADR-0003)", () => {
    it("reads a value with the API token", async () => {
        const fetchImpl = fakeFetch(new Response('{"lastStatus":"ok"}'));
        const kv = createKvClient(CONFIG, fetchImpl);

        expect(await kv.get("syncState:waterLevels")).toBe('{"lastStatus":"ok"}');
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe(`${VALUES}/syncState%3AwaterLevels`);
        expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    });

    it("reads an absent key as null", async () => {
        const kv = createKvClient(CONFIG, fakeFetch(new Response("key not found", { status: 404 })));
        expect(await kv.get("notif:101")).toBeNull();
    });

    it("throws when the store cannot be read, so the cycle can tell absent from unknown", async () => {
        const kv = createKvClient(CONFIG, fakeFetch(new Response("nope", { status: 503 })));
        await expect(kv.get("notif:101")).rejects.toThrow(/KV GET notif:101 failed: HTTP 503/);
    });

    it("writes a value with its TTL in seconds", async () => {
        const fetchImpl = fakeFetch(new Response('{"success":true}'));
        const kv = createKvClient(CONFIG, fetchImpl);

        await kv.put("notif:101", "1", { ttlSeconds: 3600 });

        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe(`${VALUES}/notif%3A101?expiration_ttl=3600`);
        expect(init).toMatchObject({ method: "PUT", body: "1" });
    });

    it("writes without a TTL when none is given", async () => {
        const fetchImpl = fakeFetch(new Response('{"success":true}'));
        await createKvClient(CONFIG, fetchImpl).put("syncState:waterLevels", "{}");
        expect(fetchImpl.mock.calls[0][0]).toBe(`${VALUES}/syncState%3AwaterLevels`);
    });

    it("throws when a write is refused", async () => {
        const kv = createKvClient(CONFIG, fakeFetch(new Response("forbidden", { status: 403 })));
        await expect(kv.put("notif:101", "1")).rejects.toThrow(/KV PUT notif:101 failed: HTTP 403/);
    });
});

describe("kvConfigFromEnv", () => {
    it("reads the three Convex env vars", () => {
        expect(kvConfigFromEnv({
            CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_KV_API_TOKEN: "tok", SYNC_STATE_NAMESPACE_ID: "ns",
        })).toEqual({ config: CONFIG, missing: [] });
    });

    it("names the missing ones", () => {
        expect(kvConfigFromEnv({ CLOUDFLARE_ACCOUNT_ID: "acc" })).toEqual({
            config: null, missing: ["CLOUDFLARE_KV_API_TOKEN", "SYNC_STATE_NAMESPACE_ID"],
        });
    });
});
