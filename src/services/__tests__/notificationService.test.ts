import {
    subscribeToStation,
    unsubscribeFromStation,
    getSubscribedStations,
    getSubscribedStationIds,
    isSubscribedToStation,
    reconcileTagsWithLocalStorage,
    getRemovedSubscriptions,
    clearRemovedSubscriptions,
    type LoadStations,
} from "@/services/notificationService";

// Mock Notification API (not available in jsdom)
Object.defineProperty(globalThis, 'Notification', {
    value: { permission: 'granted' },
    writable: true,
});

const mockTrack = vi.fn();
vi.mock("@/lib/analytics", () => ({
    track: (...args: unknown[]) => mockTrack(...args),
}));

// Mock the react-onesignal module
const mockAddTag = vi.fn().mockResolvedValue(undefined);
const mockRemoveTag = vi.fn().mockResolvedValue(undefined);
const mockOptIn = vi.fn().mockResolvedValue(undefined);
const mockGetTags = vi.fn().mockResolvedValue({});

vi.mock("react-onesignal", () => {
    // A successful optIn leaves the device opted in, like the real SDK.
    const PushSubscription = {
        optedIn: false,
        optIn: async (...args: unknown[]) => {
            await mockOptIn(...args);
            PushSubscription.optedIn = true;
        },
    };
    return {
    default: {
        User: {
            addTag: (...args: unknown[]) => mockAddTag(...args),
            removeTag: (...args: unknown[]) => mockRemoveTag(...args),
            getTags: (...args: unknown[]) => mockGetTags(...args),
            PushSubscription,
        },
        Notifications: {
            permission: true,
        },
    },
    };
});

async function pushSubscription() {
    const OneSignal = await import("react-onesignal");
    return OneSignal.default.User.PushSubscription as { optedIn: boolean };
}

function storedIds(): string[] {
    return JSON.parse(localStorage.getItem("subscribed_stations") || "[]")
        .map((s: { id: string }) => s.id);
}

/** A tag written now: ten digits, so seconds and not milliseconds. */
const SECONDS = expect.stringMatching(/^\d{10}$/);

