import { renderHook, act } from "@testing-library/react";
import { useStationSubscription } from "@/hooks/useStationSubscription";
import type { SubscribeResult } from "@/services/notificationService";
import type { PushSupport } from "@/utils/pushSupport";

const mockSubscribeToStation = vi.fn();
const mockUnsubscribeFromStation = vi.fn();
const mockIsSubscribedToStation = vi.fn();
const mockHasRoomForSubscription = vi.fn();

vi.mock("@/services/notificationService", () => ({
    subscribeToStation: (...args: unknown[]) => mockSubscribeToStation(...args),
    unsubscribeFromStation: (...args: unknown[]) => mockUnsubscribeFromStation(...args),
    isSubscribedToStation: (...args: unknown[]) => mockIsSubscribedToStation(...args),
    hasRoomForSubscription: (...args: unknown[]) => mockHasRoomForSubscription(...args),
    MAX_SUBSCRIPTIONS: 6,
}));

// jsdom has no push support; default to a device that can receive push
let mockPushSupport: PushSupport = "supported";
let mockCanReceivePush = true;
vi.mock("@/utils/pushSupport", () => ({
    getPushSupport: () => mockPushSupport,
    canReceivePush: () => mockCanReceivePush,
}));

let mockHeightsAvailable = false;
vi.mock("@/services/notifyHeightService", () => ({
    notifyHeightsAvailable: () => mockHeightsAvailable,
    getNotifyHeight: () => null,
}));

const mockToast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
    useToast: () => ({ toast: mockToast }),
}));

type Input = Parameters<typeof useStationSubscription>[0];

const STATION: Input = {
    stationId: "ABC123",
    stationName: "Test Station",
    district: "Klang",
    status: "Normal",
    currentLevel: 5.2,
};

const BLOCKED_TOAST = {
    title: "Notifications blocked",
    description: "Notifications blocked — enable in browser settings",
};

const LIMIT_TOAST = {
    title: "Subscription limit reached",
    description: "You can watch up to 6 Stations. Remove one to add another.",
};

const renderSubscription = (overrides: Partial<Input> = {}) =>
    renderHook(() => useStationSubscription({ ...STATION, ...overrides }));

const setPermission = (permission: NotificationPermission) =>
    vi.stubGlobal("Notification", { permission });

