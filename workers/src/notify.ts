/**
 * Danger notifications.
 *
 * Subscriber state lives in OneSignal as `station_{id}` tags, not in any database we
 * own, so this is a single POST with a tag filter — there is no recipient list to
 * migrate. The only state we keep is the per-station cooldown.
 */

import { evaluateStation, type PublishedStation } from "./shared";
import type { FetchLike, StateStore } from "./ports";

export const COOLDOWN_SECONDS = 3600;

export type NotifiableStation = Pick<PublishedStation, "id" | "station_name" | "station_status" | "current_levels">;

export function buildNotificationPayload(args: {
    appId: string;
    stationId: string;
    stationName: string;
    siteUrl: string;
    /** Send time in epoch ms, carried in the URL so the app can report time-to-open. */
    sentAt: number;
}) {
    return {
        app_id: args.appId,
        // One tag, no OR over merged duplicate ids as the Convex sender had: those were
        // Convex document ids, Stations are now keyed on the JPS id (one entry per JPS
        // station, so no duplicates). Devices subscribed before the cutover may still carry
        // the old tags, which match nothing here; the app moves them to JPS ids the next
        // time it is opened (#143).
        filters: [
            { field: "tag" as const, key: `station_${args.stationId}`, value: "true", relation: "=" as const },
        ],
        headings: { en: "Danger Level Alert" },
        contents: { en: `${args.stationName} has reached Danger level. Check the app for details.` },
        // Attribution params read by trackAlertOpenFromUrl to fire `alert_opened`; keep
        // the names in sync with ALERT_URL_PARAMS in src/lib/analytics.ts. Only Danger
        // (3) ever sends a Notification.
        url: `${args.siteUrl}/stations/${args.stationId}?src=alert&level=3&sent=${args.sentAt}`,
    };
}

/**
 * Stations the Station rules say can notify: shown Status Danger, so neither Stale nor
 * Offline.
 *
 * The Stale guard matters more than it looks: JPS keeps serving a station's last
 * reading after its telemetry dies, so without it a gauge that flatlined above the
 * danger threshold would re-alert every hour, forever, and teach people to ignore the
 * alerts that matter. The Offline guard keeps a Station JPS has stopped vouching for
 * silent (ADR-0001).
 */
export function stationsToNotify<S extends NotifiableStation>(stations: S[], now: number): S[] {
    return stations.filter((s) => evaluateStation(s, now).canNotify);
}

const cooldownKey = (stationId: string) => `notif:${stationId}`;

/** Credentials for the OneSignal REST API. */
export interface OneSignalConfig {
    appId: string;
    restApiKey: string;
}

export interface NotifyPorts {
    /** Holds the `notif:{id}` cooldowns. The same store the sync state lives in. */
    state: StateStore;
    fetch: FetchLike;
    /** Absent on a deployment without OneSignal secrets: Notifications are skipped. */
    oneSignal?: OneSignalConfig;
    siteUrl: string;
    now: () => number;
}

/**
 * Sends danger alerts, one station at a time, respecting a one-hour per-station
 * cooldown.
 *
 * The cooldown is a key with a TTL rather than a logged timestamp we compare
 * against: expiry is the storage's job, so the window cannot drift or be mis-compared,
 * and nothing accumulates that later needs pruning.
 *
 * The key is written only after OneSignal accepts the request — a failed send must not
 * silence the station for an hour. A cooldown that cannot be read counts as running:
 * sending blind would re-send every cycle for as long as the store is down.
 */
export async function notifyDangerStations(
    stations: NotifiableStation[],
    ports: NotifyPorts
): Promise<{ sent: number; skipped: number }> {
    const { state, oneSignal, now } = ports;
    if (!oneSignal) {
        if (stations.length > 0) {
            console.warn("OneSignal not configured; skipping danger notifications");
        }
        return { sent: 0, skipped: stations.length };
    }

    let sent = 0;
    let skipped = 0;

    for (const station of stationsToNotify(stations, now())) {
        const key = cooldownKey(station.id);
        try {
            if ((await state.get(key)) !== null) {
                skipped += 1;
                continue;
            }
        } catch (error) {
            console.error(`Cooldown for ${station.station_name} unreadable; not sending:`, error);
            skipped += 1;
            continue;
        }

        try {
            const response = await ports.fetch("https://api.onesignal.com/notifications", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json; charset=utf-8",
                    Authorization: `Key ${oneSignal.restApiKey}`,
                },
                body: JSON.stringify(
                    buildNotificationPayload({
                        appId: oneSignal.appId,
                        stationId: station.id,
                        stationName: station.station_name,
                        siteUrl: ports.siteUrl,
                        sentAt: now(),
                    })
                ),
            });

            if (!response.ok) {
                console.error(
                    `OneSignal rejected the alert for ${station.station_name}: ${response.status} ${await response.text()}`
                );
                continue;
            }

        } catch (error) {
            console.error(`Failed to send the Danger Notification for ${station.station_name}:`, error);
            continue;
        }

        sent += 1;
        try {
            await state.put(key, "1", { ttlSeconds: COOLDOWN_SECONDS });
        } catch (error) {
            // Sent, but the cooldown did not stick: the next cycle may send it again.
            console.error(`Cooldown write failed for ${station.station_name}:`, error);
        }
    }

    return { sent, skipped };
}
