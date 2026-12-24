import OneSignal from "react-onesignal";
import { track } from "@/lib/analytics";
import type { PublishedStation } from "../../convex/lib/snapshotContract";

const STORAGE_KEY = "subscribed_stations";
const TAG_PREFIX = "station_";
/** Stored when a Subscription's Station name isn't known. Never a real Station's name. */
export const UNKNOWN_STATION_NAME = "Unknown Station";

/**
 * The most Subscriptions one device can have. OneSignal's Free plan allows 6 tags per
 * user and we use one per Subscription. It rejects a 7th without telling the SDK:
 * `addTag` doesn't throw and `getTags` still lists it, so we count what is stored (#141).
 */
export const MAX_SUBSCRIPTIONS = 6;

export interface SubscribedStation {
    id: string;
    name: string;
    /** Epoch ms when watched on this device. Absent for older entries. */
    subscribedAt?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Get the list of subscribed stations from localStorage.
 * Returns {id, name} tuples so the UI can display human-readable names.
 *
 * Handles legacy format (plain string[]) by migrating to the tuple format
 * with a fallback name of "Unknown Station".
 */
export function getSubscribedStations(): SubscribedStation[] {
    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (!stored) return [];
        const parsed = JSON.parse(stored);

        // Handle legacy format: plain string array
        if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "string") {
            const migrated: SubscribedStation[] = (parsed as string[]).map((id) => ({
                id,
                name: UNKNOWN_STATION_NAME,
            }));
            // Persist the migrated format
            localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
            return migrated;
        }

        return parsed as SubscribedStation[];
    } catch {
        return [];
    }
}

/**
 * Get just the IDs of subscribed stations (for internal use and backward compatibility).
 */
export function getSubscribedStationIds(): string[] {
    return getSubscribedStations().map((s) => s.id);
}

/**
 * Check if a specific station is subscribed.
 */
export function isSubscribedToStation(stationId: string): boolean {
    const stations = getSubscribedStations();
    return stations.some((s) => s.id === stationId);
}

/**
 * Whether subscribing to this Station would stay within `MAX_SUBSCRIPTIONS`. A Station
 * already stored adds nothing to the count, but is still refused on a device over the limit.
 */
export function hasRoomForSubscription(stationId: string): boolean {
    const others = getSubscribedStationIds().filter((id) => id !== stationId);
    return others.length < MAX_SUBSCRIPTIONS;
}

/**
 * Save the subscribed stations list to localStorage.
 */
export function saveSubscribedStations(stations: SubscribedStation[]): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stations));
}

export type SubscribeFailureReason = "denied" | "not-subscribed" | "unavailable" | "limit-reached";

export interface SubscribeResult {
    permissionGranted: boolean;
    /** Set when `permissionGranted` is false. */
    reason?: SubscribeFailureReason;
}

function removeStoredStation(stationId: string): void {
    saveSubscribedStations(
        getSubscribedStations().filter((s) => s.id !== stationId)
    );
}

/**
 * Subscribe to notifications for a specific station.
 * Updates localStorage immediately (optimistic) and calls OneSignal to add the tag.
 * On first subscribe, also opts in to push notifications if not already opted in.
 *
 * Success is only reported once a push subscription actually exists. Any
 * failure rolls localStorage back, so "My Stations" never gains a station
 * that cannot alert this device. Over the limit, nothing is changed or asked.
 *
 * @param stationId - The station's JPS id
 * @param stationName - Human-readable station name for display in the subscription dialog
 * @param district - District name, recorded on the `station_watched` event
 */
