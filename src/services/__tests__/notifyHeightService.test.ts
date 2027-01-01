import {
    getNotifyHeight,
    removeNotifyHeight,
    saveNotifyHeight,
    syncNotifyHeights,
} from "@/services/notifyHeightService";
import { getSubscribedStationIds, saveSubscribedStations, unsubscribeFromStation } from "@/services/notificationService";

const DEVICE = "11111111-2222-3333-4444-555555555555";
let deviceId: string | undefined;
vi.mock("react-onesignal", () => ({
    default: {
        User: {
            PushSubscription: {
                get id() {
                    return deviceId;
                },
            },
            getTags: () => ({}),
            removeTag: () => {},
        },
    },
}));

/** wl-heights as the app sees it: rows by key. `down` fails before or after the change is made. */
function heightsApi() {
    const rows = new Map<string, number>();
    const devices: string[] = [];
    const keys = new Set<string>();
    const api = {
        rows, devices, keys,
        down: null as null | "before" | "after",
        refusal: null as null | [number, string],
        requests: [] as string[],
        fetch: vi.fn(async (input: string, init: RequestInit = {}) => {
            const { pathname } = new URL(input);
            const method = init.method ?? "GET";
            const body = init.body ? JSON.parse(init.body as string) : null;
            api.requests.push(`${method} ${pathname}`);
            keys.add((init.headers as Record<string, string>).Authorization);
            if (api.down === "before") throw new TypeError("offline");
            if (api.refusal) return Response.json({ error: api.refusal[1] }, { status: api.refusal[0] });

            const id = pathname.split("/")[2];
            let response = new Response(null, { status: 204 });
            if (method === "GET") {
                response = Response.json({ items: [...rows].map(([stationId, height]) => ({ stationId, height })) });
            } else if (pathname === "/device") {
                devices.push(body.deviceId);
            } else if (method === "PUT") {
                rows.set(id, body.height);
                devices.push(body.deviceId);
                response = Response.json({ stationId: id, height: body.height, mustDropFirst: false });
            } else {
                rows.delete(id);
            }
            if (api.down === "after") throw new TypeError("connection lost");
            return response;
        }),
    };
    return api;
}

const openApp = () => syncNotifyHeights(getSubscribedStationIds);

let api: ReturnType<typeof heightsApi>;

