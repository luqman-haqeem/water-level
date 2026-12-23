"use node";

import { internalAction } from "../_generated/server";
import { createR2Client, r2ConfigFromEnv, type R2Client } from "../lib/r2";
import { createKvClient, kvConfigFromEnv } from "../lib/kv";
import { SNAPSHOT_KEYS } from "../sync/snapshotBuilder";
import { decideStandby, type StandbyReason } from "./decide";
import { runPublishCycle, type CycleConfig, type CycleResult } from "../../workers/src/publishCycle";
import type { FetchLike, SnapshotStore, StateStore } from "../../workers/src/ports";
import type { RetryOverrides } from "../../workers/src/jps";

const DEFAULT_JPS_BASE_URL = "https://infobanjirjps.selangor.gov.my/JPSAPI/api";

/** The gate's reason, plus the cycle's result when the gate let it run. */
export interface StandbyResult {
    reason: StandbyReason | "r2-unreachable";
    ageMs?: number;
    cycle?: CycleResult;
}

export interface StandbyPorts {
    r2: R2Client;
    /** The Primary's KV namespace over the REST API (ADR-0003). */
    state: StateStore;
    fetch: FetchLike;
    config: Omit<CycleConfig, "publisher">;
    now?: () => number;
    retry?: RetryOverrides;
}

/** The S3 client as the cycle's Snapshot store. */
function snapshotFor(r2: R2Client): SnapshotStore {
    return {
        get: (key) => r2.getObject(key),
        put: (key, body, options) => r2.putObject(key, body, options),
    };
}

/**
 * Publishes the snapshot when the Cloudflare Worker has stopped doing so.
 *
 * Free-plan Worker cron is best-effort capacity: measured over 119 h, 13.9% of windows
 * never fired and two blackouts lasted 3.5 h and 6 h, both Workers stopping within the
 * same minute. R2 itself stayed healthy throughout — nothing was *writing* to it. So
 * this is a second writer rather than a second read path, and the app needs no
 * knowledge of it: same bucket, same keys, same bytes.
 *
 * Only the gate is the Standby's own. Everything after it is the Primary's Publish
 * Cycle (`workers/src/publishCycle.ts`) over the same KV state, so a failed District
 * keeps its Stations, meta.json reports upstream errors, and Danger Notifications keep
 * going out with the shared cooldown while the Primary is down (#115).
 *
 * Never mirrors camera frames. One mirroring run moves 11.4 MB, more than half a
 * month's standby egress budget in a single invocation, and camera JPEGs were 97% of
 * the 34 GB/month that motivated moving off Convex in the first place. Frames freeze
 * during a blackout by design; the frontend serves live JPS images instead.
 */
export async function runStandbyPublish(ports: StandbyPorts): Promise<StandbyResult> {
    const now = ports.now ?? Date.now;

    let metaRaw: string | null;
    try {
        metaRaw = await ports.r2.getObject(SNAPSHOT_KEYS.meta);
    } catch (error) {
        // If R2 cannot be read it almost certainly cannot be written either, so
        // there is nothing useful to attempt this cycle.
        console.warn(`standby: R2 unreachable, skipping: ${String(error)}`);
        return { reason: "r2-unreachable" };
    }

    const decision = decideStandby(metaRaw, now());
    if (!decision.publish) return { reason: decision.reason, ageMs: decision.ageMs };
    console.log(
        `standby: taking over (${decision.reason}` +
            `${decision.ageMs === undefined ? "" : `, snapshot ${Math.round(decision.ageMs / 60000)} min old`})`
    );

    const cycle = await runPublishCycle({
        snapshot: snapshotFor(ports.r2),
        state: ports.state,
        fetch: ports.fetch,
        config: { ...ports.config, publisher: "standby" },
        now,
        retry: ports.retry,
    });
    console.log(
        `standby: outcome=${cycle.outcome} stations=${cycle.stationsCount} ` +
            `status=${cycle.overallStatus ?? "UNKNOWN"} failedDistricts=${cycle.failedDistricts.length} ` +
            `notified=${cycle.notifications.sent} skipped=${cycle.notifications.skipped}` +
            `${cycle.writeFailures.length ? ` writeFailures=${cycle.writeFailures.join(",")}` : ""}` +
            `${cycle.error ? ` error=${cycle.error}` : ""}`
    );
    return { reason: decision.reason, ageMs: decision.ageMs, cycle };
}

/** A state store for a deployment without the KV env vars: every call throws. */
function unconfiguredState(missing: string[]): StateStore {
    const fail = async (): Promise<never> => {
        throw new Error(`Standby KV not configured; missing ${missing.join(", ")}`);
    };
    return { get: fail, put: fail };
}

/**
 * The Standby's ports from the Convex env (see docs/standby-env.md).
 *
 * Missing KV vars do not stop the Standby: the cycle treats an unreadable state as
 * "no previous state", so it still publishes, only without Notifications.
 */
export function standbyPortsFromEnv(env: Record<string, string | undefined>): StandbyPorts {
    const kv = kvConfigFromEnv(env);
    const { ONESIGNAL_APP_ID: appId, ONESIGNAL_REST_API_KEY: restApiKey } = env;
    return {
        r2: createR2Client(r2ConfigFromEnv(env)),
        state: kv.config ? createKvClient(kv.config) : unconfiguredState(kv.missing),
        fetch: (input, init) => fetch(input, init),
        config: {
            jpsBaseUrl: env.JPS_BASE_URL ?? DEFAULT_JPS_BASE_URL,
            siteUrl: env.SITE_URL ?? "",
            oneSignal: appId && restApiKey ? { appId, restApiKey } : undefined,
        },
    };
}

export const publishIfWorkerIsDown = internalAction({
    args: {},
    handler: async (): Promise<StandbyResult> => runStandbyPublish(standbyPortsFromEnv(process.env)),
});
