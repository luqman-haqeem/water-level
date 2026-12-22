---
status: accepted
---

# Derive Status at publish time, apply Stale and Offline at read time

The rules for a Station's Status, Stale Readings and Notification eligibility were copied across the Worker, Convex, the web app and the OG edge function, and the copies disagreed (#114). A Stale Danger Station counted as "no data" in one view and as Danger in another, a missing Status was shown as Normal, and nothing enforced that an Offline Station never notifies.

We split the decision in two. The Status JPS reports, or the one derived from Thresholds when JPS reports none, is worked out once, when the Snapshot is published (`computeAlertLevel`), and published as `alert_level`. Everything that depends on the current time is decided when the Snapshot is read, by one pure Station rules module (`convex/lib/stationRules.ts`) that takes a Station and `now` and never reads the clock. When the Reading is Stale or the Station is Offline, the shown Status is Unknown and the Station cannot notify. Every caller buckets, sorts, labels and notifies on that shown Status, never on the published `alert_level` directly.

## Considered options

- **Keep the last known Status for a Stale Reading, greyed out.** Leaves each view to decide what a Stale Danger means, which is how the views came to disagree.
- **Re-derive Status from Thresholds on read.** Would duplicate `computeAlertLevel` in every runtime for no gain: Thresholds and JPS status do not change between publish and read; only the age of the Reading does.
- **Bake Staleness into the Snapshot at publish time.** A Snapshot is read for a long time after it is published, so a Reading fresh at publish becomes Stale while the file stays the same.

## Consequences

- One 45-minute Reading Stale rule, in the module. Snapshot freshness (`convex/lib/retention.ts`, `src/lib/freshness.ts`) is a different concept and keeps its own constants.
- The published `stations.json` shape does not change.
- The module must stay pure and dependency-free, because it loads in workerd, Convex, Deno (edge function) and Vite.
- "Offline never notifies" becomes a tested rule instead of a side effect of the Worker dropping Offline Stations, which unblocks #110 (ADR-0001).
