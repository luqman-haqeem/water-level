import type { PublishedStation } from "../../convex/lib/snapshotContract";

/** The Station's District, for showing, sorting and filtering. The contract allows none. */
export function districtName(station: Pick<PublishedStation, "districts">): string {
    return station.districts?.name ?? "Unknown";
}
