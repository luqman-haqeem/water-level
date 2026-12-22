import { defineSchema } from "convex/server";

/**
 * No tables. The Snapshot lives in R2 and the sync state in Workers KV; Convex only runs
 * the Standby, which reads and writes R2. The legacy pipeline's tables went in #117.
 */
export default defineSchema({});
