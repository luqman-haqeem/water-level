import OneSignal from "react-onesignal";
import { track } from "@/lib/analytics";
import { removeNotifyHeight } from "@/services/notifyHeightService";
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

/**
 * A Station tag's value: when this device subscribed, in epoch seconds. A Notification
 * compares it with when a nearby Station's went out, to tell who missed that one (#139).
 */
const tagValue = () => String(Math.floor(Date.now() / 1000));

/** Tags from before #139 hold "true". They stay valid. */
const isTagged = (value: string) => value === "true" || /^\d+$/.test(value);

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
        // Tags whose Subscriptions localStorage lost still use up the limit. Store them
        // again, so the person can see what to remove.
        const taggedIds = await untagUnsubscribed();
        if (taggedIds.filter((id) => id !== stationId).length >= MAX_SUBSCRIPTIONS) {
            const result = fail("limit-reached");
            storeMissingStations(taggedIds.filter(isJpsId));
            window.dispatchEvent(new Event("storage"));
            return result;
        }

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

        await OneSignal.User.addTag(`${TAG_PREFIX}${stationId}`, tagValue());
        forgetUnsubscribed(stationId);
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
    rememberUnsubscribed(stationId);
    // Not waited for: it never throws, and a failure is retried when the app next opens.
    void removeNotifyHeight(stationId);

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
        await untagUnsubscribed();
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
        .filter(([key, value]) => key.startsWith(TAG_PREFIX) && isTagged(value))
        .map(([key]) => key.slice(TAG_PREFIX.length));
}

const UNSUBSCRIBED_KEY = "unsubscribed_station_ids";

function rememberUnsubscribed(stationId: string): void {
    const ids = new Set([...readStoredList<string>(UNSUBSCRIBED_KEY), stationId]);
    localStorage.setItem(UNSUBSCRIBED_KEY, JSON.stringify([...ids]));
}

function forgetUnsubscribed(stationId: string): void {
    const ids = readStoredList<string>(UNSUBSCRIBED_KEY).filter((id) => id !== stationId);
    localStorage.setItem(UNSUBSCRIBED_KEY, JSON.stringify(ids));
}

/**
 * Untag Stations the person unsubscribed from that are still listed, and return the ids
 * that stay tagged. A removed tag can come back: OneSignal may have been blocked at the
 * time, another tab's SDK keeps its own list, and the SDK restores an older list when a
 * request ends. Without this it would take up a slot, or return as a Subscription.
 */
