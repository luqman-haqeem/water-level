"use node";

import { internalAction } from "../_generated/server";
import { createR2Client, r2ConfigFromEnv, type R2Client } from "../lib/r2";
import { createKvClient, kvConfigFromEnv } from "../lib/kv";
import { createD1Client, d1ConfigFromEnv } from "../lib/d1";
import { SNAPSHOT_KEYS } from "../sync/snapshotBuilder";
import { decideStandby, type StandbyReason } from "./decide";
import {
    cycleConfigFromEnv,
    describeCycle,
    runPublishCycle,
    type CycleConfig,
    type CycleResult,
} from "../../workers/src/publishCycle";
import { heightStore, type HeightStore } from "../../workers/src/heightStore";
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
    /** People's Notify Heights, in the Primary's D1 database (ADR-0005). */
    heights?: HeightStore;
    fetch: FetchLike;
    /** No `publisher`: `runStandbyPublish` always marks the Snapshot as the Standby's. */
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
 * keeps its Stations, meta.json reports upstream errors, and Notifications keep going
 * out, without repeating the Primary's, while the Primary is down (#115).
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
        heights: ports.heights,
        fetch: ports.fetch,
        config: { ...ports.config, publisher: "standby" },
        now,
        retry: ports.retry,
    });
    console.log(`standby: ${describeCycle(cycle)}`);
    return { reason: decision.reason, ageMs: decision.ageMs, cycle };
}

/** A state store for a deployment without the KV env vars: every call throws. */
function unconfiguredState(missing: string[]): StateStore {
    const fail = async (): Promise<never> => {
        throw new Error(`Standby KV not configured; missing ${missing.join(", ")}`);
    };
    return { get: fail, put: fail };
}

/** The same for Notify Heights: the cycle logs it and sends the official Notifications as usual. */
function unconfiguredHeights(missing: string[]): HeightStore {
    const fail = async (): Promise<never> => {
        throw new Error(`Standby D1 not configured; missing ${missing.join(", ")}`);
    };
    return { list: fail, save: fail };
}

/**
 * The Standby's ports from the Convex env (see docs/standby-env.md).
 *
 * Missing KV vars do not stop the Standby: the cycle treats an unreadable state as
 * "no previous state", so it still publishes, only without Notifications.
 */
export function standbyPortsFromEnv(env: Record<string, string | undefined>): StandbyPorts {
    const kv = kvConfigFromEnv(env);
    const d1 = d1ConfigFromEnv(env);
    return {
        r2: createR2Client(r2ConfigFromEnv(env)),
        state: kv.config ? createKvClient(kv.config) : unconfiguredState(kv.missing),
        heights: d1.config ? heightStore(createD1Client(d1.config)) : unconfiguredHeights(d1.missing),
        fetch: (input, init) => fetch(input, init),
        config: cycleConfigFromEnv({ ...env, JPS_BASE_URL: env.JPS_BASE_URL ?? DEFAULT_JPS_BASE_URL }, "standby"),
    };
}

export const publishIfWorkerIsDown = internalAction({
    args: {},
    handler: async (): Promise<StandbyResult> => runStandbyPublish(standbyPortsFromEnv(process.env)),
});
