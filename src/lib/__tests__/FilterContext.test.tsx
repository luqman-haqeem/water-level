import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { FilterProvider, useFilter } from "@/lib/FilterContext";

const KEY = "water-level-advanced-filters";

function open(saved?: unknown) {
    if (saved !== undefined) localStorage.setItem(KEY, typeof saved === "string" ? saved : JSON.stringify(saved));
    return renderHook(() => useFilter(), { wrapper: FilterProvider }).result;
}

// What every visitor before #116 has saved without touching a filter.
const OLD_DEFAULTS = {
    districts: [],
    alertLevels: [],
    sortBy: "nearest",
    sortOrder: "asc",
    showCameraOnly: false,
    showOfflineStations: false,
    waterLevelRange: { min: 0, max: null },
};

describe("saved filters", () => {
    beforeEach(() => localStorage.clear());

    it("turns the old default minimum of 0 into no minimum, and saves it back", () => {
        const filter = open(OLD_DEFAULTS);
        expect(filter.current.advancedFilters.waterLevelRange).toEqual({ min: null, max: null });
        expect(filter.current.activeAdvancedFilterCount).toBe(0);
        expect(JSON.parse(localStorage.getItem(KEY)!).waterLevelRange.min).toBeNull();
    });

    it("keeps a real range", () => {
        const filter = open({ ...OLD_DEFAULTS, waterLevelRange: { min: 1.5, max: 4 } });
        expect(filter.current.advancedFilters.waterLevelRange).toEqual({ min: 1.5, max: 4 });
    });

    it("turns numeric Status strings into names and drops what it does not recognise", () => {
        const filter = open({ ...OLD_DEFAULTS, alertLevels: ["-1", "0", "1", "2", "3", "7", "constructor", null] });
        expect(filter.current.advancedFilters.alertLevels).toEqual(["Unknown", "Normal", "Alert", "Warning", "Danger"]);
    });

    it("keeps Status names and every other filter as saved", () => {
        const saved = {
            districts: ["Klang"],
            alertLevels: ["Danger", "Unknown"],
            sortBy: "waterLevel",
            sortOrder: "desc",
            showCameraOnly: true,
            showOfflineStations: true,
            waterLevelRange: { min: null, max: 3 },
        };
        expect(open(saved).current.advancedFilters).toEqual(saved);
    });

    it.each([["nothing", undefined], ["broken JSON", "{"], ["null", "null"], ["malformed fields", { districts: null, alertLevels: "3", waterLevelRange: null }]])(
        "starts from the defaults with %s saved",
        (_name, saved) => {
            const filter = open(saved);
            expect(filter.current.advancedFilters).toEqual({ ...OLD_DEFAULTS, waterLevelRange: { min: null, max: null } });
        }
    );
});

describe("active filters", () => {
    beforeEach(() => localStorage.clear());

    it("counts a minimum of 0 as active, and Reset clears it", () => {
        const filter = open();
        expect(filter.current.hasActiveAdvancedFilters).toBe(false);

        act(() => filter.current.updateAdvancedFilters({ waterLevelRange: { min: 0, max: null }, alertLevels: ["Danger"] }));
        expect(filter.current.hasActiveAdvancedFilters).toBe(true);
        expect(filter.current.activeAdvancedFilterCount).toBe(2);

        act(() => filter.current.clearAdvancedFilters());
        expect(filter.current.hasActiveAdvancedFilters).toBe(false);
        expect(filter.current.activeAdvancedFilterCount).toBe(0);
        expect(filter.current.advancedFilters.waterLevelRange.min).toBeNull();
    });
});
