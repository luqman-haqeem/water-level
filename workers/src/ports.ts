/**
 * The I/O a Publish Cycle needs, as plain interfaces (#115).
 *
 * Each publisher binds them to its own runtime: the Worker to its R2 and KV bindings,
 * the Standby to the S3 API and the KV REST API (ADR-0003), tests to Maps. Nothing here
 * may name a Cloudflare ambient type, or Convex and Node could no longer load the cycle.
 */

export interface PutOptions {
    contentType: string;
    cacheControl: string;
}

/** The Snapshot bucket. */
export interface SnapshotStore {
    /** The object's body, or null when it does not exist. Throws on a transport error. */
    get(key: string): Promise<string | null>;
    put(key: string, body: string, options: PutOptions): Promise<void>;
}

/**
 * Key-value state shared by both publishers: the sync-state row and the `notif:{id}`
 * Notification cooldowns, whose TTL is the cooldown.
 */
export interface StateStore {
    /** The value, or null when absent or expired. Throws when the store cannot be read. */
    get(key: string): Promise<string | null>;
    put(key: string, value: string, options?: { ttlSeconds?: number }): Promise<void>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
