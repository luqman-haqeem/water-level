/**
 * Who a Notification goes to, as OneSignal filters over the `station_{id}` tags. There is
 * no recipient list of our own, so "was already told" has to be said in terms of tags.
 */
import type { NearbyNotification } from "./rises";

/** Most filter entries OneSignal takes in one request, `OR` operators included. */
export const MAX_FILTERS = 200;

/**
 * Someone who subscribed less than this before a Notification may have missed it: tags
 * take a moment to arrive, and the time in them comes from the device's own clock.
 */
export const SUBSCRIBED_MARGIN_MS = 5 * 60 * 1000;

/**
 * A `station_{id}` tag holds when the device subscribed, in epoch seconds, or "true" on
 * Subscriptions older than that. So match on the tag existing, never on its value.
 */
export type OneSignalFilter =
    | { field: "tag"; key: string; relation: "exists" | "not_exists" }
    | { field: "tag"; key: string; relation: ">"; value: string }
    | { operator: "OR" };

export interface Audience {
    filters: OneSignalFilter[];
    /** Ids of the Stations whose watchers are left out, to store with the sent message. */
    heldBackBy: string[];
}

/** Station id → whether the device watches it. Everything in one branch must hold. */
type Branch = ReadonlyMap<string, boolean>;

/**
 * Everyone watching the Station, except people a nearby Notification already reached.
 *
 * Watching a nearby Station is not enough to have been reached: its message may itself
 * have been held back by a third Station, too far from this one to speak for it. Such a
 * person has been told nothing about this stretch of river and must get this message. So
 * for each nearby Station the device either does not watch it, or watches one that held
 * its message back. OneSignal has no brackets, only branches joined by OR, hence the
 * multiplying out.
 *
 * Someone who subscribed to the nearby Station after its message went out has the tag but
 * was not reached, so each Station left out adds a branch that lets those people back in.
 *
 * Where that is not exact (longer chains), or takes too many filters, it errs towards
 * sending: a repeat is better than silence at Danger.
 */
export function audienceFor(stationId: string, nearby: NearbyNotification[]): Audience {
    let branches: Branch[] = [new Map([[stationId, true]])];
    const heldBackBy = new Set<string>();
    let lateSubscribers: OneSignalFilter[] = [];
    // Those that held nobody back first: they rule out the most branches.
    for (const other of [...nearby].sort((a, b) => a.heldBackBy.length - b.heldBackBy.length)) {
        const next = branches.flatMap((branch) => notReachedBy(other, branch));
        const late = [...lateSubscribers, ...subscribedAfter(stationId, other)];
        // Does not fit: its watchers may hear this one too. Try the rest.
        if (toFilters(next).length + late.length > MAX_FILTERS) continue;
        branches = next;
        lateSubscribers = late;
        heldBackBy.add(other.stationId);
    }
    return { filters: [...toFilters(branches), ...lateSubscribers], heldBackBy: [...heldBackBy] };
}

/** Splits a branch into the ways its devices can have missed the nearby Notification. */
function notReachedBy(other: NearbyNotification, branch: Branch): Branch[] {
    const missedAlready =
        branch.get(other.stationId) === false || other.heldBackBy.some((id) => branch.get(id) === true);
    if (missedAlready) return [branch];

    const split: Branch[] = other.heldBackBy
        .filter((id) => !branch.has(id))
        .map((id) => new Map([...branch, [id, true]]));
    if (!branch.has(other.stationId)) split.unshift(new Map([...branch, [other.stationId, false]]));
    return split;
}

/** A branch for devices that watch both Stations, but the other only since its message. */
function subscribedAfter(stationId: string, other: NearbyNotification): OneSignalFilter[] {
    const since = Math.floor((other.at - SUBSCRIBED_MARGIN_MS) / 1000);
    return [
        { operator: "OR" },
        { field: "tag", key: `station_${stationId}`, relation: "exists" },
        { field: "tag", key: `station_${other.stationId}`, relation: ">", value: String(since) },
    ];
}

function toFilters(branches: Branch[]): OneSignalFilter[] {
    return branches.flatMap((branch, i) => [
        ...(i > 0 ? [{ operator: "OR" as const }] : []),
        ...[...branch].map(([id, watched]): OneSignalFilter => ({
            field: "tag", key: `station_${id}`, relation: watched ? "exists" : "not_exists",
        })),
    ]);
}
