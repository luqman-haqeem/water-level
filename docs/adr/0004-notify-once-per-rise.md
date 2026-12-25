---
status: accepted
---

# Notify at most twice per Rise, and share it between nearby Stations

People mute an app that repeats itself, and a muted subscriber still believes they are covered (#82). The one-hour cooldown re-sent for as long as a Station stayed at Danger: over 33 days of History (2026-11-20 to 2026-12-23) it would have allowed about 1,106 sends.

We decided that a Rise sends at most two Notifications: one at Warning if the Rate of Rise is at least 0.5 m/h ("get ready"), and one at Danger ("act now"). There is no repeat while the Station stays at Danger, which reverses that part of #45. A Rise ends after 6 continuous hours below Warning, or 24 hours at a Tidal Station, so that each high tide is not a new Rise. A Notification also covers its neighbours: for 6 hours, people who were sent one for a Station are not sent the same or a lower one for another Station within 10 km. A Warning Notification never holds back a Danger one.

## Considered options

- **Share per District.** Hulu Langat is up to 38 km across. Someone watching Beranang and Batu 12 needs to hear about both.
- **Share across everything a person watches.** Could hide danger at a second home on another river.
- **Let a fast rise notify on its own.** Of the times a river Station below Warning climbed at 0.5 m/h or more, 2% reached Danger within 3 hours.
- **Notify on every Warning.** 113 river Warnings in the sample, of which 30 reached Danger within 6 hours. The 0.5 m/h cutoff sends 50 and catches 20 of the 30; 0.3 m/h sends 64 and catches 23.
- **A third Notification far above Danger.** "Act now" has already been said, and JPS publishes no overflow height, so we cannot claim one.
- **Wait for our own subscriber records (#76).** OneSignal tag filters should be able to exclude people already notified. If they cannot, this comes back.

## Consequences

- The numbers come from one season with only 30 river Warning-to-Danger cases. They are starting values, to be reviewed against History. 0.5 m/h is deliberately a first try.
- The 6-hour limit on sharing exists because some Stations sit at Danger for days. Without it, one stuck Station would silence its neighbours.
- Stations without coordinates never share.
- A Station that hovers at Warning, or whose high tides keep reaching it, never ends its Rise. So a Rise may send Danger again 24 hours after the last one, but only if the Station has been below Danger in between. A Station that stays at Danger still never repeats.
- Each `station_{id}` tag holds the time the device subscribed, because someone who subscribes after a nearby Station's Notification was not reached by it. Older tags hold "true" and are treated as subscribed long ago. Senders must match on the tag existing: matching on "true", as before this decision, misses every newer Subscription.
- A missing or Stale Reading does not count as "below Warning", so a Station that stops reporting keeps its Rise open.
- Gaps of 45 to 60 minutes between Readings are routine, so a silent Station pauses the 6 or 24 hours rather than restarting them. Only a silence of about 3 hours, the length of the Trend, starts them again.
- "Already sent one" is worked out from tags. Someone whose nearby message was itself held back by a third, farther Station still gets the new one. Where the tags cannot settle it, or it would take over 200 filters, we send: a repeat is better than silence at Danger.
- Some Rises jump straight to Danger between two Readings (20 of 133 in the sample) and can only send the Danger Notification.
