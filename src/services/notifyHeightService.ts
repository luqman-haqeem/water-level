import OneSignal from "react-onesignal";
import type { HeightRefusal } from "../../convex/lib/notifyHeight";

/**
 * The person's Notify Heights (#81, ADR-0005), saved by wl-heights
 * (`workers/src/heights/index.ts`). The server's copy is the real one. What is stored here
 * is only what it has confirmed, so the app never shows a height that is not saved.
 */

/** Our only proof that the heights are ours. Made once, and never leaves except as the Bearer key. */
const KEY = "notify_height_key";
/** Heights the server has confirmed, by Station id. */
const SAVED = "notify_heights";
/** Ids of Stations whose height the server may still have, and must not. */
const TO_REMOVE = "notify_heights_to_remove";

const TIMEOUT_MS = 10_000;
/** How long to wait for OneSignal to give a newly subscribed device its id. */
const DEVICE_ID_WAIT_MS = 5_000;
const DEVICE_ID_POLL_MS = 250;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** `unavailable`: it could not be reached, or refused for a reason the person can do nothing about. */
export type SaveFailure = HeightRefusal | "limit-reached" | "unavailable";

export type SaveResult =
    | {
          ok: true;
          height: number;
          /** The river is there, or was lately: nothing is sent until it has stayed lower and climbs back. */
          mustDropFirst: boolean;
      }
    | { ok: false; reason: SaveFailure };

const SAVE_FAILURES: readonly string[] = [
    "no-danger-height", "not-below-danger", "too-low", "limit-reached",
] satisfies SaveFailure[];

const baseUrl = () => (import.meta.env.VITE_HEIGHTS_BASE_URL ?? "").replace(/\/+$/, "");

/** False where the app has no wl-heights to talk to, so nothing should be offered. */
export const notifyHeightsAvailable = (): boolean => baseUrl() !== "";

function read<T>(key: string, fallback: T): T {
    try {
        return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
    } catch {
        return fallback;
    }
}

const savedHeights = () => read<Record<string, number>>(SAVED, {});

function storeHeights(heights: Record<string, number>): void {
    localStorage.setItem(SAVED, JSON.stringify(heights));
    // Browsers only send this to other tabs; whatever is on screen here needs it too.
    window.dispatchEvent(new Event("storage"));
}

function storeHeight(stationId: string, height: number | null): void {
    const { [stationId]: before, ...others } = savedHeights();
    if (height === null && before === undefined) return;
    storeHeights(height === null ? others : { ...others, [stationId]: height });
}

const toRemove = () => read<string[]>(TO_REMOVE, []);

function setToRemove(stationId: string, owed: boolean): void {
    const others = toRemove().filter((id) => id !== stationId);
    localStorage.setItem(TO_REMOVE, JSON.stringify(owed ? [...others, stationId] : others));
}

/** The height saved for this Station in metres, or null. */
export function getNotifyHeight(stationId: string): number | null {
    return savedHeights()[stationId] ?? null;
}

/** 32 random bytes in base64url. Stored before its first use, so a lost reply loses nothing. */
function ensureKey(): string {
    const existing = localStorage.getItem(KEY);
    if (existing) return existing;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    localStorage.setItem(KEY, key);
    return key;
}

