// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
    buildDataFiles,
    buildMetaFile,
    cameraImageKey,
    metaFromSyncState,
    SNAPSHOT_KEYS,
} from "../snapshotBuilder";
import type { PublishedCamera, PublishedStation, TrendPoint } from "../../lib/snapshotContract";

const station: PublishedStation = {
    id: "101",
    station_name: "Sungai Test",
    station_status: true,
    latitude: 3.25,
    longitude: 101.65,
    normal_water_level: 10,
    alert_water_level: 20,
    warning_water_level: 30,
    danger_water_level: 40,
    districts: { name: "GOMBAK" },
    current_levels: { current_level: 12.5, updated_at: "2026-08-29T07:45:00.000Z", alert_level: "0" },
    cameras: null,
};
const camera: PublishedCamera = {
    id: "2",
    jps_camera_id: "2",
    camera_name: "Batu Caves",
    img_url: "",
    districts: { name: "GOMBAK" },
    station_id: null,
    captured_at: null,
};
const point: TrendPoint = {
    timestamp: 1,
    currentLevel: 12.5,
    alertLevel: 0,
    recordedAt: "1970-01-01T00:00:00.001Z",
};

describe("buildDataFiles", () => {
    it("emits trends, cameras, stations in that order with a generatedAt envelope", () => {
        const files = buildDataFiles({
            stations: [station],
            cameras: [camera],
            trends: { "101": [point] },
            generatedAt: "2026-08-29T08:00:00.000Z",
        });
        expect(files.map((f) => f.key)).toEqual([
            SNAPSHOT_KEYS.trends,
            SNAPSHOT_KEYS.cameras,
            SNAPSHOT_KEYS.stations,
        ]);
        expect(JSON.parse(files[2].body)).toEqual({
            generatedAt: "2026-08-29T08:00:00.000Z",
            items: [station],
        });
        expect(JSON.parse(files[0].body).items).toEqual({ "101": [point] });
    });
});

describe("buildMetaFile", () => {
    it("serialises meta and omits undefined optional fields", () => {
        const file = buildMetaFile({
            syncedAt: "2026-08-29T08:00:00.000Z",
            attemptedAt: "2026-08-29T08:05:00.000Z",
            jpsLastUpdate: "2026-08-29T07:45:00.000Z",
            status: "ok",
        });
        expect(file.key).toBe("meta.json");
        expect(JSON.parse(file.body)).toEqual({
            syncedAt: "2026-08-29T08:00:00.000Z",
            attemptedAt: "2026-08-29T08:05:00.000Z",
            jpsLastUpdate: "2026-08-29T07:45:00.000Z",
            status: "ok",
        });
    });
});

describe("metaFromSyncState", () => {
    it("maps a sync-state row to meta", () => {
        expect(
            metaFromSyncState(
                {
                    lastSyncedAt: "A",
                    lastAttemptAt: "B",
                    lastJpsUpdate: "C",
                    lastStatus: "upstream_error",
                    failingSince: "D",
                    lastError: "HTTP 503",
                },
                "ignored"
            )
        ).toEqual({
            syncedAt: "A",
            attemptedAt: "B",
            jpsLastUpdate: "C",
            status: "upstream_error",
            failingSince: "D",
            error: "HTTP 503",
        });
    });

    it("produces an upstream_error meta when no row exists yet", () => {
        expect(metaFromSyncState(null, "2026-08-29T08:05:00.000Z")).toEqual({
            syncedAt: null,
            attemptedAt: "2026-08-29T08:05:00.000Z",
            jpsLastUpdate: null,
            status: "upstream_error",
            error: "No sync has completed yet",
        });
    });
});

describe("cameraImageKey", () => {
    it("builds cam/{id}.jpg", () => {
        expect(cameraImageKey("42")).toBe("cam/42.jpg");
    });

    // The key is interpolated into the R2 request URL, and URL parsing collapses
    // `..` — so without this guard `cam/../stations.json.jpg` resolves to
    // `stations.json.jpg` and clobbers the public snapshot the app reads.
    it("rejects ids that would escape the cam/ prefix", () => {
        for (const unsafe of ["../stations.json", "../meta.json", "..", "a/b", "42/../../x"]) {
            expect(() => cameraImageKey(unsafe)).toThrow(/unsafe camera id/i);
        }
    });

    it("rejects ids that are not bare integers", () => {
        for (const unsafe of ["", "abc", "-1", "1e3", "42 ", "12345678901"]) {
            expect(() => cameraImageKey(unsafe)).toThrow(/unsafe camera id/i);
        }
    });
});
