import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    vi.stubEnv("VITE_SNAPSHOT_BASE_URL", "https://cdn.test");
});

import { LocationProvider } from "@/hooks/useLocation";
import { resetSnapshotStoresForTests } from "@/hooks/useSnapshot";
import { FilterProvider, type FilterOptions } from "@/lib/FilterContext";
import type { TrendPoint } from "../../../../convex/lib/snapshotContract";
import { StationsRoute } from "../index";
import { StationDetailRoute } from "../$id";

const getCurrentPosition = vi.fn();
/** The published Trends; empty unless a test sets it. */
let trends: Record<string, Pick<TrendPoint, "timestamp" | "currentLevel">[]> = {};

function station(id: string, station_name: string, latitude: number, alert_level = "0", overrides = {}) {
    return {
        id, station_name, latitude, longitude: 101.5, districts: { name: "Klang" }, cameras: null, station_status: true,
        normal_water_level: 1, alert_water_level: 2, warning_water_level: 3, danger_water_level: 4,
        current_levels: { current_level: 1, updated_at: new Date().toISOString(), alert_level },
        ...overrides,
    };
}

// By name: Ampang, Bangi, Cheras. From latitude 3.0: Cheras, Ampang, Bangi.
// Bangi is at Danger, so the list page pins it; prev/next must still include it.
const STATIONS = [
    station("s-bangi", "Bangi", 3.3, "3"),
    station("s-cheras", "Cheras", 3.1),
    station("s-ampang", "Ampang", 3.2),
    station("s-dengkil", "Dengkil", 3.05, "3", { station_status: false }),
    station("s-empty", "Empang", 0, "-1", { current_levels: null, longitude: 0 }),
];

function open(path: string, filters: Partial<FilterOptions> = {}) {
    localStorage.setItem("water-level-advanced-filters", JSON.stringify(filters));
    const root = createRootRoute({
        component: () => (
            <LocationProvider>
                <FilterProvider><Outlet /></FilterProvider>
            </LocationProvider>
        ),
    });
    const routeTree = root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/stations", component: StationsRoute }),
        createRoute({ getParentRoute: () => root, path: "/stations/$id", component: StationDetailRoute }),
    ]);
    const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
    render(<RouterProvider router={router as never} />);
    return userEvent.setup();
}

function setPermission(state: PermissionState) {
    Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state }) }, configurable: true });
}

const detailOf = (name: string) => screen.findByRole("heading", { level: 1, name });

beforeEach(() => {
    resetSnapshotStoresForTests();
    localStorage.clear();
    trends = {};
    window.scrollTo = vi.fn() as never;
    getCurrentPosition.mockReset().mockImplementation((resolve) => resolve({ coords: { latitude: 3.0, longitude: 101.5 } }));
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition }, configurable: true });
    setPermission("prompt");
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
        new Response(JSON.stringify({
            generatedAt: new Date().toISOString(),
            items: url.includes("stations") ? STATIONS : url.includes("trends") ? trends : [],
        }))
    ));
});

afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as { permissions?: unknown }).permissions;
    delete (navigator as { geolocation?: unknown }).geolocation;
});

describe("prev/next on the detail page", () => {
    it("follows the nearest order once the list page has a position, and wraps", async () => {
        const user = open("/stations");
        await user.click(await screen.findByRole("button", { name: "Allow Location" }));
        await waitFor(() => expect(screen.queryByRole("button", { name: "Allow Location" })).toBeNull());
        await user.click(await screen.findByText("Cheras"));

        await detailOf("Cheras");
        for (const name of ["Ampang", "Bangi", "Empang", "Cheras"]) {
            await user.click(screen.getByRole("button", { name: "Next" }));
            await detailOf(name);
        }
        await user.click(screen.getByRole("button", { name: "Previous" }));
        await detailOf("Empang");
    });

    it.each<PermissionState>(["prompt", "granted"])(
        "opened directly uses name order without asking for a position (permission: %s)",
        async (state) => {
            setPermission(state);
            const user = open("/stations/s-ampang");
            await detailOf("Ampang");
            for (const name of ["Bangi", "Cheras", "Empang", "Ampang"]) {
                await user.click(screen.getByRole("button", { name: "Next" }));
                await detailOf(name);
            }
            expect(getCurrentPosition).not.toHaveBeenCalled();
        }
    );

    it("is hidden when the open Station is filtered out", async () => {
        open("/stations/s-ampang", { statuses: ["Danger"] });
        await detailOf("Ampang");
        expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    });
});