/** Throws when there is no reply. */
function request(method: string, path: string, body?: object): Promise<Response> {
    return fetch(`${baseUrl()}${path}`, {
        method,
        headers: { Authorization: `Bearer ${ensureKey()}`, ...(body && { "Content-Type": "application/json" }) },
        ...(body && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
}

/** One at a time, in the order asked, so a removal cannot overtake the save before it. */
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
}

/** This device's OneSignal id, or null. Until the server knows the device, it is a local placeholder. */
function currentDeviceId(): string | null {
    try {
        const id = OneSignal.User.PushSubscription.id;
        return id && UUID.test(id) ? id : null;
    } catch {
        return null; // OneSignal not initialised
    }
}

async function waitForDeviceId(): Promise<string | null> {
    for (let waited = 0; waited < DEVICE_ID_WAIT_MS; waited += DEVICE_ID_POLL_MS) {
        const id = currentDeviceId();
        if (id) return id;
        await new Promise((resolve) => setTimeout(resolve, DEVICE_ID_POLL_MS));
    }
    return currentDeviceId();
}

/** Whether the server no longer has it. Never throws. */
async function removeFromServer(stationId: string): Promise<boolean> {
    try {
        const response = await request("DELETE", `/heights/${stationId}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setToRemove(stationId, false);
        return true;
    } catch (error) {
        console.warn("[notifyHeightService] Removal failed; trying again when the app next opens:", error);
        return false;
    }
}

async function removeOwed(): Promise<void> {
    for (const id of toRemove()) await removeFromServer(id);
}

/** Throws when it cannot be read. */
async function readFromServer(): Promise<{ stationId: string; height: number }[]> {
    const response = await request("GET", "/heights");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return ((await response.json()) as { items: { stationId: string; height: number }[] }).items;
}

/** Saves a height in metres for a Station the person is subscribed to. Never throws. */
export async function saveNotifyHeight(stationId: string, height: number): Promise<SaveResult> {
    try {
        // Before queueing: a removal asked for meanwhile goes by whether there is a key.
        ensureKey();
    } catch {
        return { ok: false, reason: "unavailable" }; // storage is blocked or full
    }
    return inOrder(async (): Promise<SaveResult> => {
        try {
            const deviceId = await waitForDeviceId();
            if (!deviceId) return { ok: false, reason: "unavailable" };

            // These count towards the server's limit.
            await removeOwed();
            // If nothing is saved here now, nothing may be left behind by a lost reply either.
            setToRemove(stationId, getNotifyHeight(stationId) === null);
            const response = await request("PUT", `/heights/${stationId}`, { height, deviceId });
            const body = await response.json();
            if (!response.ok) {
                const reason = SAVE_FAILURES.includes(body.error) ? (body.error as SaveFailure) : "unavailable";
                return { ok: false, reason };
            }
            setToRemove(stationId, false);
            storeHeight(stationId, body.height);
            return { ok: true, height: body.height, mustDropFirst: body.mustDropFirst };
        } catch (error) {
            console.warn("[notifyHeightService] Save failed:", error);
            // The reply may be all that was lost, and the height on screen now wrong.
            if (getNotifyHeight(stationId) !== null) {
                await readFromServer()
                    .then((items) => storeHeight(stationId, items.find((i) => i.stationId === stationId)?.height ?? null))
                    .catch(() => {}); // checked again when the app next opens
            }
            return { ok: false, reason: "unavailable" };
        }
    });
}

/**
 * Removes a Station's height, if it can have one. Gone from the app at once. False when the
 * server could not be told: it may still notify until the app next opens. Never throws.
 */
export function removeNotifyHeight(stationId: string): Promise<boolean> {
    if (!notifyHeightsAvailable() || !localStorage.getItem(KEY)) return Promise.resolve(true);
    storeHeight(stationId, null);
    setToRemove(stationId, true);
    return inOrder(async () => {
        // Again: a save that was already on its way may have put it back.
        storeHeight(stationId, null);
        setToRemove(stationId, true);
        return removeFromServer(stationId);
    });
}

/**
 * For when the app opens: finishes removals that failed, points the heights at this
 * device's OneSignal id, which can change, and reads back what the server has. Heights
 * without a Subscription are removed. Never throws.
 */
export function syncNotifyHeights(subscribedIds: () => string[]): Promise<void> {
    if (!notifyHeightsAvailable() || !localStorage.getItem(KEY)) return Promise.resolve();
    return inOrder(async () => {
        try {
            await removeOwed();
            const deviceId = currentDeviceId();
            if (deviceId) await request("PUT", "/device", { deviceId });

            const items = await readFromServer();

            const subscribed = subscribedIds();
            for (const { stationId } of items.filter((i) => !subscribed.includes(i.stationId))) {
                setToRemove(stationId, true);
                await removeFromServer(stationId);
            }
            // Read last: the person may have removed one during the requests.
            const removed = toRemove();
            const kept = items.filter((i) => subscribed.includes(i.stationId) && !removed.includes(i.stationId));
            storeHeights(Object.fromEntries(kept.map((i) => [i.stationId, i.height])));
        } catch (error) {
            console.warn("[notifyHeightService] Could not check the saved heights:", error);
        }
    });
}
