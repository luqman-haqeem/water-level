import { describe, it, expect } from "vitest";
import type { SyncStateRow } from "../syncState";
import { shouldFetchCoordinates } from "../districtPlan";

// The cycle-level behaviour of districtPlan.ts (failed Districts keep their Stations,
// the coordinate index at most daily) is tested in publishCycle.node.test.ts.

const st = (o: Partial<SyncStateRow>) => o as SyncStateRow;
const T0 = Date.parse("2026-11-19T08:00:00.000Z");

describe("shouldFetchCoordinates", () => {
    it("fetches when nothing published has a pin", () => {
        expect(shouldFetchCoordinates(st({ coordinatesFetchedAt: new Date(T0).toISOString() }),
            [{ latitude: 0, longitude: 0 }] as never, T0)).toBe(true);
    });
});
