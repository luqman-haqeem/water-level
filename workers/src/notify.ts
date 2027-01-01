/**
 * Sending Notifications.
 *
 * The official ones, that is: `notifyHeights.ts` sends those for people's own heights.
 *
 * Subscriptions live in OneSignal as `station_{id}` tags, not in any database we own, so
 * each Notification is a single POST with tag filters (`audience.ts`). The only state we
 * keep is what each Rise has already sent (`rises.ts`) and the Stations whose last send
 * failed.
 */

import { audienceFor, type OneSignalFilter } from "./audience";
import {
    advanceRises,
    alreadySent,
    dueNotifications,
    nearbyNotifications,
    readRises,
    withSent,
    writeRises,
    type DueNotification,
    type Rises,
} from "./rises";
import { describeRateOfRise, evaluateStation, formatMetres, statusLevel, type PublishedStation, type Trends } from "./shared";
import type { FetchLike, StateStore } from "./ports";

/** Longest wait for one OneSignal request, so a stalled send cannot hold up the rest. */
export const SEND_TIMEOUT_MS = 10_000;

/**
 * Ids of the Stations whose Notification was due but not sent, as a JSON array. A key of
 * its own rather than part of the Rises, which may be the very thing that cannot be read.
 */
export const UNSENT_KEY = "notif-unsent";
/** Outlives a Reading: once that is Stale there is nothing left to retry. */
export const UNSENT_TTL_SECONDS = 3600;

/** Credentials for the OneSignal REST API. */
export interface OneSignalConfig {
    appId: string;
    restApiKey: string;
}

export interface NotifyPorts {
    /** Holds the Rises. The same store the sync state lives in. */
    state: StateStore;
    fetch: FetchLike;
    /** Absent on a deployment without OneSignal secrets: Notifications are skipped. */
    oneSignal?: OneSignalConfig;
    siteUrl: string;
    now: () => number;
}

export interface NotifyResult {
    sent: number;
    /** Called for by a Reading, but already sent this Rise or not safe to send. */
    skipped: number;
    /** False when what was sent could not be recorded, so the next cycle may repeat it. */
    recorded: boolean;
    /** Ids of Stations that were due a Notification and did not get one: retry these. */
    unsent: string[];
    /** The Rises with everything sent so far, or null when they could not be read. */
    rises: Rises | null;
}

/** The Stations an earlier cycle could not notify. Throws when the store cannot be read. */
export async function readUnsent(state: StateStore): Promise<string[]> {
    const raw = await state.get(UNSENT_KEY);
    if (raw === null) return [];
    try {
        const ids: unknown = JSON.parse(raw);
        return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
    } catch {
        return [];
    }
}

export async function writeUnsent(state: StateStore, ids: string[]): Promise<void> {
    await state.put(UNSENT_KEY, JSON.stringify(ids), { ttlSeconds: UNSENT_TTL_SECONDS });
}

function buildNotificationPayload(args: {
    appId: string;
    due: DueNotification;
    filters: OneSignalFilter[];
    siteUrl: string;
    /** Send time in epoch ms, carried in the URL so the app can report time-to-open. */
    sentAt: number;
}) {
    const { station, status } = args.due;
    return {
        app_id: args.appId,
        filters: args.filters,
        ...wording(args.due, args.sentAt),
        // Attribution params read by trackAlertOpenFromUrl to fire `alert_opened`; keep
        // the names in sync with ALERT_URL_PARAMS in src/lib/analytics.ts.
        url: `${args.siteUrl}/stations/${station.id}?src=alert&level=${statusLevel(status)}&sent=${args.sentAt}`,
    };
}