async function untagUnsubscribed(): Promise<string[]> {
    const taggedIds = await getTaggedStationIds();
    const stored = getSubscribedStationIds();
    const unsubscribed = readStoredList<string>(UNSUBSCRIBED_KEY).filter(
        (id) => !stored.includes(id)
    );
    for (const id of taggedIds.filter((id) => unsubscribed.includes(id))) {
        await OneSignal.User.removeTag(`${TAG_PREFIX}${id}`);
    }
    return taggedIds.filter((id) => !unsubscribed.includes(id));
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
        await OneSignal.User.addTag(`${TAG_PREFIX}${id}`, tagValue());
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

/** A Subscription the migration had to drop. */
export interface RemovedSubscription {
    id: string;
    name: string;
    /** How many published Stations have this name: none, or too many to choose from. */
    stationsWithName: number;
}

const REMOVED_KEY = "removed_subscriptions";
const MIGRATED_KEY = "migrated_subscription_ids";

function readStoredList<T>(key: string): T[] {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

/** Subscriptions the migration dropped and the person hasn't acknowledged yet. */
export function getRemovedSubscriptions(): RemovedSubscription[] {
    return readStoredList<RemovedSubscription>(REMOVED_KEY);
}

/** Call only once the person has dismissed the message about them. */
export function clearRemovedSubscriptions(): void {
    localStorage.removeItem(REMOVED_KEY);
}

/**
 * Move Subscriptions made before the cutover, which no Notification can reach, to the
 * JPS id of the one Station with the same name (#143). Those without exactly one match
 * are removed and kept in `getRemovedSubscriptions()` until the person has been told.
 *
 * Only removes tags: the caller adds the new ones afterwards, so a device near
 * OneSignal's tag limit has room for them. The old ids stay in localStorage until every
 * removal is requested, so an interrupted migration starts again next time.
 *
 * Changes no Subscription when the Snapshot can't be loaded.
 */
async function migrateOldSubscriptions(loadStations: LoadStations): Promise<void> {
    const oldTaggedIds = async () => (await getTaggedStationIds()).filter((id) => !isJpsId(id));
    // An id already migrated can still be tagged: OneSignal may not have applied the
    // removal, or another tab did the migration. It is not a lost Subscription.
    const findPendingIds = async () => {
        const migrated = readStoredList<string>(MIGRATED_KEY);
        const stored = getSubscribedStationIds().filter((id) => !isJpsId(id));
        const taggedOnly = (await oldTaggedIds()).filter((id) => !migrated.includes(id));
        return [...new Set([...stored, ...taggedOnly])];
    };

    if ((await findPendingIds()).length > 0) {
        // An empty list is no evidence that a Station is gone.
        const published = await loadStations();
        if (!published || published.length === 0) return;

        // Read again: the person or another tab may have changed them during the load.
        const pendingIds = await findPendingIds();
        storeMissingStations(pendingIds);
        for (const id of pendingIds) {
            await OneSignal.User.removeTag(`${TAG_PREFIX}${id}`);
        }
        moveStoredSubscriptions(published);
    }

    for (const id of await oldTaggedIds()) {
        await OneSignal.User.removeTag(`${TAG_PREFIX}${id}`);
    }
}

/** The localStorage half of the migration, in one step so no other code runs between. */
function moveStoredSubscriptions(
    published: Pick<PublishedStation, "id" | "station_name">[]
): void {
    const stations = getSubscribedStations();
    const kept = stations.filter((s) => isJpsId(s.id));
    const old = stations.filter((s) => !isJpsId(s.id));
    if (old.length === 0) return;

    const removed: RemovedSubscription[] = [];
    for (const entry of old) {
        const matches =
            entry.name === UNKNOWN_STATION_NAME
                ? []
                : published.filter((s) => s.station_name === entry.name);
        if (matches.length !== 1) {
            removed.push({ id: entry.id, name: entry.name, stationsWithName: matches.length });
        } else if (!kept.some((s) => s.id === matches[0].id)) {
            kept.push({ ...entry, id: matches[0].id });
        }
    }

    // The message goes first: if the app closes in between, it is written again.
    if (removed.length > 0) {
        const ids = new Set(removed.map((r) => r.id));
        const earlier = getRemovedSubscriptions().filter((r) => !ids.has(r.id));
        localStorage.setItem(REMOVED_KEY, JSON.stringify([...earlier, ...removed]));
    }
    const migrated = new Set([...readStoredList<string>(MIGRATED_KEY), ...old.map((s) => s.id)]);
    localStorage.setItem(MIGRATED_KEY, JSON.stringify([...migrated]));
    saveSubscribedStations(kept);
    // Browsers only send this to other tabs; bells already on screen here need it too.
    window.dispatchEvent(new Event("storage"));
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
 * - Subscriptions from before the cutover are first moved to JPS ids. Any that
 *   can't be moved yet are left alone below, so old ids aren't copied around.
 * - Tags present in OneSignal but not in localStorage are added to localStorage
 *   (with a fallback name since OneSignal tags don't store the station name).
 * - Entries in localStorage that have no corresponding OneSignal tag get their
 *   tags re-added to OneSignal, as far as the limit allows.
 *
 * Subscriptions that had to be removed are in `getRemovedSubscriptions()` afterwards.
 */
export async function reconcileTagsWithLocalStorage(
    loadStations: LoadStations
): Promise<void> {
    try {
        // First, so nothing below takes a leftover tag for a Subscription.
        await untagUnsubscribed();
        await migrateOldSubscriptions(loadStations);

        storeMissingStations((await getTaggedStationIds()).filter(isJpsId));
        await fillTagsToLimit();
    } catch (error) {
        console.warn(
            "[notificationService] Tag reconciliation failed:",
            error
        );
    }
}