describe("Status counts on the list page", () => {
    it.each([
        { showOfflineStations: false, noData: 1, results: 4 },
        { showOfflineStations: true, noData: 2, results: 5 },
    ])("agree between the summary and the filter dialog (offline shown: $showOfflineStations)", async ({ showOfflineStations, noData, results }) => {
        const user = open("/stations", { showOfflineStations });

        expect((await screen.findAllByRole("button", { name: /^\d+ (normal|alert|warning|danger|no data)$/ })).map((b) => b.textContent))
            .toEqual(["2 normal", "1 danger", `${noData} no data`]);

        await user.click(screen.getByRole("button", { name: /^Filter/ }));
        const dialog = within(await screen.findByRole("dialog"));
        expect(dialog.getAllByRole("button", { name: /^(Normal|Alert|Warning|Danger|No data)\s*\d+$/ }).map((b) => b.textContent))
            .toEqual(["Normal2", "Alert0", "Warning0", "Danger1", `No data${noData}`]);
        expect(dialog.getByText(`${results} results`)).toBeInTheDocument();
    });

    it("selecting a Status in the summary filters by it", async () => {
        const user = open("/stations");
        await user.click(await screen.findByRole("button", { name: "2 normal" }));
        await user.click(screen.getByRole("button", { name: /^Filter/ }));
        expect(within(await screen.findByRole("dialog")).getByText("2 results")).toBeInTheDocument();
    });
});

describe("Rate of Rise", () => {
    beforeEach(() => {
        // Cheras is at 1 m now: 0.6 m up over the Reading 45 minutes ago.
        const now = Date.now();
        const at = (minutesAgo: number, currentLevel: number) => ({ timestamp: now - minutesAgo * 60_000, currentLevel });
        trends = { "s-cheras": [at(100, 0.4), at(45, 0.4), at(20, 0.7)] };
    });

    it("is shown on the Station's card, and only on the one that is rising", async () => {
        open("/stations");
        expect(await screen.findAllByText("Rose 0.6 m in 45 min")).toHaveLength(1);
    });

    it("is shown on the detail page", async () => {
        open("/stations/s-cheras");
        await detailOf("Cheras");
        expect(await screen.findByText("Rose 0.6 m in 45 min")).toBeInTheDocument();
    });

    it.each(["/stations", "/stations/s-cheras"])("says how old the measurement is if the current Reading is an unconfirmed jump (%s)", async (path) => {
        const now = Date.now();
        const at = (minutesAgo: number, currentLevel: number) => ({ timestamp: now - minutesAgo * 60_000, currentLevel });
        trends = { "s-cheras": [at(60, 2), at(40, 3.1), at(20, 4.2)] };
        const cheras = STATIONS[1].current_levels!;
        const original = cheras.current_level;
        cheras.current_level = 5.3;
        try {
            open(path);
            expect(await screen.findAllByText("Rose 2.2 m in 40 min, up to 20 min ago")).toHaveLength(1);
        } finally {
            cheras.current_level = original;
        }
    });
});

describe("height above Danger on the detail page", () => {
    it.each([
        { level: 4.6, text: "0.6 m above Danger" },
        { level: 4, text: "At Danger" },
    ])("reads $text at $level m, with Danger at 4 m", async ({ level, text }) => {
        const bangi = STATIONS[0].current_levels!;
        const original = bangi.current_level;
        bangi.current_level = level;
        try {
            open("/stations/s-bangi");
            await detailOf("Bangi");
            expect(screen.getByText(text)).toBeInTheDocument();
        } finally {
            bangi.current_level = original;
        }
    });
});
