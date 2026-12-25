/**
 * Rises: which Notifications are due, and what has already been said about each one
 * (#139, ADR-0004). Pure rules plus the one KV row they are kept in; `notify.ts` sends.
 */
import {
    READING_STALE_AFTER_MS,
    calculateDistance,
    evaluateStation,
    rateOfRise,
    statusLevel,
    type PublishedStation,
    type RateOfRise,
    type TrendPoint,
    type Trends,
} from "./shared";
import type { StateStore } from "./ports";

const HOUR = 60 * 60 * 1000;

/** At Warning, a Station climbing at least this fast sends "get ready". A first try (ADR-0004). */
export const FAST_RISE_METRES_PER_HOUR = 0.5;
/** How long a Station must stay below Warning for its Rise to be over. */
export const RISE_OVER_AFTER_MS = 6 * HOUR;
/** The same at a Tidal Station, so that each high tide is not a new Rise. */
export const TIDAL_RISE_OVER_AFTER_MS = 24 * HOUR;
/**
 * How long after a Danger Notification the same Rise may send another, if the Station has
 * been below Danger in between. A Station that hovers at Warning, or returns to it every
 * high tide, never ends its Rise; without this a later flood peak would send nothing.
 */
export const DANGER_AGAIN_AFTER_MS = 24 * HOUR;
/** Stations this close share Notifications... */
export const SHARING_DISTANCE_KM = 10;
/** ...for this long. Some Stations sit at Danger for days and must not silence the rest. */
export const SHARING_WINDOW_MS = 6 * HOUR;

/**
 * Tidal Stations, by JPS id. Found by comparing each Station's Readings 12.5 h and 6 h
 * apart in History (2026-11-20 to 2026-12-23). Borderline and left out: Taman Sri Muda;
 * Kg. Perepat, Kapar.
 */
const TIDAL_STATION_IDS: ReadonlySet<string> = new Set([
    "157", "158", "216", "224", "250", "261", "262", "831", "833", "847", "877",
    "893", "1112", "1142", "1144", "1149", "1152", "1153", "1154", "1172", "1174", "1184",
]);

/** The two Statuses that notify: Warning says "get ready", Danger says "act now". */
export type NotifyingStatus = "Warning" | "Danger";

/** A Notification OneSignal accepted. */
export interface SentNotification {
    /** Epoch ms. */
    at: number;
    /** Ids of nearby Stations whose watchers were left out, having been told already. */
    heldBackBy: string[];
}

/** What has been sent for one Station's Rise, and how long it has been below Warning. */
export interface Rise {
    sent: Partial<Record<NotifyingStatus, SentNotification>>;
    /** Set once the Station has been below Danger since its Danger Notification. */
    leftDanger?: true;
    /** Reading time, epoch ms, moved later by any silence that must not count. */
    belowSince?: number;
    /** The Reading that ended the last such silence, so it is discounted only once. */
    resumedAt?: number;
}

/**
 * Rises by Station id. Only those that have sent something: a Rise nobody was told about
 * needs no memory, which keeps KV writes down.
 */
export type Rises = Record<string, Rise>;

/** One row for every Rise: sharing needs the neighbours' anyway, and it is one KV write. */
export const RISES_KEY = "notifRises";

/** Throws when the store cannot be read, so the caller can tell that from "none yet". */
export async function readRises(state: StateStore): Promise<Rises> {
    const raw = await state.get(RISES_KEY);
    if (raw === null) return {};
    try {
        return JSON.parse(raw) as Rises;
    } catch {
        // At worst repeats one Notification per Rise. Treating it as unreadable would
        // silence every Station until someone noticed.
        console.warn("Notification state unparseable, starting from none");
        return {};
    }
}

export async function writeRises(state: StateStore, rises: Rises): Promise<void> {
    await state.put(RISES_KEY, JSON.stringify(rises));
}

/** A Notification a Station's current Reading calls for, before looking at what was sent. */
export interface DueNotification {
    station: PublishedStation;
    status: NotifyingStatus;
    /** Always present at Warning; at Danger only when the Station is still climbing. */
    rateOfRise: RateOfRise | null;
}

/**
 * Danger first, so a Warning message in the same cycle is already held back by it.
 * Stale and Offline Stations are Unknown here, so they never notify: JPS keeps serving a
 * Station's last Reading after its telemetry dies.
 */
export function dueNotifications(stations: PublishedStation[], trends: Trends, now: number): DueNotification[] {
    const due: DueNotification[] = [];
    for (const station of stations) {
        const { status } = evaluateStation(station, now);
        if (status !== "Warning" && status !== "Danger") continue;
        const rate = confirmedRate(station, trends[station.id] ?? [], now);
        if (status === "Warning" && !(rate && isFast(rate))) continue;
        due.push({ station, status, rateOfRise: rate });
    }
    return due.sort((a, b) => statusLevel(b.status) - statusLevel(a.status));
}

/**
 * Null while Warning rests only on an unconfirmed 1 m jump: it may be a sensor glitch. If
 * the last confirmed Reading was at Warning already, the rise up to that one counts, or a
 * river climbing 1 m at every Reading would never say "get ready".
 */