function wording({ station, status, rateOfRise }: DueNotification, at: number) {
    const rose = rateOfRise && describeRateOfRise(rateOfRise);
    if (status === "Danger") {
        return {
            headings: { en: `Danger: ${station.station_name}` },
            contents: { en: `The river has reached Danger level. ${rose ? `${rose}. ` : ""}Act now.` },
        };
    }
    const { thresholdDistance: distance } = evaluateStation(station, at);
    const toDanger = distance.kind === "below" && distance.threshold === "Danger" ? distance.metres : null;
    const now = toDanger === null ? "" : `, now ${formatMetres(toDanger)} below Danger`;
    return {
        headings: { en: `River rising fast: ${station.station_name}` },
        contents: { en: `${rose}${now}. Get ready to move.` },
    };
}

/**
 * Sends what the Stations' current Readings call for and their Rises have not sent yet.
 *
 * One at a time, because each message leaves out people an earlier one reached. A message
 * is remembered only after OneSignal accepts it, so a failed send silences nobody. Rises
 * that cannot be read send nothing: sending blind would repeat everything every cycle for
 * as long as the store is down.
 *
 * `only` limits a retry to those Station ids. `stations` is still all of them, because
 * nearby ones decide who is left out.
 */
export async function sendNotifications(
    stations: PublishedStation[],
    trends: Trends,
    ports: NotifyPorts,
    only?: string[]
): Promise<NotifyResult> {
    const { state, oneSignal, now } = ports;
    const due = dueNotifications(stations, trends, now()).filter((d) => !only || only.includes(d.station.id));
    if (!oneSignal) {
        if (due.length > 0) console.warn(`OneSignal not configured; skipping ${due.length} Notification(s)`);
        return { sent: 0, skipped: due.length, recorded: true, unsent: [], rises: null };
    }

    let stored;
    try {
        stored = await readRises(state);
    } catch (error) {
        console.error(`Notification state unreadable; ${due.length} Notification(s) not sent:`, error);
        return { sent: 0, skipped: due.length, recorded: true, unsent: due.map((d) => d.station.id), rises: null };
    }

    const rises = advanceRises(stored, stations, trends, now());
    let sent = 0;
    let skipped = 0;
    const unsent: string[] = [];
    for (const notification of due) {
        const { station, status } = notification;
        const rise = rises[station.id];
        if (alreadySent(rise, status, now())) {
            skipped += 1;
            continue;
        }
        const audience = audienceFor(station.id, nearbyNotifications(notification, rises, stations, now()));
        const at = now();
        const payload = buildNotificationPayload({
            appId: oneSignal.appId, due: notification, filters: audience.filters, siteUrl: ports.siteUrl, sentAt: at,
        });
        if (!(await postNotification(payload, `${status} Notification for ${station.station_name}`, oneSignal, ports.fetch))) {
            unsent.push(station.id);
            continue;
        }
        sent += 1;
        rises[station.id] = withSent(rise, status, { at, heldBackBy: audience.heldBackBy });
    }

    // One write for the whole cycle, and only when something changed: KV allows 1,000 a day.
    let recorded = true;
    if (JSON.stringify(rises) !== JSON.stringify(stored)) {
        try {
            await writeRises(state, rises);
        } catch (error) {
            console.error("Notification state write failed; the next cycle may repeat a Notification:", error);
            recorded = false;
        }
    }
    return { sent, skipped, recorded, unsent, rises };
}

/** Whether OneSignal accepted it. Failures are logged; the next cycle tries again. */
export async function postNotification(
    payload: object, what: string, oneSignal: OneSignalConfig, fetch: FetchLike
): Promise<boolean> {
    // Covers the body read too. A send that times out may still have gone through, so its
    // retry can repeat a Notification; missing a Danger one is worse.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
    try {
        const response = await fetch("https://api.onesignal.com/notifications", {
            method: "POST",
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                Authorization: `Key ${oneSignal.restApiKey}`,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
        });
        // Includes a send that matched nobody, which OneSignal answers with 200 and an empty
        // id: everyone watching was told already, so there is nothing to retry.
        if (response.ok) return true;
        console.error(`OneSignal rejected the ${what}: ${response.status} ${await response.text()}`);
    } catch (error) {
        console.error(`Failed to send the ${what}:`, error);
    } finally {
        clearTimeout(timer);
    }
    return false;
}
