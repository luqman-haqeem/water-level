import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.hoisted(() => {
    vi.stubEnv("VITE_SNAPSHOT_BASE_URL", "https://cdn.test");
    vi.stubEnv("VITE_ONESIGNAL_APP_ID", "app-id");
});

let tags: Record<string, string> = {};
let init: (options?: unknown) => Promise<void> = async () => {};
vi.mock("react-onesignal", () => ({
    default: {
        init: (options: unknown) => init(options),
        User: {
            getTags: () => ({ ...tags }),
            addTag: (key: string, value: string) => void (tags[key] = value),
            removeTag: (key: string) => void delete tags[key],
        },
    },
}));

// jsdom has no push support
vi.mock("@/utils/pushSupport", () => ({ canReceivePush: () => true, getPushSupport: () => "supported" }));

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
    const { useStationSubscription } = await import("@/hooks/useStationSubscription");
    const Bell = () => {
        const { isSubscribed } = useStationSubscription({
            stationId: "163",
            stationName: "Sg Selangor",
            status: "Normal",
            currentLevel: 1,
        });
        return <p>{isSubscribed ? "Bell on" : "Bell off"}</p>;
    };
    render(
        <OneSignalProvider>
            <Bell />
        </OneSignalProvider>
    );
}

describe("OneSignalProvider's service worker (#157)", () => {
    beforeEach(() => {
        localStorage.clear();
        tags = {};
    });
    afterEach(() => {
        cleanup();
        init = async () => {};
    });

    it("shares the app's worker, whatever the OneSignal dashboard is set to", async () => {
        const options = vi.fn();
        init = async (given) => options(given);
        await startApp();
        await waitFor(() =>
            expect(options).toHaveBeenCalledWith({
                appId: "app-id",
                path: "/",
                serviceWorkerPath: "sw.js",
                serviceWorkerParam: { scope: "/" },
                serviceWorkerOverrideForTypical: true,
            })
        );
    });
});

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

        expect(await screen.findByRole("dialog", { name: "Please subscribe again" })).toBeInTheDocument();
        expect(screen.getByText(/Sg Gone and 1 other station/)).toBeInTheDocument();
        expect(tags).toEqual({ station_163: expect.stringMatching(/^\d{10}$/) });

        await userEvent.click(screen.getByRole("button", { name: "OK" }));
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("shows the message again after a reload until the person dismisses it", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: stations }))));
        await startApp();
        await screen.findByRole("dialog");

        cleanup();
        await startApp();
        expect(await screen.findByText(/Sg Gone and 1 other station/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "OK" }));

        cleanup();
        await startApp();
        await screen.findByText("Bell on");
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("says when several Stations share a removed Subscription's name", async () => {
        const shared = [{ id: "170", station_name: "Sg Gone" }, { id: "171", station_name: "Sg Gone" }];
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: shared }))));

        await startApp();

        expect(await screen.findByText(/Sg Gone \(2 stations have this name\)/)).toBeInTheDocument();
    });

    it("turns on the bell of a migrated Station that is already on screen", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: stations }))));

        await startApp();

        expect(await screen.findByText("Bell on")).toBeInTheDocument();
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

describe("OneSignalProvider with more than 6 Subscriptions (#141)", () => {
    const store = (ids: string[]) =>
        localStorage.setItem(
            "subscribed_stations",
            JSON.stringify(ids.map((id) => ({ id, name: `Station ${id}` })))
        );
    const tagsFor = (ids: string[]) => Object.fromEntries(ids.map((id) => [`station_${id}`, "true"]));

    beforeEach(() => localStorage.clear());
    afterEach(() => {
        init = async () => {};
    });

    it("warns until 6 are left, all of them tagged", async () => {
        store(["161", "162", "163", "164", "165", "166", "167", "168"]);
        tags = tagsFor(["161", "162", "163", "164", "165", "166"]);

        await startApp();

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "You can watch up to 6 Stations, so some of these may not notify you. Remove 2 to fix this."
        );
        const removeFirst = () => userEvent.click(screen.getAllByRole("button", { name: "Unsubscribe" })[0]);
        await removeFirst();
        expect(await screen.findByText(/Remove 1 to fix this/)).toBeInTheDocument();
        await removeFirst();

        await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
        expect(Object.keys(tags).sort()).toEqual(Object.keys(tagsFor(["163", "164", "165", "166", "167", "168"])));
    });

    it("turns off the bell on screen when its Station is removed from the list", async () => {
        store(["163", "161", "162", "164", "165", "166", "167"]);
        tags = tagsFor(["163", "161", "162", "164", "165", "166"]);
        await startApp();
        await screen.findByRole("alert");
        expect(screen.getByText("Bell on")).toBeInTheDocument();

        await userEvent.click(screen.getAllByRole("button", { name: "Unsubscribe" })[0]);

        expect(await screen.findByText("Bell off")).toBeInTheDocument();
    });

    it("updates the open list when a Station is removed elsewhere", async () => {
        store(["161", "162", "163", "164", "165", "166", "167"]);
        await startApp();
        await screen.findByRole("alert");

        store(["162", "163", "164", "165", "166", "167"]);
        window.dispatchEvent(new Event("storage"));

        await waitFor(() => expect(screen.queryByText("Station 161")).not.toBeInTheDocument());
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("still warns when OneSignal can't start", async () => {
        store(["161", "162", "163", "164", "165", "166", "167"]);
        init = async () => {
            throw new Error("blocked");
        };

        await startApp();

        expect(await screen.findByRole("alert")).toHaveTextContent("Remove 1 to fix this.");
    });

    it("says nothing with 6", async () => {
        const six = ["161", "162", "163", "164", "165", "166"];
        store(six);
        tags = {};

        await startApp();

        await waitFor(() => expect(Object.keys(tags).sort()).toEqual(Object.keys(tagsFor(six))));
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
});