export async function subscribeToStation(
    stationId: string,
    stationName: string = UNKNOWN_STATION_NAME,
    district?: string
): Promise<SubscribeResult> {
    if (!hasRoomForSubscription(stationId)) {
        return { permissionGranted: false, reason: "limit-reached" };
    }

    // Update localStorage first (optimistic)
    const stations = getSubscribedStations();
    const alreadyStored = stations.some((s) => s.id === stationId);
    if (!alreadyStored) {
        stations.push({ id: stationId, name: stationName, subscribedAt: Date.now() });
        saveSubscribedStations(stations);
    }
    const fail = (reason: SubscribeFailureReason): SubscribeResult => {
        if (!alreadyStored) removeStoredStation(stationId);
        return { permissionGranted: false, reason };
    };

    const permissionBefore =
        typeof Notification !== "undefined" ? Notification.permission : undefined;
    const prompted = permissionBefore === "default";

    try {
        // Opt in to push if not already opted in
        if (!OneSignal.User.PushSubscription.optedIn) {
            if (prompted) track("permission_requested", { stationId });
            await OneSignal.User.PushSubscription.optIn();
        }

        if (typeof Notification !== "undefined" && Notification.permission === "denied") {
            if (prompted) track("permission_denied", { stationId, dismissed: false });
            return fail("denied");
        }

        // Prompt dismissed, or OneSignal could not register the device.
        if (!OneSignal.User.PushSubscription.optedIn) {
            if (prompted && Notification.permission === "default") {
                track("permission_denied", { stationId, dismissed: true });
            }
            return fail("not-subscribed");
        }
        if (prompted) track("permission_granted", { stationId });

        await OneSignal.User.addTag(`${TAG_PREFIX}${stationId}`, "true");
        if (!alreadyStored) track("station_watched", { stationId, district });
        return { permissionGranted: true };
    } catch (error) {
        // OneSignal not initialized or unavailable
        console.warn(
            "[notificationService] OneSignal operation failed:",
            error
        );
        return fail("unavailable");
    }
}

/**
 * Unsubscribe from notifications for a specific station.
 * Updates localStorage immediately (optimistic) and calls OneSignal to remove the tag.
 * On a device over the limit, the freed tag goes to a Subscription that has none.
 */
export async function unsubscribeFromStation(stationId: string): Promise<void> {
    // Update localStorage first (optimistic)
    const stations = getSubscribedStations();
    const entry = stations.find((s) => s.id === stationId);
    const filtered = stations.filter((s) => s.id !== stationId);
    saveSubscribedStations(filtered);

    if (entry) {
        track("station_unwatched", {
            stationId,
            daysWatched:
                entry.subscribedAt !== undefined
                    ? Math.floor((Date.now() - entry.subscribedAt) / DAY_MS)
                    : null,
        });
    }

    // Try to sync with OneSignal
    try {
        await OneSignal.User.removeTag(`${TAG_PREFIX}${stationId}`);
        if (stations.length > MAX_SUBSCRIPTIONS) {
            await fillTagsToLimit();
        }
    } catch (error) {
        // OneSignal not initialized or unavailable - localStorage is still updated
        console.warn(
            "[notificationService] OneSignal operation failed, localStorage updated:",
            error
        );
    }
}

/** The Stations in the current Snapshot, or null when it can't be loaded. */
export type LoadStations = () => Promise<Pick<PublishedStation, "id" | "station_name">[] | null>;

/** JPS ids are numeric. Before the 2026-11-20 cutover, Subscriptions used Convex ids. */
const isJpsId = (stationId: string) => /^\d+$/.test(stationId);

/** Ids of the Stations this device is tagged with in OneSignal. */
async function getTaggedStationIds(): Promise<string[]> {
    const tags = await OneSignal.User.getTags();
    return Object.entries(tags)
        .filter(([key, value]) => key.startsWith(TAG_PREFIX) && value === "true")
        .map(([key]) => key.slice(TAG_PREFIX.length));
}

/**
 * Tag the stored Subscriptions that aren't tagged yet, up to the limit, and untag any
 * beyond it. The SDK sends every tag with each change, so while it lists more than 6,
 * OneSignal rejects every change, removals included. The latest listed are untagged, as
 * they are the ones OneSignal rejected. The stored Subscriptions stay as they are.
 */
async function fillTagsToLimit(): Promise<void> {
    const taggedIds = await getTaggedStationIds();
    for (const id of taggedIds.slice(MAX_SUBSCRIPTIONS)) {
        await OneSignal.User.removeTag(`${TAG_PREFIX}${id}`);
    }
    const free = Math.max(0, MAX_SUBSCRIPTIONS - taggedIds.length);
    const missing = getSubscribedStationIds().filter((id) => isJpsId(id) && !taggedIds.includes(id));
    for (const id of missing.slice(0, free)) {
        await OneSignal.User.addTag(`${TAG_PREFIX}${id}`, "true");
    }
}

