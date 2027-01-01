/**
 * The Notify Heights as the Publish Cycle uses them. Both publishers run the same SQL: the
 * Primary through its D1 binding, the Standby through the D1 REST API. `heights/store.ts`
 * is the other side, where people save them.
 */
import type { BelowClock } from "./belowClock";
import type { SqlDatabase } from "./ports";

export interface StoredHeight extends BelowClock {
    keyHash: string;
    stationId: string;
    /** OneSignal's push subscription id. */
    deviceId: string;
    /** Metres. */
    height: number;
    /** Whether the next Reading at or above the height should notify. */
    armed: boolean;
    /** When `armed` last became true, epoch ms. */
    armedAt?: number;
    notifiedAt?: number;
}

export interface HeightStore {
    /** Throws when the database cannot be read. */
    list(): Promise<StoredHeight[]>;
    /** Records where the repeat rule has got to. Never adds a height or changes one. */
    save(changed: StoredHeight[]): Promise<void>;
}

type Row = Record<string, string | number | null>;

const optional = (value: string | number | null) => (value === null ? undefined : Number(value));

export function heightStore(db: SqlDatabase): HeightStore {
    return {
        async list() {
            const [rows] = await db.batch([{
                sql: "SELECT key_hash, station_id, device_id, height, armed, armed_at, below_since, resumed_at, notified_at FROM notify_heights",
                params: [],
            }]);
            return (rows as Row[]).map((r) => ({
                keyHash: String(r.key_hash), stationId: String(r.station_id), deviceId: String(r.device_id),
                height: Number(r.height), armed: r.armed === 1, armedAt: optional(r.armed_at),
                belowSince: optional(r.below_since), resumedAt: optional(r.resumed_at), notifiedAt: optional(r.notified_at),
            }));
        },
        async save(changed) {
            if (changed.length === 0) return;
            await db.batch(changed.map((h) => ({
                // Matches on the height too: the person may have changed it during the cycle,
                // and what we worked out says nothing about the new one.
                sql: `UPDATE notify_heights SET armed = ?, armed_at = ?, below_since = ?, resumed_at = ?, notified_at = ?
                      WHERE key_hash = ? AND station_id = ? AND height = ?`,
                params: [
                    h.armed ? 1 : 0, h.armedAt ?? null, h.belowSince ?? null, h.resumedAt ?? null, h.notifiedAt ?? null,
                    h.keyHash, h.stationId, h.height,
                ],
            })));
        },
    };
}
