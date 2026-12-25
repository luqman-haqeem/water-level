/**
 * Who a Notification goes to, as OneSignal filters over the `station_{id}` tags. There is
 * no recipient list of our own, so "was already told" has to be said in terms of tags.
 */
import type { NearbyNotification } from "./rises";

/** Most filter entries OneSignal takes in one request, `OR` operators included. */
export const MAX_FILTERS = 200;

export type OneSignalFilter =
    | { field: "tag"; key: string; relation: "="; value: "true" }
    | { field: "tag"; key: string; relation: "not_exists" }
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
 * Where that is not exact (longer chains), or takes too many filters, it errs towards
 * sending: a repeat is better than silence at Danger.
 */
export function audienceFor(stationId: string, nearby: NearbyNotification[]): Audience {
    let branches: Branch[] = [new Map([[stationId, true]])];
    // Those that held nobody back first: they rule out the most branches.
    for (const other of [...nearby].sort((a, b) => a.heldBackBy.length - b.heldBackBy.length)) {
        branches = branches.flatMap((branch) => notReachedBy(other, branch));
        if (toFilters(branches).length > MAX_FILTERS) {
            // Leave out only watchers of Stations whose message surely reached them.
            return audienceFor(stationId, nearby.filter((n) => n.heldBackBy.length === 0));
        }
    }
    return { filters: toFilters(branches), heldBackBy: [...new Set(nearby.map((n) => n.stationId))] };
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

function toFilters(branches: Branch[]): OneSignalFilter[] {
    return branches.flatMap((branch, i) => [
        ...(i > 0 ? [{ operator: "OR" as const }] : []),
        ...[...branch].map(([id, watched]): OneSignalFilter =>
            watched
                ? { field: "tag", key: `station_${id}`, relation: "=", value: "true" }
                : { field: "tag", key: `station_${id}`, relation: "not_exists" }
        ),
    ]);
}
