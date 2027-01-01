---
status: accepted
---

# Notify Heights live in D1, while official Notifications stay on OneSignal tags

People can pick a Notify Height for a Station and get a Notification of their own when the river climbs to it (#81). OneSignal tags cannot do this well: we would need each device's height at send time, and the Free plan allows only 6 tags. We decided to keep Notify Heights in our own Cloudflare D1 database and send those Notifications to the devices listed there. The Warning and Danger Notifications keep using tags, exactly as in ADR-0004.

So there are two systems that decide who is notified, on purpose. A fault in our database can cost someone their Notify Height, but it can never stop a Danger Notification. For the same reason a Notify Height only adds to the official Notifications: it must be below Danger, and it never replaces or silences them.

## Considered options

- **Move every Notification to our own records.** One system, and no 6-Subscription limit, but a database fault could silence Danger. It would also mean rewriting the sharing between nearby Stations, and people who never reopen the app would have no record.
- **Let a Notify Height replace the official Notifications, or sit above Danger.** Less noise for people whose road floods late, but a wrong choice could leave them with no warning.
- **Keep the records in Convex.** Already deployed, but only the Standby still runs there, and the Primary would come to depend on it.

## Consequences

- Only people who set a Notify Height have a record. The records do not count subscribers.
- A small public Worker, separate from the Primary, saves the heights. There is no login: each change needs a random key kept by the app, and we store only its hash.
- The Standby needs a Cloudflare token that can also read and write D1, as it already does for Workers KV (ADR-0003).
- When a cycle cannot read the state in KV, it sends no official Notifications (ADR-0003) but still sends Notify Heights, because D1 records what was sent for those.
- Each Notify Height is recorded as sent before it is sent. A crash in between loses it, but a database that cannot be written never repeats it.
- Nearby Stations never hold back a Notify Height, so someone can get up to three Notifications in one Rise.
- The 6-Subscription limit stays.
