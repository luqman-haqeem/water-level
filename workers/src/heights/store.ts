/** Notify Heights in D1. Every query is limited to one key's rows. */

/**
 * The most Notify Heights one key can have. Each belongs to a Subscription, and a device
 * can have 6 of those (`MAX_SUBSCRIPTIONS` in src/services/notificationService.ts).
 */
export const MAX_HEIGHTS = 6;

export interface NotifyHeight {
    stationId: string;
    /** Metres. */
    height: number;
}

/** What the database knows a key by. The key is 32 random bytes, so a plain hash is enough. */
export async function hashKey(key: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function listHeights(db: D1Database, keyHash: string): Promise<NotifyHeight[]> {
    const { results } = await db
        .prepare("SELECT station_id AS stationId, height FROM notify_heights WHERE key_hash = ? ORDER BY created_at, station_id")
        .bind(keyHash)
        .all<NotifyHeight>();
    return results;
}

/**
 * Adds or changes one Notify Height. Returns whether it is armed
 * now, or null when the key already has `MAX_HEIGHTS` others.
 *
 * One statement, so two requests at once cannot both take the last place. Saving the same
 * height again leaves the repeat rule's columns alone: a retry must not bring back a
 * Notification that was already sent, or cancel one that is due. A new height starts over.
 */
export async function saveHeight(
    db: D1Database,
    row: NotifyHeight & { keyHash: string; deviceId: string; armed: boolean; now: number }
): Promise<{ armed: boolean } | null> {
    const saved = await db
        .prepare(
            `INSERT INTO notify_heights (key_hash, station_id, device_id, height, armed, armed_at, created_at)
             SELECT ?1, ?2, ?3, ?4, ?5, CASE WHEN ?5 = 1 THEN ?6 END, ?6
             WHERE (SELECT COUNT(*) FROM notify_heights WHERE key_hash = ?1 AND station_id <> ?2) < ?7
             ON CONFLICT (key_hash, station_id) DO UPDATE SET
                 device_id = excluded.device_id,
                 armed = CASE WHEN height = excluded.height THEN armed ELSE excluded.armed END,
                 armed_at = CASE WHEN height = excluded.height THEN armed_at ELSE excluded.armed_at END,
                 below_since = CASE WHEN height = excluded.height THEN below_since END,
                 resumed_at = CASE WHEN height = excluded.height THEN resumed_at END,
                 notified_at = CASE WHEN height = excluded.height THEN notified_at END,
                 height = excluded.height
             RETURNING armed`
        )
        .bind(row.keyHash, row.stationId, row.deviceId, row.height, row.armed ? 1 : 0, row.now, MAX_HEIGHTS)
        .first<{ armed: number }>();
    return saved && { armed: saved.armed === 1 };
}

export async function deleteHeight(db: D1Database, keyHash: string, stationId: string): Promise<void> {
    await db.prepare("DELETE FROM notify_heights WHERE key_hash = ? AND station_id = ?").bind(keyHash, stationId).run();
}

/** Points all of a key's Notify Heights at the device's current OneSignal id. */
export async function moveToDevice(db: D1Database, keyHash: string, deviceId: string): Promise<void> {
    await db
        .prepare("UPDATE notify_heights SET device_id = ?2 WHERE key_hash = ?1 AND device_id <> ?2")
        .bind(keyHash, deviceId)
        .run();
}
