import type { FetchLike, SqlDatabase } from "../../workers/src/ports";

/**
 * The Primary's D1 database, reached from Convex over the Cloudflare REST API, the same
 * way as its Workers KV (`kv.ts`, ADR-0003, ADR-0005).
 */

export interface D1Config {
    accountId: string;
    /** Scoped to editing Workers KV and D1. */
    apiToken: string;
    databaseId: string;
}

const REQUIRED = {
    accountId: "CLOUDFLARE_ACCOUNT_ID",
    // Named for KV, which it was first made for.
    apiToken: "CLOUDFLARE_KV_API_TOKEN",
    databaseId: "HEIGHTS_DATABASE_ID",
} as const;

/** People's Notify Heights come after the official Notifications, but before History. */
const TIMEOUT_MS = 10_000;

/** The config, or null with the names of the env vars that are not set. */
export function d1ConfigFromEnv(
    env: Record<string, string | undefined>
): { config: D1Config | null; missing: string[] } {
    const missing = Object.values(REQUIRED).filter((name) => !env[name]);
    if (missing.length > 0) return { config: null, missing };
    return {
        config: {
            accountId: env[REQUIRED.accountId] as string,
            apiToken: env[REQUIRED.apiToken] as string,
            databaseId: env[REQUIRED.databaseId] as string,
        },
        missing,
    };
}

export function createD1Client(config: D1Config, fetchImpl: FetchLike = (i, init) => fetch(i, init)): SqlDatabase {
    const url = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/d1/database/${config.databaseId}/query`;
    return {
        async batch(statements) {
            const response = await fetchImpl(url, {
                method: "POST",
                headers: { Authorization: `Bearer ${config.apiToken}`, "Content-Type": "application/json" },
                body: JSON.stringify({ batch: statements }),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            if (!response.ok) {
                throw new Error(`D1 query failed: HTTP ${response.status} ${await response.text().catch(() => "")}`.trim());
            }
            const body = (await response.json()) as { success: boolean; result?: Array<{ results?: unknown[] }>; errors?: unknown };
            if (!body.success || body.result?.length !== statements.length) {
                throw new Error(`D1 query failed: ${JSON.stringify(body.errors ?? "unexpected reply")}`);
            }
            return body.result.map((r) => r.results ?? []);
        },
    };
}
