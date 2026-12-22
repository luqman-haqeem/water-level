import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// NOTE: every cron target is referenced via `internal.*`, never `api.*`.
// Referencing a target through `api.*` forces it to be declared as a public
// `action`, which in Convex means anyone on the internet can invoke it — the
// deployment URL is not a secret. Crons can call internal functions directly.

// Standby publisher: publishes only when the Cloudflare Worker's snapshot has gone 45
// minutes stale. Free-plan Worker cron is best-effort capacity, and two blackouts of
// 3.5 h and 6 h were measured in five days.
//
// Registered unconditionally. Arming lives inside the handler, which reads meta.json and
// stands down when the Worker is healthy, so failover and failback need no intervention.
// An env var read here would only take effect on the next deploy, which is useless as a
// failover switch.
//
// A no-op cycle is one small signed GET: no JPS traffic, no writes, no egress worth
// counting. A publishing cycle is 88 KB and never includes camera frames.
crons.interval(
    "publish snapshot if the worker is down",
    { minutes: 15 },
    internal.standby.publisher.publishIfWorkerIsDown
);

export default crons;