beforeEach(() => {
    localStorage.clear();
    deviceId = DEVICE;
    api = heightsApi();
    vi.stubGlobal("fetch", api.fetch);
    vi.stubEnv("VITE_HEIGHTS_BASE_URL", "https://heights.test/");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    saveSubscribedStations([{ id: "101", name: "A" }, { id: "102", name: "B" }]);
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("saving", () => {
    it("saves it for this device and remembers it", async () => {
        expect(await saveNotifyHeight("101", 2.6)).toEqual({ ok: true, height: 2.6, mustDropFirst: false });
        expect(api.rows.get("101")).toBe(2.6);
        expect(api.devices).toEqual([DEVICE]);
        expect(getNotifyHeight("101")).toBe(2.6);
    });

    it("uses one key of 32 random bytes for everything", async () => {
        await saveNotifyHeight("101", 2.6);
        await saveNotifyHeight("102", 3);
        expect(api.keys.size).toBe(1);
        expect([...api.keys][0]).toMatch(/^Bearer [A-Za-z0-9_-]{43}$/);
    });

    it.each(["before", "after"] as const)("never shows a height whose save failed (%s it reached the server)", async (when) => {
        api.down = when;
        expect(await saveNotifyHeight("101", 2.6)).toEqual({ ok: false, reason: "unavailable" });
        expect(getNotifyHeight("101")).toBeNull();

        api.down = null;
        await openApp();
        expect(api.rows.size).toBe(0);
        expect(getNotifyHeight("101")).toBeNull();
    });

    it("keeps the earlier height when a change fails", async () => {
        await saveNotifyHeight("101", 2.6);
        api.down = "before";
        await saveNotifyHeight("101", 2.8);
        expect(getNotifyHeight("101")).toBe(2.6);
    });

    it("shows what the server has when the reply to a change is lost", async () => {
        await saveNotifyHeight("101", 2.6);
        api.fetch.mockImplementationOnce(async () => {
            api.rows.set("101", 2.8);
            throw new TypeError("connection lost");
        });
        expect((await saveNotifyHeight("101", 2.8)).ok).toBe(false);
        expect(getNotifyHeight("101")).toBe(2.8);
    });

    it("passes on why the server refused", async () => {
        api.refusal = [422, "too-low"];
        expect(await saveNotifyHeight("101", 1)).toEqual({ ok: false, reason: "too-low" });
        expect(getNotifyHeight("101")).toBeNull();
    });

    it("waits for OneSignal to give a new device its id", async () => {
        vi.useFakeTimers();
        deviceId = "local-123";
        const saving = saveNotifyHeight("101", 2.6);
        await vi.advanceTimersByTimeAsync(1000);
        expect(api.requests).toEqual([]);
        deviceId = DEVICE;
        await vi.advanceTimersByTimeAsync(1000);
        expect((await saving).ok).toBe(true);
    });

    it("fails without a device id, asking the server nothing", async () => {
        vi.useFakeTimers();
        deviceId = undefined;
        const saving = saveNotifyHeight("101", 2.6);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await saving).toEqual({ ok: false, reason: "unavailable" });
        expect(api.requests).toEqual([]);
    });
});

describe("removing", () => {
    it("removes it from the server and the app", async () => {
        await saveNotifyHeight("101", 2.6);
        expect(await removeNotifyHeight("101")).toBe(true);
        expect(api.rows.size).toBe(0);
        expect(getNotifyHeight("101")).toBeNull();
    });

    it("tries again when the app next opens", async () => {
        await saveNotifyHeight("101", 2.6);
        api.down = "before";
        expect(await removeNotifyHeight("101")).toBe(false);
        expect(getNotifyHeight("101")).toBeNull();

        api.down = null;
        await openApp();
        expect(api.rows.size).toBe(0);
    });

    it("wins over a save still on its way", async () => {
        const saving = saveNotifyHeight("101", 2.6);
        const removing = removeNotifyHeight("101");
        await Promise.all([saving, removing]);
        expect(api.rows.size).toBe(0);
        expect(getNotifyHeight("101")).toBeNull();
    });

    it("does not undo a height chosen after a removal that failed", async () => {
        await saveNotifyHeight("101", 2.6);
        api.down = "before";
        await removeNotifyHeight("101");
        api.down = null;
        await saveNotifyHeight("101", 2.8);
        await openApp();
        expect(api.rows.get("101")).toBe(2.8);
        expect(getNotifyHeight("101")).toBe(2.8);
    });

    it("happens when the person unsubscribes", async () => {
        await saveNotifyHeight("101", 2.6);
        await unsubscribeFromStation("101");
        await vi.waitFor(() => expect(api.rows.size).toBe(0));
        expect(getNotifyHeight("101")).toBeNull();
    });
});

describe("when the app opens", () => {
    it("moves the heights to the device's current OneSignal id", async () => {
        await saveNotifyHeight("101", 2.6);
        deviceId = "99999999-2222-3333-4444-555555555555";
        await openApp();
        expect(api.devices.at(-1)).toBe(deviceId);
    });

    it("shows what the server has, not what was remembered", async () => {
        await saveNotifyHeight("101", 2.6);
        api.rows.set("101", 2.7);
        await openApp();
        expect(getNotifyHeight("101")).toBe(2.7);
        api.rows.clear();
        await openApp();
        expect(getNotifyHeight("101")).toBeNull();
    });

    it("removes a height whose Subscription is gone", async () => {
        await saveNotifyHeight("101", 2.6);
        saveSubscribedStations([]);
        await openApp();
        expect(api.rows.size).toBe(0);
    });

    it("keeps what it remembers when the server cannot be reached", async () => {
        await saveNotifyHeight("101", 2.6);
        api.down = "before";
        await openApp();
        expect(getNotifyHeight("101")).toBe(2.6);
    });

    it("asks nothing for someone who never chose a height", async () => {
        await openApp();
        await unsubscribeFromStation("101");
        expect(api.requests).toEqual([]);
    });
});
