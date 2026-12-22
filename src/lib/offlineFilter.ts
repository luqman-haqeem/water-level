/**
 * Whether a Station gets past the "show offline" filter (ADR-0001, #110).
 *
 * Offline Stations are hidden by default, as the JPS site hides them, but a subscriber
 * always sees their own: a Station that stops reporting must not vanish from the
 * person watching it.
 */
export function passesOfflineFilter(
    station: { id: string | number; station_status: boolean },
    options: { showOffline: boolean; subscribedIds: readonly string[] }
): boolean {
    return (
        station.station_status ||
        options.showOffline ||
        options.subscribedIds.includes(String(station.id))
    );
}