describe("useStationSubscription", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPushSupport = "supported";
        mockCanReceivePush = true;
        setPermission("granted");
        mockIsSubscribedToStation.mockReturnValue(false);
        mockHasRoomForSubscription.mockReturnValue(true);
        mockSubscribeToStation.mockResolvedValue({ permissionGranted: true });
        mockUnsubscribeFromStation.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe("state", () => {
        it("starts not subscribed and not loading for a Station that isn't stored", () => {
            const { result } = renderSubscription();

            expect(result.current.isSubscribed).toBe(false);
            expect(result.current.isLoading).toBe(false);
        });

        it("starts subscribed when the Station is stored", () => {
            mockIsSubscribedToStation.mockReturnValue(true);

            const { result } = renderSubscription();

            expect(result.current.isSubscribed).toBe(true);
            expect(mockIsSubscribedToStation).toHaveBeenCalledWith("ABC123");
        });

        it("keeps the subscription across a remount, until it is toggled off", async () => {
            const stored = new Set<string>();
            mockIsSubscribedToStation.mockImplementation((id: string) => stored.has(id));
            mockSubscribeToStation.mockImplementation(async (id: string) => {
                stored.add(id);
                return { permissionGranted: true };
            });
            mockUnsubscribeFromStation.mockImplementation(async (id: string) => {
                stored.delete(id);
            });

            const first = renderSubscription();
            await act(async () => first.result.current.toggle());
            first.unmount();

            const second = renderSubscription();
            expect(second.result.current.isSubscribed).toBe(true);
            await act(async () => second.result.current.toggle());
            second.unmount();

            expect(renderSubscription().result.current.isSubscribed).toBe(false);
        });

        it("does not report subscribed when this device cannot receive push (#78)", () => {
            // Stored in localStorage, but e.g. an iOS Safari tab or revoked permission
            mockIsSubscribedToStation.mockReturnValue(true);
            mockCanReceivePush = false;

            const { result } = renderSubscription();

            expect(result.current.isSubscribed).toBe(false);
        });

        it("is subscribed optimistically, and loading until the service answers", async () => {
            let resolveSubscribe!: (value: SubscribeResult) => void;
            mockSubscribeToStation.mockReturnValue(
                new Promise<SubscribeResult>((resolve) => {
                    resolveSubscribe = resolve;
                })
            );
            const { result } = renderSubscription();

            act(() => result.current.toggle());

            expect(result.current.isSubscribed).toBe(true);
            expect(result.current.isLoading).toBe(true);
            expect(mockToast).not.toHaveBeenCalled();

            await act(async () => resolveSubscribe({ permissionGranted: true }));

            expect(result.current.isSubscribed).toBe(true);
            expect(result.current.isLoading).toBe(false);
        });
    });

    describe("toggle when not subscribed", () => {
        it("subscribes straight away when permission is already granted", async () => {
            const { result } = renderSubscription();

            await act(async () => result.current.toggle());

            expect(mockSubscribeToStation).toHaveBeenCalledWith("ABC123", "Test Station", "Klang");
            expect(result.current.isSubscribed).toBe(true);
            expect(mockToast).toHaveBeenCalledExactlyOnceWith({
                title: "🔔 Subscribed to Test Station",
                description: "You'll receive notifications when this station is rising fast at Warning level, or reaches Danger level",
            });
        });

        it("then offers a Notify Height, which opens its dialog", async () => {
            mockHeightsAvailable = true;
            const heightStation = {
                id: "ABC123", station_name: "Test Station", danger_water_level: 8, normal_water_level: 5, current_levels: null,
            };
            const { result } = renderSubscription({ heightStation });

            await act(async () => result.current.toggle());
            expect(result.current.dialogProps.heightOpen).toBe(false);
            act(() => mockToast.mock.calls[0][0].action.props.onClick());
            expect(result.current.dialogProps.heightOpen).toBe(true);

            const atDanger = renderSubscription({ heightStation, status: "Danger" });
            await act(async () => atDanger.result.current.toggle());
            expect(mockToast.mock.calls[1][0].action).toBeDefined();

            // Nothing to choose below this Danger.
            const none = renderSubscription({ heightStation: { ...heightStation, danger_water_level: null } });
            await act(async () => none.result.current.toggle());
            expect(mockToast.mock.calls[2][0].action).toBeUndefined();
            mockHeightsAvailable = false;
        });

        it("shows the Danger toast when the Status is Danger", async () => {
            const { result } = renderSubscription({ status: "Danger", currentLevel: 9.4 });

            await act(async () => result.current.toggle());

            expect(mockToast).toHaveBeenCalledExactlyOnceWith({
                title: "⚠️ Test Station is currently at Danger level",
                description: "Current level: 9.4m",
            });
        });

        it("words a missing reading as unknown in the Danger toast", async () => {
            const { result } = renderSubscription({ status: "Danger", currentLevel: null });

            await act(async () => result.current.toggle());

            expect(mockToast).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ description: "Current level: unknownm" })
            );
        });

        it.each(["Unknown", "Normal", "Alert", "Warning"] as const)(
            "shows the Subscribed toast when the Status is %s",
            async (status) => {
                const { result } = renderSubscription({ status });

                await act(async () => result.current.toggle());

                expect(mockToast).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ title: "🔔 Subscribed to Test Station" })
                );
            }
        );

        it("opens the iOS install dialog instead of subscribing in an iOS browser tab", async () => {
            mockPushSupport = "ios-install-required";
            const { result } = renderSubscription();
            expect(result.current.dialogProps.iosInstallOpen).toBe(false);

            await act(async () => result.current.toggle());

            expect(result.current.dialogProps.iosInstallOpen).toBe(true);
            expect(result.current.dialogProps.stationId).toBe("ABC123");
            expect(mockSubscribeToStation).not.toHaveBeenCalled();
            expect(mockToast).not.toHaveBeenCalled();

            act(() => result.current.dialogProps.onIosInstallOpenChange(false));

            expect(result.current.dialogProps.iosInstallOpen).toBe(false);
        });

        it("says push isn't available when the browser has no push support", async () => {
            mockPushSupport = "unsupported";
            const { result } = renderSubscription();

            await act(async () => result.current.toggle());

            expect(mockToast).toHaveBeenCalledExactlyOnceWith({
                title: "Notifications not available",
                description: "This browser can't receive push notifications.",
            });
            expect(mockSubscribeToStation).not.toHaveBeenCalled();
        });

        it("says notifications are blocked, without subscribing, when permission is denied", async () => {
            setPermission("denied");
            const { result } = renderSubscription();

            await act(async () => result.current.toggle());

            expect(mockToast).toHaveBeenCalledExactlyOnceWith(BLOCKED_TOAST);
            expect(mockSubscribeToStation).not.toHaveBeenCalled();
            expect(result.current.isSubscribed).toBe(false);
        });

        it("asks first when permission is undecided, and subscribes on confirm", async () => {
            setPermission("default");
            const { result } = renderSubscription();
            expect(result.current.dialogProps.permissionOpen).toBe(false);

            await act(async () => result.current.toggle());

            expect(result.current.dialogProps.permissionOpen).toBe(true);
            expect(mockSubscribeToStation).not.toHaveBeenCalled();

            await act(async () => {
                result.current.dialogProps.onPermissionConfirm();
                result.current.dialogProps.onPermissionOpenChange(false);
            });

            expect(result.current.dialogProps.permissionOpen).toBe(false);
            expect(mockSubscribeToStation).toHaveBeenCalledWith("ABC123", "Test Station", "Klang");
            expect(result.current.isSubscribed).toBe(true);
            expect(mockToast).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ title: "🔔 Subscribed to Test Station" })
            );
        });

        it.each(["default", "granted", "denied"] as const)(
            "refuses at the limit, without asking for permission, when permission is %s (#141)",
            async (permission) => {
                setPermission(permission);
                mockHasRoomForSubscription.mockReturnValue(false);
                const { result } = renderSubscription();

                await act(async () => result.current.toggle());

                expect(mockToast).toHaveBeenCalledExactlyOnceWith(LIMIT_TOAST);
                expect(result.current.dialogProps.permissionOpen).toBe(false);
                expect(mockSubscribeToStation).not.toHaveBeenCalled();
                expect(result.current.isSubscribed).toBe(false);
            }
        );

        it("reverts and explains the limit when the service refuses, e.g. after another tab subscribed", async () => {
            mockSubscribeToStation.mockResolvedValue({ permissionGranted: false, reason: "limit-reached" });
            const { result } = renderSubscription();

            await act(async () => result.current.toggle());

            expect(result.current.isSubscribed).toBe(false);
            expect(mockToast).toHaveBeenCalledExactlyOnceWith(LIMIT_TOAST);
        });

        it("reverts and says notifications are blocked when the subscribe is denied", async () => {
            mockSubscribeToStation.mockResolvedValue({ permissionGranted: false, reason: "denied" });
            const { result } = renderSubscription();

            await act(async () => result.current.toggle());

            expect(result.current.isSubscribed).toBe(false);
            expect(mockToast).toHaveBeenCalledExactlyOnceWith(BLOCKED_TOAST);
        });

        it.each([
            ["fails", () => mockSubscribeToStation.mockResolvedValue({ permissionGranted: false, reason: "unavailable" })],
            ["throws", () => mockSubscribeToStation.mockRejectedValue(new Error("OneSignal down"))],
        ])("reverts and says setup didn't work when the subscribe %s", async (_, arrange) => {
            arrange();
            const { result } = renderSubscription();

            await act(async () => result.current.toggle());

            expect(result.current.isSubscribed).toBe(false);
            expect(result.current.isLoading).toBe(false);
            expect(mockToast).toHaveBeenCalledExactlyOnceWith({
                title: "Notifications not turned on",
                description: "We couldn't set up notifications on this device. Please try again.",
            });
        });
    });

    describe("toggle when subscribed", () => {
        beforeEach(() => mockIsSubscribedToStation.mockReturnValue(true));

        it("unsubscribes and says so", async () => {
            const { result } = renderSubscription();

            await act(async () => result.current.toggle());

            expect(mockUnsubscribeFromStation).toHaveBeenCalledWith("ABC123");
            expect(mockSubscribeToStation).not.toHaveBeenCalled();
            expect(result.current.isSubscribed).toBe(false);
            expect(result.current.isLoading).toBe(false);
            expect(mockToast).toHaveBeenCalledExactlyOnceWith({
                title: "🔕 Unsubscribed from Test Station",
                description: "You'll no longer receive notifications for this station",
            });
        });

        it("goes back to the stored state when unsubscribing throws", async () => {
            mockUnsubscribeFromStation.mockRejectedValue(new Error("OneSignal down"));
            const { result } = renderSubscription();

            await act(async () => result.current.toggle());

            expect(result.current.isSubscribed).toBe(true);
            expect(result.current.isLoading).toBe(false);
        });
    });

    describe("isBlocked", () => {
        it.each([
            ["denied", true],
            ["default", false],
            ["granted", false],
        ] as const)("with permission %s is %s", (permission, expected) => {
            setPermission(permission);

            expect(renderSubscription().result.current.isBlocked).toBe(expected);
        });

        it("is false when the browser has no Notification API", () => {
            vi.stubGlobal("Notification", undefined);

            expect(renderSubscription().result.current.isBlocked).toBe(false);
        });
    });
});
