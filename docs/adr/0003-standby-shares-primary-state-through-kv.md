---
status: accepted
---

# The Standby shares the Primary's state through Workers KV

The Primary (the Worker) and the Standby (Convex) now run the same Publish Cycle (#115). That cycle needs state between runs: the sync-state row (JPS fingerprint, `failingSince`, `coordinatesFetchedAt`) and the per-Station Notification cooldowns. (Since #139 the cooldowns are one record of what each Rise has sent, ADR-0004.) The Primary keeps both in Workers KV, which Convex has no binding for. We decided that the Standby reads and writes the same KV namespace through the Cloudflare REST API, so both publishers share one state and one set of cooldowns, and a handover between them needs no special case.

## Considered options

- **Give the Standby its own store in Convex.** No new credentials, but the two states would drift apart. A Station in Danger at a handover could send a duplicate Notification, and it would bring back Convex tables, which #117 had just removed.
- **Move the state into R2 for both publishers.** Both already reach R2, but the snapshot bucket is public and R2 has no TTL. Cooldowns would become timestamp comparisons, which are easy to get wrong, and the Primary would need a migration.

## Consequences

- Convex needs a Cloudflare API token scoped to editing Workers KV, plus the account and namespace ids. The Convex dev deployment points at the staging namespace and prod points at prod.
- Standby cycles count against KV's free-plan budget of 1,000 writes a day. They only run during Primary blackouts, so the extra load is small.
- A REST call can fail where a binding would not. In either publisher, a cycle that cannot read state still publishes the Snapshot, as if there were no previous state, but sends no Notifications. Without knowing what was already sent it would re-send every cycle.
