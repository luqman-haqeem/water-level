import type { SnapshotStore, StateStore } from "./ports";

/** The Worker's R2 binding as the cycle's Snapshot store. */
export function r2Snapshot(bucket: R2Bucket): SnapshotStore {
    return {
        async get(key) {
            const object = await bucket.get(key);
            return object ? await object.text() : null;
        },
        async put(key, body, options) {
            await bucket.put(key, body, { httpMetadata: options });
        },
    };
}

/** The Worker's KV binding as the cycle's state store. */
export function kvState(kv: KVNamespace): StateStore {
    return {
        async get(key) {
            return await kv.get(key);
        },
        async put(key, value, options) {
            await kv.put(key, value, options?.ttlSeconds ? { expirationTtl: options.ttlSeconds } : undefined);
        },
    };
}
