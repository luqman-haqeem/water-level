/**
 * Sending Notifications.
 *
 * Subscriptions live in OneSignal as `station_{id}` tags, not in any database we own, so
 * each Notification is a single POST with tag filters (`audience.ts`). The only state we
 * keep is what each Rise has already sent (`rises.ts`).
 */

import { audienceFor, type OneSignalFilter } from "./audience";
import {
    advanceRises,
    alreadySent,
    dueNotifications,
    nearbyNotifications,
    readRises,
    writeRises,
    type DueNotification,
} from "./rises";
import { describeRateOfRise, formatMetres, statusLevel, type PublishedStation, type Trends } from "./shared";
import type { FetchLike, StateStore } from "./ports";

/** Longest wait for one request: what was sent is only recorded once all have finished. */
const SEND_TIMEOUT_MS = 10_000;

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
        ...wording(args.due),
        // Attribution params read by trackAlertOpenFromUrl to fire `alert_opened`; keep
        // the names in sync with ALERT_URL_PARAMS in src/lib/analytics.ts.
        url: `${args.siteUrl}/stations/${station.id}?src=alert&level=${statusLevel(status)}&sent=${args.sentAt}`,
    };
}

function wording({ station, status, rateOfRise }: DueNotification) {
    const rose = rateOfRise && describeRateOfRise(rateOfRise);
    if (status === "Danger") {
        return {
            headings: { en: `Danger: ${station.station_name}` },
            contents: { en: `The river has reached Danger level. ${rose ? `${rose}. ` : ""}Act now.` },
        };
    }
    const toDanger = (station.danger_water_level ?? 0) - station.current_levels!.current_level;
    const now = toDanger > 0 ? `, now ${formatMetres(toDanger)} below Danger` : "";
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
 */
export async function sendNotifications(
    stations: PublishedStation[],
    trends: Trends,
    ports: NotifyPorts
): Promise<NotifyResult> {
    const { state, oneSignal, now } = ports;
    const due = dueNotifications(stations, trends, now());
    if (!oneSignal) {
        if (due.length > 0) console.warn(`OneSignal not configured; skipping ${due.length} Notification(s)`);
        return { sent: 0, skipped: due.length, recorded: true };
    }

    let stored;
    try {
        stored = await readRises(state);
    } catch (error) {
        console.error(`Notification state unreadable; ${due.length} Notification(s) not sent:`, error);
        return { sent: 0, skipped: due.length, recorded: true };
    }

    const rises = advanceRises(stored, stations, trends, now());
    let sent = 0;
    let skipped = 0;
    for (const notification of due) {
        const { station, status } = notification;
        const rise = rises[station.id];
        if (alreadySent(rise, status)) {
            skipped += 1;
            continue;
        }
        const audience = audienceFor(station.id, nearbyNotifications(notification, rises, stations, now()));
        const at = now();
        const payload = buildNotificationPayload({
            appId: oneSignal.appId, due: notification, filters: audience.filters, siteUrl: ports.siteUrl, sentAt: at,
        });
        if (!(await send(payload, `${status} Notification for ${station.station_name}`, oneSignal, ports.fetch))) continue;
        sent += 1;
        rises[station.id] = { ...rise, sent: { ...rise?.sent, [status]: { at, heldBackBy: audience.heldBackBy } } };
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
    return { sent, skipped, recorded };
}

/** Whether OneSignal accepted it. Failures are logged; the next published cycle tries again. */
async function send(payload: object, what: string, oneSignal: OneSignalConfig, fetch: FetchLike): Promise<boolean> {
    try {
        const response = await fetch("https://api.onesignal.com/notifications", {
            method: "POST",
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                Authorization: `Key ${oneSignal.restApiKey}`,
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        if (response.ok) return true;
        console.error(`OneSignal rejected the ${what}: ${response.status} ${await response.text()}`);
    } catch (error) {
        console.error(`Failed to send the ${what}:`, error);
    }
    return false;
}
