import { describe, it, expect } from "vitest";
import { passesOfflineFilter } from "@/lib/offlineFilter";

const online = { id: "160", station_status: true };
const offline = { id: "999", station_status: false };

describe("passesOfflineFilter (ADR-0001)", () => {
    it("hides an Offline Station by default", () => {
        expect(passesOfflineFilter(offline, { showOffline: false, subscribedIds: [] })).toBe(false);
    });

    it("always shows an online Station", () => {
        expect(passesOfflineFilter(online, { showOffline: false, subscribedIds: [] })).toBe(true);
    });

    it("shows an Offline Station when show offline is on", () => {
        expect(passesOfflineFilter(offline, { showOffline: true, subscribedIds: [] })).toBe(true);
    });

    it("always shows an Offline Station to its subscriber, even with show offline off", () => {
        expect(passesOfflineFilter(offline, { showOffline: false, subscribedIds: ["999"] })).toBe(true);
    });

    it("does not let another Station's Subscription through", () => {
        expect(passesOfflineFilter(offline, { showOffline: false, subscribedIds: ["160"] })).toBe(false);
    });
});
