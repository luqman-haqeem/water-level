import {
    JSON_CACHE_CONTROL,
    SNAPSHOT_KEYS,
    buildMetaFile,
    computeJpsFingerprint,
    fingerprintToRecord,
    latestJpsUpdate,
    metaFromSyncState,
    serializeEnvelope,
    type PublishedStation,
    type SnapshotMeta,
    type Trends,
} from "./shared";
import { computeOverallStatus, fetchAllDistricts, fetchSummary, type RetryOverrides } from "./jps";
import { buildStations } from "./stationMapper";
import { SYNC_STATE_KEY, nextSyncState, readSyncState, writeSyncState, type RecordArgs, type SyncStateRow } from "./syncState";
import { appendTrends, readTrends } from "./trends";
import { coordinatesFromStations, fetchCoordinates, mergeCoordinates, readPublishedStations } from "./coordinates";
import { mergeStations, reusedStations, shouldFetchCoordinates } from "./districtPlan";
import { readCameras, type SnapshotReader } from "./snapshotFiles";
import { indexCamerasByStation } from "./stationCameras";
import { UNSENT_KEY, UNSENT_TTL_SECONDS, readUnsent, sendNotifications, writeUnsent, type OneSignalConfig } from "./notify";
import { HEIGHTS_RETRY_KEY, sendHeightNotifications, type OfficialState } from "./notifyHeights";
import type { HeightStore } from "./heightStore";
import { RISES_KEY, dueNotifications, readRises } from "./rises";
import { HISTORY_CACHE_CONTROL, buildHistoryFile } from "./history";
import type { FetchLike, SnapshotStore, StateStore } from "./ports";

/**
 * The Publish Cycle (#115): one attempt by a publisher to fetch JPS data and publish the
 * Snapshot, ending with its meta and then any Notifications.
 *
 * Both publishers run this, the Worker (Primary) and the Convex Standby, so a fix lands
 * in both at once. They differ only in how they bind the ports and in
 * `config.publisher`; whether the Standby should run at all is its adapter's business
 * (`decideStandby`), not the cycle's.
 *
 * Order: summary → change detection → Districts (a failed District keeps its last
 * published Stations) → coordinates (at most daily) → Trends → data files → state →
 * `meta.json` → Notifications → Notify Heights → History.
 *
 * A Notification that could not be sent is retried by the following cycles, including
 * those that publish nothing new, until it is sent or its Reading is Stale.
 *
 * Storage failures never throw out of the cycle. They are logged and listed in
 * `writeFailures`, by these rules:
 *
 * - A data file write fails: stop there. No state, no meta, no Notifications, no
 *   History. meta.json keeps describing the last complete Snapshot, the fingerprint is
 *   not recorded, so the next cycle redoes the work, and a Notification never points at
 *   data the app cannot load.
 * - The state cannot be read: publish anyway as if there were no previous state, but
 *   send no Notifications. Without knowing what was already sent, every cycle would re-send
 *   (ADR-0003). Notify Heights still go out: what was sent for those is in their own
 *   database. Only one that Danger may cover waits.
 * - The Notify Heights cannot be read: those wait for a later cycle. They live in their own
 *   database (ADR-0005), so the official Notifications are not affected.
 * - meta, state or History writes fail: carry on. The data is already safe.
 */

export interface CycleConfig {
    jpsBaseUrl: string;
    siteUrl: string;
    /** Absent when OneSignal is not configured: Notifications are skipped with a warning. */
    oneSignal?: OneSignalConfig;
    /** Only the Standby marks meta.json; the Primary leaves the field out. */
    publisher: "primary" | "standby";
}

/** The env vars both publishers configure the cycle with, under the same names. */
export interface CycleEnv {
    JPS_BASE_URL: string;
    SITE_URL?: string;
    ONESIGNAL_APP_ID?: string;
    ONESIGNAL_REST_API_KEY?: string;
}

/** The cycle's config from a publisher's env. OneSignal needs both of its vars. */
export function cycleConfigFromEnv(env: CycleEnv, publisher: CycleConfig["publisher"]): CycleConfig {
    const { ONESIGNAL_APP_ID: appId, ONESIGNAL_REST_API_KEY: restApiKey } = env;
    return {
        jpsBaseUrl: env.JPS_BASE_URL,
        siteUrl: env.SITE_URL ?? "",
        oneSignal: appId && restApiKey ? { appId, restApiKey } : undefined,
        publisher,
    };
}