describe("notificationService", () => {
    beforeEach(async () => {
        localStorage.clear();
        vi.clearAllMocks();
        (await pushSubscription()).optedIn = false;
        (globalThis as { Notification: { permission: string } }).Notification.permission = "granted";
    });

    describe("subscribeToStation", () => {
        it("calls OneSignal.User.addTag with station_{id} and the time, in seconds", async () => {
            await subscribeToStation("ABC123", "Test Station");

            expect(mockAddTag).toHaveBeenCalledWith("station_ABC123", SECONDS);
        });

        it("updates localStorage with the subscribed station as {id, name} tuple", async () => {
            await subscribeToStation("ABC123", "Sg Klang at Midlands");

            const stored = JSON.parse(
                localStorage.getItem("subscribed_stations") || "[]"
            );
            expect(stored).toEqual([
                { id: "ABC123", name: "Sg Klang at Midlands", subscribedAt: expect.any(Number) },
            ]);
        });

        it("does not duplicate station IDs in localStorage", async () => {
            await subscribeToStation("ABC123", "Test Station");
            await subscribeToStation("ABC123", "Test Station");

            const stored = JSON.parse(
                localStorage.getItem("subscribed_stations") || "[]"
            );
            expect(
                stored.filter(
                    (s: { id: string }) => s.id === "ABC123"
                )
            ).toHaveLength(1);
        });

        it("calls optIn on first subscribe if not already opted in", async () => {
            await subscribeToStation("ABC123", "Test Station");

            expect(mockOptIn).toHaveBeenCalled();
        });

        it("does not call optIn if already opted in", async () => {
            // Simulate already opted in
            const OneSignal = await import("react-onesignal");
            (
                OneSignal.default.User.PushSubscription as { optedIn: boolean }
            ).optedIn = true;

            await subscribeToStation("XYZ789", "Another Station");

            expect(mockOptIn).not.toHaveBeenCalled();

            // Reset for other tests
            (
                OneSignal.default.User.PushSubscription as { optedIn: boolean }
            ).optedIn = false;
        });

        it("uses default name when stationName is not provided", async () => {
            await subscribeToStation("ABC123");

            const stored = JSON.parse(
                localStorage.getItem("subscribed_stations") || "[]"
            );
            expect(stored).toEqual([
                { id: "ABC123", name: "Unknown Station", subscribedAt: expect.any(Number) },
            ]);
        });
    });

    describe("subscribeToStation reports success only for a real subscription", () => {
        it("returns granted when opt-in succeeds", async () => {
            const result = await subscribeToStation("ABC123", "Test Station");
            expect(result).toEqual({ permissionGranted: true });
            expect(storedIds()).toContain("ABC123");
        });

        it("fails and rolls back when permission is denied", async () => {
            (globalThis as { Notification: { permission: string } }).Notification.permission = "denied";

            const result = await subscribeToStation("ABC123", "Test Station");

            expect(result).toEqual({ permissionGranted: false, reason: "denied" });
            expect(storedIds()).not.toContain("ABC123");
            expect(mockAddTag).not.toHaveBeenCalled();
        });

        it("fails and rolls back when the prompt is dismissed (still not opted in)", async () => {
            (globalThis as { Notification: { permission: string } }).Notification.permission = "default";
            const ps = await pushSubscription();
            // optIn resolves but the device never becomes opted in
            const original = (ps as unknown as { optIn: () => Promise<void> }).optIn;
            (ps as unknown as { optIn: () => Promise<void> }).optIn = async () => {};

            const result = await subscribeToStation("ABC123", "Test Station");

            (ps as unknown as { optIn: () => Promise<void> }).optIn = original;
            expect(result).toEqual({ permissionGranted: false, reason: "not-subscribed" });
            expect(storedIds()).not.toContain("ABC123");
            expect(mockAddTag).not.toHaveBeenCalled();
        });
    });

    describe("analytics events (#75)", () => {
        const events = () => mockTrack.mock.calls.map((c) => c[0]);

        it("tracks requested + granted + station_watched when the prompt is accepted", async () => {
            (globalThis as { Notification: { permission: string } }).Notification.permission = "default";
            mockOptIn.mockImplementationOnce(async () => {
                (globalThis as { Notification: { permission: string } }).Notification.permission = "granted";
            });

            await subscribeToStation("ABC123", "Test Station", "Petaling");

            expect(events()).toEqual(["permission_requested", "permission_granted", "station_watched"]);
            expect(mockTrack).toHaveBeenCalledWith("station_watched", { stationId: "ABC123", district: "Petaling" });
        });

        it("tracks permission_denied (not dismissed) when the user blocks", async () => {
            (globalThis as { Notification: { permission: string } }).Notification.permission = "default";
            mockOptIn.mockImplementationOnce(async () => {
                (globalThis as { Notification: { permission: string } }).Notification.permission = "denied";
            });

            await subscribeToStation("ABC123", "Test Station");

            expect(mockTrack).toHaveBeenCalledWith("permission_denied", { stationId: "ABC123", dismissed: false });
            expect(events()).not.toContain("station_watched");
        });

        it("does not track permission events when permission was already granted", async () => {
            await subscribeToStation("ABC123", "Test Station");

            expect(events()).toEqual(["station_watched"]);
        });

        it("does not re-track station_watched for an already-stored station", async () => {
            await subscribeToStation("ABC123", "Test Station");
            mockTrack.mockClear();

            await subscribeToStation("ABC123", "Test Station");

            expect(events()).not.toContain("station_watched");
        });

        it("tracks station_unwatched with daysWatched", async () => {
            const now = Date.now();
            localStorage.setItem("subscribed_stations", JSON.stringify([
                { id: "ABC123", name: "A", subscribedAt: now - 3.5 * 24 * 60 * 60 * 1000 },
                { id: "OLD", name: "Legacy" },
            ]));

            await unsubscribeFromStation("ABC123");
            await unsubscribeFromStation("OLD");
            await unsubscribeFromStation("NOT_WATCHED");

            expect(mockTrack.mock.calls).toEqual([
                ["station_unwatched", { stationId: "ABC123", daysWatched: 3 }],
                ["station_unwatched", { stationId: "OLD", daysWatched: null }],
            ]);
        });
    });

    describe("unsubscribeFromStation", () => {
        it("calls OneSignal.User.removeTag with station_{id}", async () => {
            // First subscribe, then unsubscribe
            await subscribeToStation("ABC123", "Test Station");
            vi.clearAllMocks();

            await unsubscribeFromStation("ABC123");

            expect(mockRemoveTag).toHaveBeenCalledWith("station_ABC123");
        });

        it("removes the station from localStorage", async () => {
            await subscribeToStation("ABC123", "Station A");
            await subscribeToStation("DEF456", "Station B");

            await unsubscribeFromStation("ABC123");

            const stored = JSON.parse(
                localStorage.getItem("subscribed_stations") || "[]"
            );
            expect(stored.find((s: { id: string }) => s.id === "ABC123")).toBeUndefined();
            expect(stored.find((s: { id: string }) => s.id === "DEF456")).toBeDefined();
        });
    });

    describe("getSubscribedStations", () => {
        it("returns an empty array when no stations are subscribed", () => {
            const result = getSubscribedStations();
            expect(result).toEqual([]);
        });

        it("returns array of {id, name} tuples from localStorage", async () => {
            await subscribeToStation("ABC123", "Station A");
            await subscribeToStation("DEF456", "Station B");

            const result = getSubscribedStations();
            expect(result).toEqual([
                { id: "ABC123", name: "Station A", subscribedAt: expect.any(Number) },
                { id: "DEF456", name: "Station B", subscribedAt: expect.any(Number) },
            ]);
        });

        it("migrates legacy string[] format to {id, name} tuples", () => {
            // Simulate old format
            localStorage.setItem(
                "subscribed_stations",
                JSON.stringify(["ABC123", "DEF456"])
            );

            const result = getSubscribedStations();
            expect(result).toEqual([
                { id: "ABC123", name: "Unknown Station" },
                { id: "DEF456", name: "Unknown Station" },
            ]);

            // Verify it persisted the migrated format
            const stored = JSON.parse(
                localStorage.getItem("subscribed_stations") || "[]"
            );
            expect(stored[0]).toHaveProperty("id");
            expect(stored[0]).toHaveProperty("name");
        });
    });

    describe("getSubscribedStationIds", () => {
        it("returns just the IDs as a string array", async () => {
            await subscribeToStation("ABC123", "Station A");
            await subscribeToStation("DEF456", "Station B");

            const result = getSubscribedStationIds();
            expect(result).toEqual(["ABC123", "DEF456"]);
        });
    });

    describe("isSubscribedToStation", () => {
        it("returns false for an unsubscribed station", () => {
            expect(isSubscribedToStation("ABC123")).toBe(false);
        });

        it("returns true for a subscribed station", async () => {
            await subscribeToStation("ABC123", "Test Station");

            expect(isSubscribedToStation("ABC123")).toBe(true);
        });

        it("returns false after unsubscribing", async () => {
            await subscribeToStation("ABC123", "Test Station");
            await unsubscribeFromStation("ABC123");

            expect(isSubscribedToStation("ABC123")).toBe(false);
        });
    });

    describe("handles OneSignal not initialized", () => {
        it("reports failure and rolls back localStorage when OneSignal throws", async () => {
            mockAddTag.mockRejectedValueOnce(
                new Error("OneSignal not initialized")
            );

            // Should not throw
            const result = await subscribeToStation("ABC123", "Test Station");

            // A station that cannot alert this device must not be listed (#78)
            expect(result).toEqual({ permissionGranted: false, reason: "unavailable" });
            expect(storedIds()).not.toContain("ABC123");
        });

        it("keeps an existing entry when a re-subscribe fails", async () => {
            await subscribeToStation("ABC123", "Test Station");
            mockAddTag.mockRejectedValueOnce(new Error("transient"));

            await subscribeToStation("ABC123", "Test Station");

            expect(storedIds()).toContain("ABC123");
        });

        it("falls back to localStorage-only when OneSignal removeTag throws", async () => {
            await subscribeToStation("ABC123", "Test Station");
            mockRemoveTag.mockRejectedValueOnce(
                new Error("OneSignal not initialized")
            );

            // Should not throw
            await unsubscribeFromStation("ABC123");

            // localStorage should still be updated
            const stored = JSON.parse(
                localStorage.getItem("subscribed_stations") || "[]"
            );
            expect(stored.find((s: { id: string }) => s.id === "ABC123")).toBeUndefined();
        });
    });

    describe("handles rapid toggle", () => {
        it("processes rapid subscribe/unsubscribe correctly with final state", async () => {
            // Rapid toggle: subscribe -> unsubscribe -> subscribe
            await subscribeToStation("ABC123", "Test Station");
            await unsubscribeFromStation("ABC123");
            await subscribeToStation("ABC123", "Test Station");

            const stored = JSON.parse(
                localStorage.getItem("subscribed_stations") || "[]"
            );
            expect(stored.find((s: { id: string }) => s.id === "ABC123")).toBeDefined();
            expect(isSubscribedToStation("ABC123")).toBe(true);
        });

        it("handles concurrent operations without corruption", async () => {
            // Fire multiple subscribes simultaneously
            await Promise.all([
                subscribeToStation("ST1", "Station 1"),
                subscribeToStation("ST2", "Station 2"),
                subscribeToStation("ST3", "Station 3"),
            ]);

            const result = getSubscribedStationIds();
            expect(result).toContain("ST1");
            expect(result).toContain("ST2");
            expect(result).toContain("ST3");
            expect(result).toHaveLength(3);
        });
    });

    describe("reconcileTagsWithLocalStorage", () => {
        const noSnapshot = async () => null;

        it("adds OneSignal tags missing from localStorage", async () => {
            // OneSignal has a tag that localStorage does not
            mockGetTags.mockResolvedValue({
                station_163: "true",
                station_164: "true",
            });

            await reconcileTagsWithLocalStorage(noSnapshot);

            const result = getSubscribedStations();
            expect(result).toEqual([
                { id: "163", name: "Unknown Station" },
                { id: "164", name: "Unknown Station" },
            ]);
        });

        it("recognises a tag that holds the time it was added", async () => {
            mockGetTags.mockResolvedValue({ station_163: "1788566400", station_164: "" });

            await reconcileTagsWithLocalStorage(noSnapshot);

            expect(getSubscribedStations()).toEqual([{ id: "163", name: "Unknown Station" }]);
        });

        it("re-adds OneSignal tags for localStorage entries missing from OneSignal", async () => {
            // localStorage has a station but OneSignal does not have the tag
            await subscribeToStation("163", "Test Station");
            vi.clearAllMocks();
            mockGetTags.mockResolvedValue({}); // No tags in OneSignal

            await reconcileTagsWithLocalStorage(noSnapshot);

            expect(mockAddTag).toHaveBeenCalledWith("station_163", SECONDS);
        });

        it("does not duplicate entries when both sides are in sync", async () => {
            await subscribeToStation("163", "Test Station");
            vi.clearAllMocks();
            mockGetTags.mockResolvedValue({ station_163: "true" });

            await reconcileTagsWithLocalStorage(noSnapshot);

            const result = getSubscribedStations();
            expect(
                result.filter((s) => s.id === "163")
            ).toHaveLength(1);
        });

        it("handles getTags failure gracefully", async () => {
            mockGetTags.mockRejectedValue(new Error("SDK not ready"));

            // Should not throw
            await reconcileTagsWithLocalStorage(noSnapshot);

            // localStorage unchanged
            const result = getSubscribedStations();
            expect(result).toEqual([]);
        });
    });

    describe("reconcileTagsWithLocalStorage with pre-cutover Subscriptions (#143)", () => {
        const TAG_LIMIT = 6;
        let tags: Record<string, string>;

        /** A device whose tags behave like OneSignal's, rejecting tags over the limit. */
        const givenDevice = (stored: unknown[], tagIds: string[]) => {
            localStorage.setItem("subscribed_stations", JSON.stringify(stored));
            tags = Object.fromEntries(tagIds.map((id) => [`station_${id}`, "true"]));
        };

        const published = [
            { id: "161", station_name: "Sg Klang" },
            { id: "162", station_name: "Sg Langat" },
            { id: "163", station_name: "Sg Selangor" },
            { id: "164", station_name: "Sg Buloh" },
            { id: "165", station_name: "Sg Damansara" },
            { id: "170", station_name: "Shared Name" },
            { id: "171", station_name: "Shared Name" },
            { id: "172", station_name: "Unknown Station" },
        ];
        const loadStations = async () => published;

        /** One app start whose message, if any, the person reads and dismisses. */
        const reconcile = async (load: LoadStations) => {
            await reconcileTagsWithLocalStorage(load);
            const removed = getRemovedSubscriptions();
            clearRemovedSubscriptions();
            return removed;
        };

        beforeEach(() => {
            tags = {};
            mockGetTags.mockImplementation(async () => ({ ...tags }));
            mockAddTag.mockImplementation(async (key: string, value: string) => {
                if (!(key in tags) && Object.keys(tags).length >= TAG_LIMIT) {
                    throw new Error("tag limit reached");
                }
                tags[key] = value;
            });
            mockRemoveTag.mockImplementation(async (key: string) => {
                delete tags[key];
            });
        });

        afterEach(() => {
            mockGetTags.mockReset().mockResolvedValue({});
            mockAddTag.mockReset().mockResolvedValue(undefined);
            mockRemoveTag.mockReset().mockResolvedValue(undefined);
        });

        it("replaces an old id with the JPS id of the Station with the same name", async () => {
            givenDevice([{ id: "kd7a", name: "Sg Selangor", subscribedAt: 5 }], ["kd7a"]);

            const result = await reconcile(loadStations);

            expect(tags).toEqual({ station_163: SECONDS });
            expect(getSubscribedStations()).toEqual([{ id: "163", name: "Sg Selangor", subscribedAt: 5 }]);
            expect(result).toEqual([]);
        });

        it("migrates five old tags without going over the tag limit", async () => {
            const names = published.slice(0, 5).map((s) => s.station_name);
            const oldIds = names.map((_, i) => `kd7${i}`);
            givenDevice(names.map((name, i) => ({ id: oldIds[i], name })), oldIds);

            await reconcile(loadStations);

            const jpsIds = ["161", "162", "163", "164", "165"];
            expect(Object.keys(tags).sort()).toEqual(jpsIds.map((id) => `station_${id}`));
            expect(storedIds()).toEqual(jpsIds);
        });

        it.each([
            ["has no usable name", "Unknown Station", 0],
            ["matches no Station", "Sg Klan", 0],
            ["matches more than one Station", "Shared Name", 2],
        ])("removes and reports an entry that %s", async (_, name, stationsWithName) => {
            givenDevice([{ id: "kd7a", name }, { id: "161", name: "Sg Klang" }], ["kd7a", "161"]);

            const removed = await reconcile(loadStations);

            expect(removed).toEqual([{ id: "kd7a", name, stationsWithName }]);
            expect(tags).toEqual({ station_161: "true" });
            expect(storedIds()).toEqual(["161"]);
        });

        it("removes and reports an old tag that localStorage doesn't have", async () => {
            givenDevice([], ["kd7a"]);

            const removed = await reconcile(loadStations);

            expect(removed).toEqual([{ id: "kd7a", name: "Unknown Station", stationsWithName: 0 }]);
            expect(tags).toEqual({});
            expect(storedIds()).toEqual([]);
        });

        it("merges old entries for a Station that is already subscribed", async () => {
            givenDevice(
                [
                    { id: "161", name: "Sg Klang" },
                    { id: "kd7a", name: "Sg Klang" },
                    { id: "kd7b", name: "Sg Klang" },
                ],
                ["161", "kd7a", "kd7b"]
            );

            const removed = await reconcile(loadStations);

            expect(removed).toEqual([]);
            expect(tags).toEqual({ station_161: "true" });
            expect(storedIds()).toEqual(["161"]);
        });

        it("changes nothing the second time", async () => {
            givenDevice([{ id: "kd7a", name: "Sg Klang" }, { id: "kd7b", name: "Gone" }], ["kd7a", "kd7b"]);
            await reconcile(loadStations);
            const stored = localStorage.getItem("subscribed_stations");
            mockAddTag.mockClear();
            mockRemoveTag.mockClear();

            const removed = await reconcile(loadStations);

            expect(removed).toEqual([]);
            expect(localStorage.getItem("subscribed_stations")).toBe(stored);
            expect(mockAddTag).not.toHaveBeenCalled();
            expect(mockRemoveTag).not.toHaveBeenCalled();
        });

        it.each([
            ["can't be loaded", async () => null],
            ["has no Stations", async () => []],
        ])("changes nothing when the Snapshot %s", async (_, load) => {
            givenDevice([{ id: "kd7a", name: "Sg Klang" }], ["kd7b"]);
            const stored = localStorage.getItem("subscribed_stations");

            const removed = await reconcile(load);

            expect(removed).toEqual([]);
            expect(tags).toEqual({ station_kd7b: "true" });
            expect(localStorage.getItem("subscribed_stations")).toBe(stored);
        });

        it("starts again next time when removing an old tag fails part-way", async () => {
            givenDevice([{ id: "kd7a", name: "Sg Klang" }], ["kd7a", "kd7b"]);
            mockRemoveTag.mockImplementationOnce(async (key: string) => {
                delete tags[key];
            });
            mockRemoveTag.mockRejectedValueOnce(new Error("transient"));

            expect(await reconcile(loadStations)).toEqual([]);
            const removed = await reconcile(loadStations);

            expect(removed).toEqual([{ id: "kd7b", name: "Unknown Station", stationsWithName: 0 }]);
            expect(tags).toEqual({ station_161: SECONDS });
        });

        it("doesn't store an old id again when OneSignal still lists its tag", async () => {
            // react-onesignal only queues removeTag, so getTags may not reflect it yet.
            givenDevice([{ id: "kd7a", name: "Sg Klang" }], ["kd7a"]);
            mockRemoveTag.mockImplementation(async () => {});

            await reconcile(loadStations);

            expect(storedIds()).toEqual(["161"]);
        });

        it("stays quiet about a migrated Subscription whose old tag is still listed", async () => {
            givenDevice([{ id: "kd7a", name: "Sg Klang" }], ["kd7a"]);
            await reconcile(loadStations);
            tags = { station_161: "true", station_kd7a: "true" };

            const removed = await reconcile(loadStations);

            expect(removed).toEqual([]);
            expect(storedIds()).toEqual(["161"]);
            expect(tags).toEqual({ station_161: "true" });
        });

        it("stays quiet when another tab migrates while this one loads the Snapshot", async () => {
            givenDevice([{ id: "kd7a", name: "Sg Klang" }], ["kd7a"]);

            const removed = await reconcile(async () => {
                await reconcileTagsWithLocalStorage(loadStations);
                tags.station_kd7a = "true"; // this tab's OneSignal hasn't heard yet
                return published;
            });

            expect(removed).toEqual([]);
            expect(storedIds()).toEqual(["161"]);
        });

        it("still restores missing JPS tags when the Snapshot can't be loaded", async () => {
            givenDevice([{ id: "kd7a", name: "Sg Klang" }, { id: "163", name: "Sg Selangor" }], ["kd7a"]);

            await reconcile(async () => null);

            expect(tags).toEqual({ station_kd7a: "true", station_163: SECONDS });
            expect(storedIds()).toEqual(["kd7a", "163"]);
        });

        it("still reports removed entries when adding a new tag fails", async () => {
            givenDevice([{ id: "kd7a", name: "Sg Klang" }, { id: "kd7b", name: "Gone" }], []);
            mockAddTag.mockRejectedValueOnce(new Error("transient"));

            const removed = await reconcile(loadStations);

            expect(removed).toEqual([{ id: "kd7b", name: "Gone", stationsWithName: 0 }]);
        });
    });

    describe("limit of 6 Subscriptions (#141)", () => {
        /** What getTags lists, including tags the server rejected. */
        let localTags: Record<string, string>;
        /** The tags a Notification can actually reach. */
        let serverTags: string[];

        /** Like the SDK: every change sends all the tags, and OneSignal rejects them all if over 6. */
        const send = () => {
            const on = Object.keys(localTags).filter((key) => localTags[key]);
            if (on.length <= 6) serverTags = on;
        };
        const givenDevice = (storedStations: string[], tagged: string[], listed = tagged) => {
            localStorage.setItem(
                "subscribed_stations",
                JSON.stringify(storedStations.map((id) => ({ id, name: `Station ${id}` })))
            );
            serverTags = tagged.map((id) => `station_${id}`);
            localTags = Object.fromEntries(listed.map((id) => [`station_${id}`, "true"]));
        };
        const tagsOf = (ids: string[]) => ids.map((id) => `station_${id}`);
        const loadStations = async () => null;

        const SIX = ["101", "102", "103", "104", "105", "106"];
        const SEVEN = [...SIX, "107"];
        const EIGHT = [...SEVEN, "108"];

        beforeEach(() => {
            mockGetTags.mockImplementation(async () => ({ ...localTags }));
            mockAddTag.mockImplementation(async (key: string, value: string) => {
                localTags[key] = value;
                send();
            });
            mockRemoveTag.mockImplementation(async (key: string) => {
                localTags[key] = "";
                send();
            });
        });

        afterEach(() => {
            mockGetTags.mockReset().mockResolvedValue({});
            mockAddTag.mockReset().mockResolvedValue(undefined);
            mockRemoveTag.mockReset().mockResolvedValue(undefined);
        });

        it("accepts a 6th and refuses a 7th without changing anything or asking for permission", async () => {
            givenDevice(SIX.slice(0, 5), SIX.slice(0, 5));
            expect(await subscribeToStation("106", "Sixth")).toEqual({ permissionGranted: true });
            const stored = localStorage.getItem("subscribed_stations");
            (await pushSubscription()).optedIn = false;
            vi.clearAllMocks();

            const result = await subscribeToStation("107", "Seventh");

            expect(result).toEqual({ permissionGranted: false, reason: "limit-reached" });
            expect(localStorage.getItem("subscribed_stations")).toBe(stored);
            expect(serverTags).toEqual(tagsOf(SIX));
            expect(mockAddTag).not.toHaveBeenCalled();
            expect(mockOptIn).not.toHaveBeenCalled();
            expect(mockTrack).not.toHaveBeenCalled();
        });

        it("lets another be added once one is removed", async () => {
            givenDevice(SIX, SIX);

            await unsubscribeFromStation("101");
            const result = await subscribeToStation("107", "Seventh");

            expect(result).toEqual({ permissionGranted: true });
            expect(serverTags).toEqual(tagsOf(SEVEN.slice(1)));
        });

        it("still accepts a Station already stored when at the limit", async () => {
            givenDevice(SIX, SIX);

            expect(await subscribeToStation("106")).toEqual({ permissionGranted: true });
        });

        it("doesn't report success for a stored Station when over the limit, but keeps it", async () => {
            givenDevice(SEVEN, SIX);

            const result = await subscribeToStation("107");

            expect(result).toEqual({ permissionGranted: false, reason: "limit-reached" });
            expect(storedIds()).toEqual(SEVEN);
        });

        it("keeps every stored Subscription over the limit, and fills only the free tags", async () => {
            givenDevice(EIGHT, SIX.slice(0, 4));

            await reconcileTagsWithLocalStorage(loadStations);

            expect(storedIds()).toEqual(EIGHT);
            expect(serverTags).toEqual(tagsOf(SIX));

            // With a 7th tag listed, OneSignal would reject this removal too.
            await unsubscribeFromStation("101");
            expect(serverTags).not.toContain("station_101");
        });

        it.each([
            ["the first 6", SIX],
            ["none, because OneSignal rejected them all together", []],
        ])("recovers a tag list already over the limit when the server has %s", async (_, onServer) => {
            givenDevice(EIGHT, onServer, EIGHT);

            await reconcileTagsWithLocalStorage(loadStations);
            expect(storedIds()).toEqual(EIGHT);
            expect(serverTags).toEqual(tagsOf(SIX));

            await unsubscribeFromStation("101");
            expect(serverTags).toEqual(tagsOf(SEVEN.slice(1)));
        });

        it("counts tags from before the cutover, not migrated yet, as used", async () => {
            const old = ["kd7a", "kd7b", "kd7c", "kd7d"];
            givenDevice([...old, "101", "102", "103", "104"], [...old, "101", "102"]);

            await unsubscribeFromStation("101");

            expect(serverTags).toEqual(tagsOf([...old, "102", "103"]));
        });

        it.each([
            ["doesn't list the rejected tags", SIX],
            ["still lists the rejected tags", EIGHT],
        ])("tags all 6 that remain once back at the limit, when getTags %s", async (_, listed) => {
            givenDevice(EIGHT, SIX, listed);

            await unsubscribeFromStation("101");
            await unsubscribeFromStation("102");

            const remaining = EIGHT.slice(2);
            expect(storedIds()).toEqual(remaining);
            expect([...serverTags].sort()).toEqual(tagsOf(remaining));
        });

        it("doesn't bring back Stations removed while OneSignal was blocked", async () => {
            givenDevice(EIGHT, SIX);
            mockRemoveTag.mockRejectedValueOnce(new Error("blocked"));
            await unsubscribeFromStation("101");
            mockRemoveTag.mockRejectedValueOnce(new Error("blocked"));
            await unsubscribeFromStation("102");

            await reconcileTagsWithLocalStorage(loadStations);

            expect(storedIds()).toEqual(EIGHT.slice(2));
            expect([...serverTags].sort()).toEqual(tagsOf(EIGHT.slice(2)));
        });

        it("untags a removed Station that the SDK lists again", async () => {
            // When a request ends, the SDK puts back the tags that request sent, undoing
            // newer changes. Another open tab also keeps its own, older list.
            givenDevice(SIX, SIX);
            await unsubscribeFromStation("101");
            localTags.station_101 = "true";

            await unsubscribeFromStation("102");
            expect(serverTags).toEqual(tagsOf(SIX.slice(2)));

            localTags.station_101 = "true";
            localTags.station_102 = "true";
            expect(await subscribeToStation("107")).toEqual({ permissionGranted: true });
            expect(serverTags).toEqual(tagsOf(SEVEN.slice(2)));
        });

        it("keeps a Station that was removed and then subscribed to again", async () => {
            givenDevice(["101"], ["101"]);
            await unsubscribeFromStation("101");
            await subscribeToStation("101");
            localStorage.removeItem("subscribed_stations");

            await reconcileTagsWithLocalStorage(loadStations);

            expect(storedIds()).toEqual(["101"]);
        });

        it("refuses a 7th tag when localStorage lost the 6 Subscriptions, and restores them", async () => {
            givenDevice([], SIX);

            const result = await subscribeToStation("107");

            expect(result).toEqual({ permissionGranted: false, reason: "limit-reached" });
            expect(storedIds()).toEqual(SIX);
            expect(serverTags).toEqual(tagsOf(SIX));
            expect(mockOptIn).not.toHaveBeenCalled();
        });
    });
});
