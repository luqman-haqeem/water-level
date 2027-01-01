/**
 * Notifications for people's own Notify Heights (#81, ADR-0005). They only add to the
 * official ones: this runs after those are sent, and nothing here can stop them.
 */
import { advanceBelowClock } from "./belowClock";
import type { HeightStore, StoredHeight } from "./heightStore";
import { postNotification, type NotifyPorts } from "./notify";
import { overAfter, type Rises } from "./rises";
import {
    describeRateOfRise,
    evaluateStation,
    formatMetres,
    lastConfirmedReading,
    rateOfRise,
    type PublishedStation,
    type TrendPoint,
    type Trends,
} from "./shared";

/** Set while a Notification is owed, so that cycles with no new Readings try again. */
export const HEIGHTS_RETRY_KEY = "heights-retry";

/** What the official Notifications have said by now. */
export interface OfficialState {
    /** Null when it could not be read. */
    rises: Rises | null;
    /** Ids of Stations whose Notification is still to be sent. */
    unsent: string[];
}

export interface HeightsResult {
    /** Messages sent. Each goes to everyone it is due for at one Station. */
    sent: number;
    /** Whether something is still owed. */
    retry: boolean;
    /** False when the database could not be updated. */
    recorded: boolean;
}

/** `told`: the Danger Notification has already said more than this height would. */
type Step = "send" | "told" | "wait" | { next: StoredHeight };

/**
 * What a Station's current Reading means for one Notify Height.
 *
 * It notifies once when the river reaches it, then is armed again after the river has
 * stayed below it for as long as it takes a Rise to end.
 */
function step(
    height: StoredHeight, station: PublishedStation, trend: TrendPoint[], official: OfficialState, now: number
): Step {
    const { status, isStale, isOffline } = evaluateStation(station, now);
    const at = Date.parse(station.current_levels?.updated_at ?? "");
    if (!station.current_levels || isOffline || !Number.isFinite(at)) return "wait";
    // JPS moved Danger down to it: the Danger Notification covers it now.
    if (station.danger_water_level !== null && height.height >= station.danger_water_level) return "wait";

    if (station.current_levels.current_level >= height.height) {
        if (!height.armed) return { next: { ...height, belowSince: undefined, resumedAt: undefined } };
        if (isStale) return "wait";
        const danger = official.rises?.[station.id]?.sent.Danger;
        // One that left out people told about a nearby Station did not reach everyone, and we
        // cannot tell who. Some then hear twice, which is better than not at all.
        const reachedAll = danger?.heldBackBy.length === 0;
        if (danger && reachedAll && danger.at >= (height.armedAt ?? 0) && now - danger.at < overAfter(station.id)) return "told";
        // Danger is still to be sent, and will cover this.
        if (status === "Danger" && (!official.rises || official.unsent.includes(station.id))) return "wait";
        // A jump of 1 m or more may be a sensor glitch, so the next Reading has to confirm it.
        const confirmed = lastConfirmedReading(station, trend);
        return confirmed !== null && confirmed.currentLevel >= height.height ? "send" : "wait";
    }

    if (height.armed) return "wait";
    const clock = advanceBelowClock(height, at, trend, (p) => p.currentLevel < height.height);
    if (!isStale && at - clock.belowSince >= overAfter(station.id)) {
        return { next: { ...height, armed: true, armedAt: now, belowSince: undefined, resumedAt: undefined } };
    }
    return { next: { ...height, belowSince: clock.belowSince, resumedAt: clock.resumedAt } };
}

function message(station: PublishedStation, trend: TrendPoint[], now: number) {
    const { thresholdDistance: distance } = evaluateStation(station, now);
    const danger = station.danger_water_level;
    const where =
        danger === null ? "reached your height"
        : distance.kind === "atOrAboveDanger" ? "at or above Danger"
        : `${formatMetres(danger - station.current_levels!.current_level)} below Danger`;
    const rate = rateOfRise(station, trend, now);
    return {
        headings: { en: `${station.station_name}: ${where}` },
        contents: {
            en:
                "The river has reached the height you set. " +
                (rate ? `${describeRateOfRise(rate)}. ` : "") +
                "Check your road and decide if you need to move.",
        },
    };
}

/**
 * Sends every Notify Height the current Readings have reached, one message per Station.
 *
 * Each is recorded as sent before it is, and put back if the send fails. The other way
 * round, a database that can be read but not written would repeat it every cycle.
 */
export async function sendHeightNotifications(
    stations: PublishedStation[], trends: Trends, official: OfficialState, store: HeightStore, ports: NotifyPorts
): Promise<HeightsResult> {
    const { oneSignal, now } = ports;
    if (!oneSignal) return { sent: 0, retry: false, recorded: true };

    let heights: StoredHeight[];
    try {
        heights = await store.list();
    } catch (error) {
        console.error("Notify Heights unreadable; none sent this cycle:", error);
        return { sent: 0, retry: true, recorded: true };
    }

    const byId = new Map(stations.map((s) => [s.id, s]));
    const changed: StoredHeight[] = [];
    const due = new Map<string, StoredHeight[]>();
    for (const height of heights) {
        const station = byId.get(height.stationId);
        if (!station) continue;
        const result = step(height, station, trends[station.id] ?? [], official, now());
        if (result === "send") due.set(station.id, [...(due.get(station.id) ?? []), height]);
        else if (result === "told") changed.push(disarmed(height));
        else if (result !== "wait" && differs(result.next, height)) changed.push(result.next);
    }

    const at = now();
    for (const group of due.values()) changed.push(...group.map((h) => ({ ...disarmed(h), notifiedAt: at })));
    try {
        await store.save(changed);
    } catch (error) {
        console.error(`Notify Heights not updated; ${due.size} message(s) held back:`, error);
        return { sent: 0, retry: due.size > 0, recorded: false };
    }

    let sent = 0;
    const unsent: StoredHeight[] = [];
    for (const [stationId, group] of due) {
        const station = byId.get(stationId)!;
        const payload = {
            app_id: oneSignal.appId,
            include_subscription_ids: [...new Set(group.map((h) => h.deviceId))],
            ...message(station, trends[stationId] ?? [], at),
            // Not "alert": opens of these are counted apart from the official ones.
            url: `${ports.siteUrl}/stations/${stationId}?src=height&sent=${at}`,
        };
        if (await postNotification(payload, `Notify Height message for ${station.station_name}`, oneSignal, ports.fetch)) {
            sent += 1;
        } else {
            unsent.push(...group);
        }
    }

    try {
        await store.save(unsent);
        return { sent, retry: unsent.length > 0, recorded: true };
    } catch (error) {
        console.error(`${unsent.length} unsent Notify Height(s) could not be put back, so they are lost:`, error);
        return { sent, retry: false, recorded: false };
    }
}

const disarmed = (height: StoredHeight): StoredHeight => ({
    ...height, armed: false, belowSince: undefined, resumedAt: undefined,
});

const differs = (a: StoredHeight, b: StoredHeight) =>
    a.armed !== b.armed || a.belowSince !== b.belowSince || a.resumedAt !== b.resumedAt;
