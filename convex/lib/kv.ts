import type { StateStore } from "../../workers/src/ports";

/**
 * The Primary's Workers KV namespace, reached from Convex over the Cloudflare REST API
 * (ADR-0003). Both publishers then share one sync state and one set of Notification
 * cooldowns, so a handover needs no special case.
 */

export interface KvConfig {
    accountId: string;
    /** Scoped to editing Workers KV only. */
    apiToken: string;
    namespaceId: string;
}

const REQUIRED = {
    accountId: "CLOUDFLARE_ACCOUNT_ID",
    apiToken: "CLOUDFLARE_KV_API_TOKEN",
    namespaceId: "SYNC_STATE_NAMESPACE_ID",
} as const;

/** The config, or null with the names of the env vars that are not set. */
export function kvConfigFromEnv(
    env: Record<string, string | undefined>
): { config: KvConfig | null; missing: string[] } {
    const missing = Object.values(REQUIRED).filter((name) => !env[name]);
    if (missing.length > 0) return { config: null, missing };
    return {
        config: {
            accountId: env[REQUIRED.accountId] as string,
            apiToken: env[REQUIRED.apiToken] as string,
            namespaceId: env[REQUIRED.namespaceId] as string,
        },
        missing,
    };
}

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

export function createKvClient(config: KvConfig, fetchImpl: FetchImpl = (i, init) => fetch(i, init)): StateStore {
    const base =
        `https://api.cloudflare.com/client/v4/accounts/${config.accountId}` +
        `/storage/kv/namespaces/${config.namespaceId}/values`;
    const url = (key: string) => `${base}/${encodeURIComponent(key)}`;
    const auth = { Authorization: `Bearer ${config.apiToken}` };

    async function fail(op: string, key: string, response: Response): Promise<never> {
        const text = await response.text().catch(() => "");
        throw new Error(`KV ${op} ${key} failed: HTTP ${response.status} ${text}`.trim());
    }

    return {
        async get(key) {
            const response = await fetchImpl(url(key), { headers: auth });
            if (response.status === 404) return null;
            if (!response.ok) return fail("GET", key, response);
            return await response.text();
        },

        async put(key, value, options) {
            const ttl = options?.ttlSeconds;
            const response = await fetchImpl(ttl ? `${url(key)}?expiration_ttl=${ttl}` : url(key), {
                method: "PUT",
                headers: { ...auth, "Content-Type": "text/plain" },
                body: value,
            });
            if (!response.ok) return fail("PUT", key, response);
        },
    };
}
