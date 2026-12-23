import { runPublishCycle, type CycleResult } from "./publishCycle";
import { kvState, r2Snapshot } from "./bindings";
import type { RetryOverrides } from "./jps";

export interface SyncDeps {
    /** Injectable clock, so tests can pin `generatedAt` and the trend window. */
    now?: () => number;
    /** Retry overrides; tests use them to skip the 5 s backoff. */
    retry?: RetryOverrides;
}

/**
 * The Primary's Publish Cycle: `publishCycle.ts` bound to the Worker's R2 and KV.
 * Nothing else belongs here; behaviour changes go in the cycle, so the Standby gets
 * them too.
 */
export async function runSync(env: Env, deps: SyncDeps = {}): Promise<CycleResult> {
    const { ONESIGNAL_APP_ID: appId, ONESIGNAL_REST_API_KEY: restApiKey } = env;
    return runPublishCycle({
        snapshot: r2Snapshot(env.SNAPSHOT),
        state: kvState(env.SYNC_STATE),
        // Looked up per call, not captured, so a stubbed global fetch is honoured.
        fetch: (input, init) => fetch(input, init),
        config: {
            jpsBaseUrl: env.JPS_BASE_URL,
            siteUrl: env.SITE_URL ?? "",
            oneSignal: appId && restApiKey ? { appId, restApiKey } : undefined,
            publisher: "primary",
        },
        now: deps.now,
        retry: deps.retry,
    });
}
