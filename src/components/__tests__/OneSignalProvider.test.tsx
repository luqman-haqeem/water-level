import { render, screen, waitFor } from "@testing-library/react";

vi.hoisted(() => {
    vi.stubEnv("VITE_SNAPSHOT_BASE_URL", "https://cdn.test");
    vi.stubEnv("VITE_ONESIGNAL_APP_ID", "app-id");
});

let tags: Record<string, string> = {};
vi.mock("react-onesignal", () => ({
    default: {
        init: async () => {},
        User: {
            getTags: () => ({ ...tags }),
            addTag: (key: string, value: string) => void (tags[key] = value),
            removeTag: (key: string) => void delete tags[key],
        },
    },
}));

const stations = [{ id: "163", station_name: "Sg Selangor" }];
const OLD = [
    { id: "kd7a", name: "Sg Selangor" },
    { id: "kd7b", name: "Sg Gone" },
    { id: "kd7c", name: "Unknown Station" },
];

/** A fresh app start: the provider initialises OneSignal once per page load. */
async function startApp() {
    vi.resetModules();
    const { default: OneSignalProvider } = await import("@/components/OneSignalProvider");
    const { Toaster } = await import("@/components/ui/toaster");
    render(
        <OneSignalProvider>
            <Toaster />
        </OneSignalProvider>
    );
}

describe("OneSignalProvider with pre-cutover Subscriptions (#143)", () => {
    beforeEach(() => {
        localStorage.clear();
        localStorage.setItem("subscribed_stations", JSON.stringify(OLD));
        tags = { station_kd7a: "true", station_kd7b: "true", station_kd7c: "true" };
    });
    afterEach(() => vi.unstubAllGlobals());

    it("migrates what it can and asks the person to subscribe again to the rest", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: stations }))));

        await startApp();

        expect(await screen.findByText("Please subscribe again")).toBeInTheDocument();
        expect(screen.getByText(/Sg Gone and 1 other station/)).toBeInTheDocument();
        expect(tags).toEqual({ station_163: "true" });
    });

    it("changes nothing when the Snapshot fails to load, even with a cached copy", async () => {
        localStorage.setItem(
            "snapshot:stations",
            JSON.stringify({ data: { items: stations }, etag: null, fetchedAt: 1 })
        );
        const fetchMock = vi.fn(async () => new Response("", { status: 500 }));
        vi.stubGlobal("fetch", fetchMock);
        const before = { ...tags };

        await startApp();
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(tags).toEqual(before);
        expect(JSON.parse(localStorage.getItem("subscribed_stations")!)).toEqual(OLD);
        expect(screen.queryByText("Please subscribe again")).not.toBeInTheDocument();
    });
});
