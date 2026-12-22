/**
 * The Snapshot contract: the shape of the four files every publisher writes and every
 * reader reads (#117). The Worker, the Standby, the web app and the edge functions all
 * import these types from here. Don't declare a local copy; `Pick` from these instead.
 *
 * The Worker's output is the source of truth: change what it publishes and this file
 * together.
 *
 * Types only, so it loads anywhere. Workers reach it through `workers/src/shared.ts`.
 */
import type { PublishedStation, PublishedStationCamera } from "./stationRules";

export type { PublishedStation, PublishedStationCamera };

/** Each file is served as `{name}.json`. */
export type SnapshotFileName = "stations" | "cameras" | "trends" | "meta";

/** Wraps every file except `meta.json`. */
export interface SnapshotEnvelope<T> {
    generatedAt: string;
    items: T;
}

/** A camera as published in `cameras.json`. */
export interface PublishedCamera {
    /** Same value as `jps_camera_id`. */
    id: string;
    jps_camera_id: string;
    camera_name: string;
    /** JPS's own URL for the live frame. Empty when JPS has none. */
    img_url: string;
    districts: { name: string };
    /** JPS id of the Station this camera watches, when known. */
    station_id: string | null;
    /** When the mirrored frame was taken; null until the first one is mirrored. */
    captured_at: string | null;
}

/** One Reading in a Station's Trend. */
export interface TrendPoint {
    timestamp: number;
    currentLevel: number;
    alertLevel: number;
    recordedAt: string;
}

/** Trends keyed by JPS station id. */
export type Trends = Record<string, TrendPoint[]>;

export type SyncStatus = "ok" | "upstream_error";

/** `meta.json`, which has no envelope. */
export interface SnapshotMeta {
    syncedAt: string | null;
    attemptedAt: string;
    jpsLastUpdate: string | null;
    status: SyncStatus;
    failingSince?: string;
    error?: string;
    /**
     * Set only by the Standby. The Worker builds meta.json from scratch, so its next
     * write drops it: its presence means the Worker has not published since the Standby
     * took over.
     */
    publisher?: "standby";
}

export type StationsSnapshot = SnapshotEnvelope<PublishedStation[]>;
export type CamerasSnapshot = SnapshotEnvelope<PublishedCamera[]>;
export type TrendsSnapshot = SnapshotEnvelope<Trends>;