export interface CyclePorts {
    snapshot: SnapshotStore;
    state: StateStore;
    /** People's Notify Heights. Absent: only the official Notifications are sent. */
    heights?: HeightStore;
    /** Used for JPS and OneSignal alike. */
    fetch: FetchLike;
    config: CycleConfig;
    /** Injectable clock, so tests can pin `generatedAt` and the trend window. */
    now?: () => number;
    /** Retry overrides; tests use them to skip the 5 s backoff. */
    retry?: RetryOverrides;
}

/**
 * - `published`: new data files were written, and meta.json after them unless it is in
 *   `writeFailures`.
 * - `write_failed`: new data was built but a data file could not be written, so the
 *   cycle stopped; the app still shows the previous Snapshot.
 * - `unchanged`: JPS has nothing new since the last recorded fingerprint; only meta.
 * - `upstream_error`: the summary failed or every District did; only meta.
 */
export type CycleOutcome = "published" | "write_failed" | "unchanged" | "upstream_error";

export interface CycleResult {
    outcome: CycleOutcome;
    attemptedAt: string;
    stationsCount: number;
    /** DANGER / WARNING / ALERT / NORMAL across the summary; null without one. */
    overallStatus: string | null;
    /** Names of the Districts whose fetch failed this cycle. */
    failedDistricts: string[];
    notifications: { sent: number; skipped: number };
    /** Messages sent for Notify Heights, on top of `notifications`. */
    heightsSent: number;
    /** Keys (Snapshot objects or state keys) that could not be written. */
    writeFailures: string[];
    error?: string;
}

/**
 * The result as the one line each adapter logs after its own prefix. `wrangler tail` and
 * Convex log searches match on this text, so its format is pinned by test.
 */
