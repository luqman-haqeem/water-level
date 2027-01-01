import { cycleConfigFromEnv, runPublishCycle, type CycleResult } from "./publishCycle";
import { d1Database, kvState, r2Snapshot } from "./bindings";
import { heightStore } from "./heightStore";
import type { RetryOverrides } from "./jps";

export interface SyncDeps {
    /** Injectable clock, so tests can pin `generatedAt` and the trend window. */
    now?: () => number;
    /** Retry overrides; tests use them to skip the 5 s backoff. */
    retry?: RetryOverrides;
}

/**
 * The Primary's Publish Cycle: `publishCycle.ts` bound to the Worker's R2, KV and D1.
 * Nothing else belongs here; behaviour changes go in the cycle, so the Standby gets
 * them too.
 */
export async function runSync(env: Env, deps: SyncDeps = {}): Promise<CycleResult> {
    return runPublishCycle({
        snapshot: r2Snapshot(env.SNAPSHOT),
        state: kvState(env.SYNC_STATE),
        heights: heightStore(d1Database(env.HEIGHTS)),
        // Looked up per call, not captured, so a stubbed global fetch is honoured.
        fetch: (input, init) => fetch(input, init),
        config: cycleConfigFromEnv(env, "primary"),
        now: deps.now,
        retry: deps.retry,
    });
}
