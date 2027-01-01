import type { HeightStore, StoredHeight } from "../heightStore";
import type { FetchLike, PutOptions, SnapshotStore, StateStore } from "../ports";

/** A Snapshot bucket in a Map. Records every write in order, with its options. */
export function memorySnapshot(seed: Record<string, string> = {}) {
    const objects = new Map<string, string>(Object.entries(seed));
    const writes: Array<{ key: string; options: PutOptions }> = [];
    const failing = new Set<string>();
    const store: SnapshotStore = {
        async get(key) {
            return objects.get(key) ?? null;
        },
        async put(key, body, options) {
            if (failing.has(key) || [...failing].some((p) => p.endsWith("*") && key.startsWith(p.slice(0, -1)))) {
                throw new Error(`R2 PUT ${key} failed: HTTP 500`);
            }
            writes.push({ key, options });
            objects.set(key, body);
        },
    };
    return {
        store,
        objects,
        writes,
        /** Makes writes to `key` throw; a trailing `*` matches a prefix. */
        failWrites: (key: string) => failing.add(key),
        healWrites: () => failing.clear(),
        json: (key: string) => {
            const body = objects.get(key);
            return body === undefined ? null : JSON.parse(body);
        },
    };
}

/** Key-value state in a Map, honouring TTLs against the given clock. */
export function memoryState(clock: () => number) {
    const values = new Map<string, { value: string; expiresAt?: number }>();
    let unreadable = false;
    let failedReads = 0;
    let unwritable = false;
    const store: StateStore = {
        async get(key) {
            if (unreadable || failedReads > 0) {
                failedReads = Math.max(0, failedReads - 1);
                throw new Error("KV GET failed: HTTP 503");
            }
            const entry = values.get(key);
            if (!entry) return null;
            if (entry.expiresAt !== undefined && entry.expiresAt <= clock()) return null;
            return entry.value;
        },
        async put(key, value, options) {
            if (unwritable) throw new Error("KV PUT failed: HTTP 503");
            const ttl = options?.ttlSeconds;
            values.set(key, { value, expiresAt: ttl === undefined ? undefined : clock() + ttl * 1000 });
        },
    };
    return {
        store,
        values,
        setUnreadable: (on = true) => (unreadable = on),
        /** Only the next read fails: a transient error, the store fine again after. */
        failNextRead: () => (failedReads = 1),
        setUnwritable: (on = true) => (unwritable = on),
    };
}

/** Notify Heights in an array. */
export function memoryHeights() {
    const rows: StoredHeight[] = [];
    const saves: StoredHeight[][] = [];
    let broken: "list" | "save" | null = null;
    const store: HeightStore = {
        async list() {
            if (broken === "list") throw new Error("D1 is down");
            return rows.map((r) => ({ ...r }));
        },
        async save(changed) {
            if (broken === "save") throw new Error("D1 is down");
            if (changed.length > 0) saves.push(changed);
            for (const c of changed) {
                const i = rows.findIndex((r) => r.keyHash === c.keyHash && r.stationId === c.stationId && r.height === c.height);
                if (i >= 0) rows[i] = { ...c };
            }
        },
    };
    return { store, rows, saves, fail: (what: typeof broken) => (broken = what) };
}

export interface JpsWorld {
    summary?: unknown[] | Error;
    districts?: Record<number, unknown | Error>;
    index?: unknown[] | Error;
    oneSignal?: Response | Error;
}

/**
 * A `fetch` that routes by URL: JPS summary, district data and station index, plus
 * OneSignal. Records every call. Mutate `world` between cycles to change the answers.
 */
export function routedFetch(world: JpsWorld) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const answer = (value: unknown) => {
        if (value instanceof Error) throw value;
        if (value instanceof Response) return value.clone();
        return Response.json(value);
    };
    const fetch: FetchLike = async (url, init) => {
        calls.push({ url, init });
        if (url.startsWith("https://api.onesignal.com")) return answer(world.oneSignal ?? new Response("{}"));
        if (url.endsWith("/StationRiverLevels")) return answer(world.index ?? []);
        if (url.includes("GetWLStationSummary")) return answer(world.summary ?? []);
        if (url.includes("GetWLAllStationData")) {
            const id = Number(url.split("/").pop());
            return answer(world.districts?.[id] ?? { stations: [] });
        }
        throw new Error(`unexpected fetch: ${url}`);
    };
    return {
        fetch,
        calls,
        jpsCalls: () => calls.filter((c) => !c.url.startsWith("https://api.onesignal.com")).map((c) => c.url),
        oneSignalCalls: () => calls.filter((c) => c.url.startsWith("https://api.onesignal.com")),
    };
}
