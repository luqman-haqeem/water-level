import { describe, expect, it, vi } from "vitest";
import { createD1Client, d1ConfigFromEnv } from "../d1";

const CONFIG = { accountId: "acc", apiToken: "tok", databaseId: "db" };
const QUERY = { sql: "SELECT ?", params: [1] };
const fakeFetch = (response: Response) => vi.fn(async (_input: string, _init?: RequestInit) => response.clone());

describe("createD1Client (D1 over the Cloudflare REST API, ADR-0005)", () => {
    it("sends the statements as one batch and returns each one's rows", async () => {
        const fetchImpl = fakeFetch(Response.json({ success: true, result: [{ results: [{ a: 1 }] }, { results: [] }] }));
        expect(await createD1Client(CONFIG, fetchImpl).batch([QUERY, QUERY])).toEqual([[{ a: 1 }], []]);

        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/d1/database/db/query");
        expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
        expect(JSON.parse(init!.body as string)).toEqual({ batch: [QUERY, QUERY] });
    });

    it.each([
        ["an HTTP error", new Response("no permission", { status: 403 }), /HTTP 403 no permission/],
        ["a refused query", Response.json({ success: false, errors: [{ message: "no such table" }] }), /no such table/],
        ["a missing result", Response.json({ success: true, result: [] }), /unexpected reply/],
    ])("throws on %s", async (_, response, error) => {
        await expect(createD1Client(CONFIG, fakeFetch(response)).batch([QUERY])).rejects.toThrow(error);
    });

    it("names the env vars that are missing", () => {
        expect(d1ConfigFromEnv({ CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_KV_API_TOKEN: "tok" })).toEqual({ config: null, missing: ["HEIGHTS_DATABASE_ID"] });
        expect(d1ConfigFromEnv({ CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_KV_API_TOKEN: "tok", HEIGHTS_DATABASE_ID: "db" }).config).toEqual(CONFIG);
    });
});
