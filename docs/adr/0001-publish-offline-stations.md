---
status: accepted
---

# Publish Offline Stations, hidden by default

The Snapshot used to contain only the Stations JPS reports as online in the current run. That filter was kept from #85, where Stations that had never reported cluttered the app. As a result, a Station that went Offline vanished within one run, and a subscriber to it saw nothing at all, not even that it had stopped reporting. JPS uses the same offline status for "temporarily down" and "decommissioned", so we cannot tell the two apart. We decided to publish every Station JPS lists, with Offline ones marked as such. The app hides Offline Stations by default, the same rule the JPS site applies, but always shows them to their subscribers, along with their camera image. An Offline Station never sends a Notification.

## Considered options

- **Keep dropping Offline Stations** (the #85 behaviour). Clean list, but a subscriber's Station disappears without explanation, often in exactly the conditions where it matters.
- **Publish only Offline Stations that were once online.** Would need us to remember past runs, and JPS gives no reliable "ever reported" signal.

## Consequences

- The Snapshot carries Stations that are probably decommissioned. About 16 of 51 Offline Stations on 2026-12-21 had not reported since before December. Anyone who turns on "show offline" sees them.
- `stations.json` changes shape: it gains Offline entries, and the golden files must be regenerated.
- The rule that Offline never notifies must be explicit. Today it holds only because every Offline Reading happens to be Stale.
