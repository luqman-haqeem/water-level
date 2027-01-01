/**
 * The pure, runtime-agnostic modules the Worker shares with the Standby and the web app.
 *
 * They still physically live under `convex/`. Duplicating them would let the copies drift
 * silently, so the coupling is funnelled through this one file: Phase 7 (#113) relocates
 * the sources and only these import paths change. Nothing else in `workers/` reaches into
 * `convex/`.
 *
 * Every module below is dependency-free — no `convex/values`, no `_generated` — which
 * is what makes them portable at all. That property is self-enforcing: adding a Convex
 * import to any of them breaks the Worker bundle, and the Worker suite fails to build.
 */
export type {
    CamerasSnapshot,
    PublishedCamera,
    PublishedStation,
    PublishedStationCamera,
    SnapshotEnvelope,
    SnapshotMeta,
    StationsSnapshot,
    SyncStatus,
    TrendPoint,
    Trends,
    TrendsSnapshot,
} from "../../convex/lib/snapshotContract";

export { convertJpsDateToIso, parseJpsDateToIso } from "../../convex/sync/jpsDate";

export {
    type DistrictStamp,
    computeJpsFingerprint,
    fingerprintToRecord,
    latestJpsUpdate,
} from "../../convex/sync/changeDetection";

export {
    SNAPSHOT_KEYS,
    JSON_CACHE_CONTROL,
    IMAGE_CACHE_CONTROL,
    cameraImageKey,
    type SnapshotFile,
    type SyncStateLike,
    buildDataFiles,
    buildMetaFile,
    serializeEnvelope,
    metaFromSyncState,
} from "../../convex/sync/snapshotBuilder";

export { type FetchRetryOptions, fetchWithRetry } from "../../convex/lib/fetchWithRetry";

export {
    ALERT_LEVEL,
    type StationThresholds,
    parseThreshold,
    classifyByThresholds,
    computeAlertLevel,
} from "../../convex/lib/alertLevel";

export {
    READING_STALE_AFTER_MS,
    STATUS_LABEL,
    type Status,
    type StationEvaluation,
    type StationRulesInput,
    type ThresholdDistance,
    evaluateStation,
    isReadingStale,
    parseStatus,
    statusLevel,
} from "../../convex/lib/stationRules";

export { type RateOfRise, describeRateOfRise, formatMetres, lastConfirmedReading, rateOfRise } from "../../convex/lib/rateOfRise";

export { checkHeight } from "../../convex/lib/notifyHeight";

export { calculateDistance } from "../../convex/lib/distance";

export { TRENDS_WINDOW_MS } from "../../convex/lib/retention";
