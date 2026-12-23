import { describe, it, expect } from "vitest";
import { buildNotificationPayload, stationsToNotify, type NotifiableStation } from "../notify";

// Sending, the cooldown and its failure rules are tested through the Publish Cycle
// (publishCycle.node.test.ts), which runs them for both publishers.

const NOW = Date.parse("2026-09-06T12:00:00.000Z");

const station = (over: Partial<NotifiableStation> & { alert?: string; ageMs?: number } = {}): NotifiableStation => ({
    id: over.id ?? "160",
    station_name: over.station_name ?? "SAUJANA AMAN",
    station_status: over.station_status ?? true,
    current_levels: over.current_levels !== undefined ? over.current_levels : {
        current_level: 8.1,
        alert_level: over.alert ?? "3",
        updated_at: new Date(NOW - (over.ageMs ?? 60_000)).toISOString(),
    },
});

describe("stationsToNotify", () => {
    it("selects only stations at danger", () => {
        const picked = stationsToNotify(
            [station({ id: "160", alert: "3" }), station({ id: "161", alert: "2" })], NOW
        );
        expect(picked.map((s) => s.id)).toEqual(["160"]);
    });

    it("ignores a danger reading older than 45 minutes", () => {
        // JPS keeps serving a station's last reading after its telemetry dies. Without
        // this, a gauge that flatlined above danger would re-alert hourly forever and
        // train people to ignore the alerts that matter.
        expect(stationsToNotify([station({ ageMs: 46 * 60_000 })], NOW)).toHaveLength(0);
        expect(stationsToNotify([station({ ageMs: 44 * 60_000 })], NOW)).toHaveLength(1);
    });

    it("never notifies for an Offline Station, even at Danger with a recent Reading", () => {
        // Offline Stations are published (ADR-0001, #110), so this rule is all that
        // keeps them silent.
        expect(stationsToNotify([station({ station_status: false, ageMs: 60_000 })], NOW)).toHaveLength(0);
    });

    it("ignores a Danger Reading with an unparseable time (#100)", () => {
        const s = station();
        s.current_levels!.updated_at = "";
        expect(stationsToNotify([s], NOW)).toHaveLength(0);
    });

    it("ignores stations with no reading at all", () => {
        expect(stationsToNotify([station({ current_levels: null })], NOW)).toHaveLength(0);
    });
});

describe("buildNotificationPayload", () => {
    it("targets subscribers by station tag and deep-links to the station", () => {
        const p = buildNotificationPayload({
            appId: "app", stationId: "160", stationName: "SAUJANA AMAN", siteUrl: "https://x.test", sentAt: NOW,
        });
        expect(p.filters).toEqual([{ field: "tag", key: "station_160", value: "true", relation: "=" }]);
        expect(new URL(p.url).pathname).toBe("/stations/160");
        expect(p.contents.en).toContain("SAUJANA AMAN");
    });

    it("carries the attribution params the web app reads to fire alert_opened (#119)", () => {
        // Names must match ALERT_URL_PARAMS in src/lib/analytics.ts.
        const p = buildNotificationPayload({
            appId: "app", stationId: "160", stationName: "SAUJANA AMAN", siteUrl: "https://x.test", sentAt: NOW,
        });
        const params = new URL(p.url).searchParams;
        expect(params.get("src")).toBe("alert");
        expect(params.get("level")).toBe("3");
        expect(params.get("sent")).toBe(String(NOW));
    });
});
