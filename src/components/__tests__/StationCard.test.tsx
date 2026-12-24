import { act, render, screen, fireEvent } from "@testing-library/react";
import StationCard from "@/components/StationCard";

// The real hook runs; only the notification service behind it is faked
const mockSubscribe = vi.fn();
const mockUnsubscribe = vi.fn();
let mockIsSubscribed = false;

vi.mock("@/services/notificationService", () => ({
    subscribeToStation: (...args: unknown[]) => mockSubscribe(...args),
    unsubscribeFromStation: (...args: unknown[]) => mockUnsubscribe(...args),
    isSubscribedToStation: () => mockIsSubscribed,
    hasRoomForSubscription: () => true,
    MAX_SUBSCRIPTIONS: 6,
}));

// Mock MicroTrendChart to keep the Snapshot store out of these tests
vi.mock("@/components/MicroTrendChart", () => ({
    default: () => <div data-testid="micro-trend-chart" />,
}));

// Same for RateOfRise; the station list route tests cover the real one on the card
vi.mock("@/components/RateOfRise", () => ({
    default: () => null,
}));

// Mock WaterLevelGauge
vi.mock("@/components/WaterLevelGauge", () => ({
    default: () => <div data-testid="water-level-gauge" />,
}));

// Mock NotificationPermissionDialog
vi.mock("@/components/NotificationPermissionDialog", () => ({
    default: () => null,
}));

// Mock IosInstallDialog so tests can see when it is opened
vi.mock("@/components/IosInstallDialog", () => ({
    default: ({ open }: { open: boolean }) =>
        open ? <div data-testid="ios-install-dialog" /> : null,
}));

// jsdom has no push support; tests choose the platform explicitly
let mockPushSupport: "supported" | "ios-install-required" | "unsupported" = "supported";
vi.mock("@/utils/pushSupport", () => ({
    getPushSupport: () => mockPushSupport,
    canReceivePush: () => mockPushSupport === "supported",
}));

// Mock haptics
vi.mock("@/utils/haptics", () => ({
    haptics: { select: vi.fn() },
}));

// Mock Notification API (not available in jsdom)
Object.defineProperty(globalThis, 'Notification', {
    value: { permission: 'granted' },
    writable: true,
});

const mockStation = {
    id: "101",
    station_name: "Test Station",
    latitude: 3.1,
    longitude: 101.5,
    districts: { name: "Test District" },
    current_levels: {
        current_level: 5.2,
        updated_at: "2024-01-01T00:00:00Z",
        alert_level: "1",
    },
    cameras: null,
    normal_water_level: 3.0,
    alert_water_level: 5.0,
    warning_water_level: 7.0,
    danger_water_level: 9.0,
    station_status: true,
};

describe("StationCard - Bell Icon", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockSubscribe.mockResolvedValue({ permissionGranted: true });
        mockUnsubscribe.mockResolvedValue(undefined);
        mockIsSubscribed = false;
        mockPushSupport = "supported";
    });

    it("renders a bell icon button", () => {
        render(
            <StationCard
                station={mockStation}
                isSelected={false}
                onSelect={vi.fn()}
            />
        );

        const bellButton = screen.getByRole("button", {
            name: /notification/i,
        });
        expect(bellButton).toBeInTheDocument();
    });

    it("bell icon shows outline/inactive state (Bell) when not subscribed", () => {
        mockIsSubscribed = false;

        render(
            <StationCard
                station={mockStation}
                isSelected={false}
                onSelect={vi.fn()}
            />
        );

        const bellButton = screen.getByRole("button", {
            name: /notification/i,
        });
        expect(bellButton).toHaveAttribute("data-subscribed", "false");
    });

    it("bell icon shows filled/active state (BellRing) when station is subscribed", () => {
        mockIsSubscribed = true;

        render(
            <StationCard
                station={mockStation}
                isSelected={false}
                onSelect={vi.fn()}
            />
        );

        const bellButton = screen.getByRole("button", {
            name: /notification/i,
        });
        expect(bellButton).toHaveAttribute("data-subscribed", "true");
    });

    it("clicking bell calls subscribe when not subscribed", async () => {
        mockIsSubscribed = false;

        render(
            <StationCard
                station={mockStation}
                isSelected={false}
                onSelect={vi.fn()}
            />
        );

        const bellButton = screen.getByRole("button", {
            name: /notification/i,
        });
        await act(async () => fireEvent.click(bellButton));

        expect(mockSubscribe).toHaveBeenCalled();
    });

    it("shows Add-to-Home-Screen instructions instead of subscribing in an iOS browser tab", () => {
        mockPushSupport = "ios-install-required";

        render(
            <StationCard
                station={mockStation}
                isSelected={false}
                onSelect={vi.fn()}
            />
        );

        fireEvent.click(screen.getByRole("button", { name: /notification/i }));

        expect(screen.getByTestId("ios-install-dialog")).toBeInTheDocument();
        expect(mockSubscribe).not.toHaveBeenCalled();
    });

    it("does not subscribe when the browser has no push support", () => {
        mockPushSupport = "unsupported";

        render(
            <StationCard
                station={mockStation}
                isSelected={false}
                onSelect={vi.fn()}
            />
        );

        fireEvent.click(screen.getByRole("button", { name: /notification/i }));

        expect(mockSubscribe).not.toHaveBeenCalled();
        expect(screen.queryByTestId("ios-install-dialog")).not.toBeInTheDocument();
    });

    it("clicking bell calls unsubscribe when subscribed", async () => {
        mockIsSubscribed = true;

        render(
            <StationCard
                station={mockStation}
                isSelected={false}
                onSelect={vi.fn()}
            />
        );

        const bellButton = screen.getByRole("button", {
            name: /notification/i,
        });
        await act(async () => fireEvent.click(bellButton));

        expect(mockUnsubscribe).toHaveBeenCalled();
    });

    it("bell click does NOT trigger the card's onSelect handler (stopPropagation)", async () => {
        const mockOnSelect = vi.fn();

        render(
            <StationCard
                station={mockStation}
                isSelected={false}
                onSelect={mockOnSelect}
            />
        );

        const bellButton = screen.getByRole("button", {
            name: /notification/i,
        });
        await act(async () => fireEvent.click(bellButton));

        expect(mockOnSelect).not.toHaveBeenCalled();
    });
});