/** Store tagged ids that localStorage is missing. OneSignal doesn't keep their names. */
function storeMissingStations(stationIds: string[]): void {
    const stations = getSubscribedStations();
    const stored = new Set(stations.map((s) => s.id));
    const missing = stationIds.filter((id) => !stored.has(id));
    if (missing.length === 0) return;
    saveSubscribedStations([
        ...stations,
        ...missing.map((id) => ({ id, name: UNKNOWN_STATION_NAME })),
    ]);
}

/**
 * Move Subscriptions made before the cutover, which no Notification can reach, to the
 * JPS id of the one Station with the same name (#143). Those without exactly one match
 * are removed and returned in `removed`.
 *
 * Only removes tags: the caller adds the new ones afterwards, so a device near
 * OneSignal's tag limit has room for them. The old ids stay in localStorage until every
 * removal is requested, so an interrupted migration starts again next time.
 *
 * `done` is false when the Snapshot can't be loaded; nothing has changed then.
 */
async function migrateOldSubscriptions(
    loadStations: LoadStations
): Promise<{ done: boolean; removed: SubscribedStation[] }> {
    const findOldIds = async () =>
        [...new Set([...getSubscribedStationIds(), ...(await getTaggedStationIds())])].filter(
            (id) => !isJpsId(id)
        );

    if ((await findOldIds()).length === 0) return { done: true, removed: [] };

    // An empty list is no evidence that a Station is gone.
    const published = await loadStations();
    if (!published || published.length === 0) return { done: false, removed: [] };

    // Read again: the person may have changed their Subscriptions during the load.
    const oldIds = await findOldIds();
    storeMissingStations(oldIds);
    for (const id of oldIds) {
        await OneSignal.User.removeTag(`${TAG_PREFIX}${id}`);
    }

    const stations = getSubscribedStations();
    const kept = stations.filter((s) => isJpsId(s.id));
    const removed: SubscribedStation[] = [];
    for (const old of stations.filter((s) => !isJpsId(s.id))) {
        const matches =
            old.name === UNKNOWN_STATION_NAME
                ? []
                : published.filter((s) => s.station_name === old.name);
        if (matches.length !== 1) {
            removed.push(old);
        } else if (!kept.some((s) => s.id === matches[0].id)) {
            kept.push({ ...old, id: matches[0].id });
        }
    }
    saveSubscribedStations(kept);
    // Browsers only send this to other tabs; bells already on screen here need it too.
    window.dispatchEvent(new Event("storage"));
    return { done: true, removed };
}

/**
 * Reconcile OneSignal device tags with localStorage at startup.
 *
 * This addresses the drift problem: if OneSignal tags and localStorage become
 * out of sync (e.g., OneSignal init failed during a previous subscribe, or
 * browser data was cleared), this function pulls the current tags from
 * OneSignal and merges them with localStorage to produce a consistent state.
 *
 * Strategy:
 * - Subscriptions from before the cutover are first moved to JPS ids. If that
 *   can't be done yet, nothing is reconciled, so old ids aren't copied around.
 * - Tags present in OneSignal but not in localStorage are added to localStorage
 *   (with a fallback name since OneSignal tags don't store the station name).
 * - Entries in localStorage that have no corresponding OneSignal tag get their
 *   tags re-added to OneSignal, as far as the limit allows.
 *
 * @returns the Subscriptions that had to be removed, which the person must be told about
 */
export async function reconcileTagsWithLocalStorage(
    loadStations: LoadStations
): Promise<SubscribedStation[]> {
    let removed: SubscribedStation[] = [];
    try {
        const migration = await migrateOldSubscriptions(loadStations);
        if (!migration.done) return [];
        removed = migration.removed;

        // The SDK only queues removeTag, so an old tag may still be listed here.
        storeMissingStations((await getTaggedStationIds()).filter(isJpsId));
        await fillTagsToLimit();
    } catch (error) {
        console.warn(
            "[notificationService] Tag reconciliation failed:",
            error
        );
    }
    return removed;
}