function confirmedRate(station: PublishedStation, trend: TrendPoint[], now: number): RateOfRise | null {
    const rate = rateOfRise(station, trend, now);
    if (!rate || rate.measuredTo === Date.parse(station.current_levels!.updated_at)) return rate;
    const confirmed = trend.find((p) => p.timestamp === rate.measuredTo);
    return confirmed && isAtLeastWarning(confirmed.alertLevel) ? rate : null;
}

function isFast(rate: RateOfRise): boolean {
    return rate.metres / (rate.minutes / 60) >= FAST_RISE_METRES_PER_HOUR;
}

/**
 * Each message goes out once per Rise, and "get ready" never follows "act now". The one
 * exception is a return to Danger at least `DANGER_AGAIN_AFTER_MS` after the last message.
 */
export function alreadySent(rise: Rise | undefined, status: NotifyingStatus, now: number): boolean {
    const danger = rise?.sent.Danger;
    if (status === "Danger" && danger && rise.leftDanger && now - danger.at >= DANGER_AGAIN_AFTER_MS) return false;
    return Boolean(danger || rise?.sent[status]);
}

/** The Rise with this message recorded. */
export function withSent(rise: Rise | undefined, status: NotifyingStatus, sent: SentNotification): Rise {
    const next: Rise = { ...rise, sent: { ...rise?.sent, [status]: sent } };
    if (status === "Danger") delete next.leftDanger;
    return next;
}

/** Moves every Rise on to the Stations' current Readings, dropping those that are over. */
export function advanceRises(rises: Rises, stations: PublishedStation[], trends: Trends, now: number): Rises {
    const next = { ...rises };
    for (const station of stations) {
        const rise = rises[station.id];
        if (!rise) continue;
        const advanced = advanceRise(rise, station, trends[station.id] ?? [], now);
        if (advanced) next[station.id] = advanced;
        else delete next[station.id];
    }
    return next;
}

/** The Rise after the Station's current Reading, or null when it is over. */
function advanceRise(rise: Rise, station: PublishedStation, trend: TrendPoint[], now: number): Rise | null {
    // The reported Status, not the shown one: a Reading that arrives already Stale still
    // tells us when the Station spoke. It can pause or restart the clock, never end a Rise.
    const { reportedStatus, isStale, isOffline } = evaluateStation(station, now);
    const at = Date.parse(station.current_levels?.updated_at ?? "");
    if (isOffline || reportedStatus === "Unknown" || !Number.isFinite(at)) return rise;
    // What outlasts a restart of the clock.
    const kept: Rise = { sent: rise.sent };
    if (rise.leftDanger || (rise.sent.Danger && reportedStatus !== "Danger")) kept.leftDanger = true;
    if (isAtLeastWarning(statusLevel(reportedStatus))) return kept;

    const previous = trend.filter((p) => p.timestamp < at).sort((a, b) => b.timestamp - a.timestamp)[0];
    // No previous Reading means hours of silence (the Trend holds three), so start again.
    if (rise.belowSince === undefined || !previous || isAtLeastWarning(previous.alertLevel)) {
        return { ...kept, belowSince: at };
    }

    // A Reading speaks for the time until it is Stale. Silence after that does not count
    // as below Warning, but does not start the clock again either: gaps of 45 to 60
    // minutes are routine, and Rises would then hardly ever end.
    const silence = at - previous.timestamp - READING_STALE_AFTER_MS;
    const discount = silence > 0 && rise.belowSince < at && rise.resumedAt !== at;
    const next = discount ? { ...rise, belowSince: rise.belowSince + silence, resumedAt: at } : rise;

    const overAfter = TIDAL_STATION_IDS.has(station.id) ? TIDAL_RISE_OVER_AFTER_MS : RISE_OVER_AFTER_MS;
    return !isStale && at - next.belowSince! >= overAfter ? null : next;
}

function isAtLeastWarning(level: number): boolean {
    return level >= statusLevel("Warning");
}

/** A Notification already sent for a Station nearby. */
export interface NearbyNotification {
    stationId: string;
    /** Epoch ms. Only devices watching the Station by then can have received it. */
    at: number;
    heldBackBy: string[];
}

/** Notifications whose recipients need not hear this one: near, recent, and at least as serious. */
export function nearbyNotifications(
    due: DueNotification,
    rises: Rises,
    stations: PublishedStation[],
    now: number
): NearbyNotification[] {
    return stations.flatMap((other) => {
        const rise = rises[other.id];
        if (!rise || other.id === due.station.id || !isNear(due.station, other)) return [];
        return (["Warning", "Danger"] as const)
            .filter((status) => statusLevel(status) >= statusLevel(due.status))
            .flatMap((status) => rise.sent[status] ?? [])
            .filter((sent) => now - sent.at < SHARING_WINDOW_MS)
            .map((sent) => ({ stationId: other.id, at: sent.at, heldBackBy: sent.heldBackBy }));
    });
}

function isNear(a: PublishedStation, b: PublishedStation): boolean {
    // Published as 0 when unknown.
    const located = [a, b].every((s) => s.latitude && s.longitude);
    return located && calculateDistance(a, b) <= SHARING_DISTANCE_KM;
}