export function describeCycle(result: CycleResult): string {
    return (
        `outcome=${result.outcome} stations=${result.stationsCount} ` +
        `status=${result.overallStatus ?? "UNKNOWN"} failedDistricts=${result.failedDistricts.length} ` +
        `notified=${result.notifications.sent} skipped=${result.notifications.skipped}` +
        `${result.heightsSent ? ` heights=${result.heightsSent}` : ""}` +
        `${result.writeFailures.length ? ` writeFailures=${result.writeFailures.join(",")}` : ""}` +
        `${result.error ? ` error=${result.error}` : ""}`
    );
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runPublishCycle(ports: CyclePorts): Promise<CycleResult> {
    const { snapshot, state, config } = ports;
    const now = ports.now ?? Date.now;
    const retry: RetryOverrides = { ...ports.retry, fetchImpl: ports.fetch };
    const attemptedAt = new Date(now()).toISOString();
    const reader: SnapshotReader = {
        async get(key) {
            const body = await snapshot.get(key);
            return body === null ? null : { text: async () => body };
        },
    };

    const writeFailures: string[] = [];
    const result = (fields: Partial<CycleResult> & Pick<CycleResult, "outcome">): CycleResult => ({
        attemptedAt,
        stationsCount: 0,
        overallStatus: null,
        failedDistricts: [],
        notifications: { sent: 0, skipped: 0 },
        heightsSent: 0,
        writeFailures,
        ...fields,
    });

    /** Writes one Snapshot object; false (logged, recorded) when it fails. */
    async function put(key: string, body: string, cacheControl = JSON_CACHE_CONTROL): Promise<boolean> {
        try {
            await snapshot.put(key, body, { contentType: "application/json", cacheControl });
            return true;
        } catch (error) {
            console.error(`Snapshot write failed for ${key}: ${message(error)}`);
            writeFailures.push(key);
            return false;
        }
    }

    // Read state before the data, so a concurrent publish cannot make `meta.json`
    // describe a snapshot this cycle has not written yet.
    let previous: SyncStateRow | null = null;
    let stateReadable = true;
    try {
        previous = await readSyncState(state);
    } catch (error) {
        stateReadable = false;
        console.error(
            `Sync state unreadable; publishing as if there were none, without official Notifications: ${message(error)}`
        );
    }

    async function record(args: RecordArgs): Promise<SyncStateRow> {
        const next = nextSyncState(previous, args);
        try {
            await writeSyncState(state, next);
        } catch (error) {
            console.error(`Sync state write failed: ${message(error)}`);
            writeFailures.push(SYNC_STATE_KEY);
        }
        return next;
    }

    async function publishMeta(row: SyncStateRow): Promise<void> {
        const meta: SnapshotMeta = metaFromSyncState(row, attemptedAt);
        if (config.publisher === "standby") meta.publisher = "standby";
        const file = buildMetaFile(meta);
        await put(file.key, file.body);
    }

    async function notify(stations: PublishedStation[], trends: Trends, only?: string[]) {
        const { sent, skipped, recorded, unsent, rises } = await sendNotifications(
            stations,
            trends,
            { state, fetch: ports.fetch, oneSignal: config.oneSignal, siteUrl: config.siteUrl, now },
            only
        );
        if (!recorded) writeFailures.push(RISES_KEY);
        return { counts: { sent, skipped }, official: { rises, unsent } };
    }

    async function recordUnsent(ids: string[]): Promise<void> {
        try {
            await writeUnsent(state, ids);
        } catch (error) {
            console.error(`Unsent Notifications not recorded, so not retried: ${message(error)}`);
            writeFailures.push(UNSENT_KEY);
        }
    }

    /**
     * For cycles that publish no new Stations: retries what earlier cycles could not send,
     * against the published Snapshot. It is only read when there is something to retry.
     */
    async function retryUnsent(): Promise<Pick<CycleResult, "notifications" | "heightsSent">> {
        const retried = { notifications: { sent: 0, skipped: 0 }, heightsSent: 0 };
        if (!stateReadable || !config.oneSignal) return retried;
        let official: OfficialState | null = null;
        try {
            const ids = await readUnsent(state);
            if (ids.length > 0) {
                const published = (await readPublishedStations(reader)) ?? [];
                const { counts, ...rest } = await notify(published, await readTrends(reader), ids);
                official = rest.official;
                retried.notifications = counts;
                await recordUnsent(official.unsent);
            }
        } catch (error) {
            console.error(`Unsent Notifications not retried this cycle: ${message(error)}`);
            return retried;
        }
        try {
            if (ports.heights && (await state.get(HEIGHTS_RETRY_KEY))) {
                const published = (await readPublishedStations(reader)) ?? [];
                official ??= { rises: await readRises(state), unsent: [] };
                retried.heightsSent = await notifyHeights(published, await readTrends(reader), official, true);
            }
        } catch (error) {
            console.error(`Notify Heights not retried this cycle: ${message(error)}`);
        }
        return retried;
    }

    /** Sends what people's Notify Heights call for. Never throws: the official ones come first. */
    async function notifyHeights(
        stations: PublishedStation[], trends: Trends, official: OfficialState, wasRetry = false
    ): Promise<number> {
        if (!ports.heights) return 0;
        const { sent, retry: owed, recorded } = await sendHeightNotifications(
            stations, trends, official, ports.heights,
            { state, fetch: ports.fetch, oneSignal: config.oneSignal, siteUrl: config.siteUrl, now }
        );
        if (!recorded) writeFailures.push("notify_heights");
        if (owed || wasRetry) {
            try {
                await state.put(HEIGHTS_RETRY_KEY, owed ? "1" : "", { ttlSeconds: UNSENT_TTL_SECONDS });
            } catch (error) {
                console.error(`Notify Heights retry not recorded: ${message(error)}`);
                writeFailures.push(HEIGHTS_RETRY_KEY);
            }
        }
        return sent;
    }

    /** Records the outage and writes only meta.json; the last good data stays. */
    async function upstreamError(error: string, fields: Partial<CycleResult> = {}): Promise<CycleResult> {
        await publishMeta(await record({ attemptedAt, status: "upstream_error", error }));
        return result({ outcome: "upstream_error", error, ...(await retryUnsent()), ...fields });
    }

    // 1. Summary — the only fetch whose failure aborts the cycle by itself.
    let summary;
    try {
        summary = await fetchSummary(config.jpsBaseUrl, retry);
    } catch (error) {
        console.error(`JPS summary fetch failed: ${message(error)}`);
        return upstreamError(message(error));
    }

    // 2. Change detection. JPS updates irregularly — every 15 min nominally, but
    // hours apart under load — so most cycles find nothing new and must not rewrite.
    const stamps = summary.map((d) => ({ districtId: d.districtId, allLastUpdated: d.allLastUpdated }));
    const fingerprint = computeJpsFingerprint(stamps);
    const jpsLastUpdate = latestJpsUpdate(stamps) ?? undefined;
    const overallStatus = computeOverallStatus(summary);

    if (previous && previous.lastJpsFingerprint === fingerprint) {
        await publishMeta(await record({ attemptedAt, status: "ok", fingerprint, jpsLastUpdate }));
        return result({ outcome: "unchanged", overallStatus, ...(await retryUnsent()) });
    }

    // 3. Every district, plus the coordinate index at most daily (districtPlan.ts).
    // stations.json serves both the coordinate fallback and a failed district's last
    // good stations.
    const published = await readPublishedStations(reader);
    const wantCoordinates = shouldFetchCoordinates(previous, published, now());

    // The coordinate index fails independently of the readings, so it must not be able
    // to take the cycle down.
    const [districts, coordinates] = await Promise.all([
        fetchAllDistricts(config.jpsBaseUrl, summary, retry),
        wantCoordinates
            ? fetchCoordinates(config.jpsBaseUrl, retry).catch((error) => {
                  console.warn(`Station index fetch failed, reusing published coordinates: ${error}`);
                  return null;
              })
            : Promise.resolve(null),
    ]);
    const failed = districts.filter((d) => d.error);
    const failedDistricts = failed.map((d) => d.districtName);

    // Every district failed: JPS answered the summary but served nothing else. That is
    // an upstream outage, not a successful cycle — publishing here would at best repeat
    // the last snapshot and at worst (nothing to fall back on) blank the app.
    if (summary.length > 0 && failed.length === summary.length) {
        const error = `All ${summary.length} district fetches failed`;
        console.error(error);
        return upstreamError(error, { overallStatus, failedDistricts });
    }
    if (failed.length > 0) {
        console.warn(
            `${failed.length} district fetch(es) failed; keeping their last Stations, fingerprint withheld so the next cycle retries`
        );
    }

    // Read-only: cameras.json belongs to the mirror. Stations carry a copy of the camera
    // that watches them, which is what drives the card badge, the "has a camera" filter
    // and the detail page's camera view.
    const stationCameras = indexCamerasByStation(await readCameras(reader));
    const mergedCoordinates = mergeCoordinates(coordinatesFromStations(published), coordinates ?? {});
    const stations = mergeStations(
        buildStations(districts, mergedCoordinates, stationCameras),
        // A district whose fetch failed keeps its last published stations rather than
        // vanishing from the app for a cycle; the fingerprint is withheld, so the next
        // cycle retries it. A flaky JPS connection once dropped whole districts (44 of
        // 152 stations on 2026-11-19).
        reusedStations(
            published ?? [],
            summary.filter((d) => failed.some((f) => f.districtId === d.districtId)),
            mergedCoordinates,
            stationCameras
        )
    );
    const previousTrends = await readTrends(reader);
    const trends = appendTrends(previousTrends, stations, now());
    const done = result({ outcome: "published", stationsCount: stations.length, overallStatus, failedDistricts });

    // 4. Data files, then state, then meta. cameras.json is not written: the camera
    // mirror owns it, and an empty one from here would blank every camera in the app.
    for (const [key, items] of [
        [SNAPSHOT_KEYS.trends, trends],
        [SNAPSHOT_KEYS.stations, stations],
    ] as const) {
        if (!(await put(key, serializeEnvelope(attemptedAt, items)))) return { ...done, outcome: "write_failed" };
    }

    // When some districts failed the fingerprint is withheld, so the next cycle
    // re-fetches instead of treating a partial cycle as complete.
    const row = await record({
        attemptedAt,
        status: "ok",
        fingerprint: fingerprintToRecord(fingerprint, failed.length),
        jpsLastUpdate,
        syncedAt: attemptedAt,
        coordinatesFetchedAt: coordinates ? attemptedAt : undefined,
    });
    // meta.json last: it is what the app trusts to judge freshness, so it must never
    // describe data that has not been published.
    await publishMeta(row);

    // 5. After publishing, never before: a Notification that points at data the app cannot
    // yet load is worse than one that arrives five seconds later.
    let official: OfficialState = { rises: null, unsent: [] };
    if (stateReadable) {
        const outcome = await notify(stations, trends);
        official = outcome.official;
        done.notifications = outcome.counts;
        if (official.unsent.length > 0) await recordUnsent(official.unsent);
    } else {
        const held = dueNotifications(stations, trends, now()).map((d) => d.station.id);
        console.error(`${held.length} Notification(s) skipped: state unreadable`);
        done.notifications = { sent: 0, skipped: held.length };
        if (held.length > 0) await recordUnsent(held);
    }
    done.heightsSent = await notifyHeights(stations, trends, official);

    // 6. Long-term history (#80), last: the least time-sensitive write. Keyed by the
    // cycle's start, not the write time: the write lands after ~50 s of JPS I/O, and the
    // key should name the cycle that produced it.
    const history = buildHistoryFile(previousTrends, trends, Date.parse(attemptedAt));
    if (history) await put(history.key, history.body, HISTORY_CACHE_CONTROL);

    return done;
}
