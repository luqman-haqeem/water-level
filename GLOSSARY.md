# River Water Level

Public flood-awareness app for rivers in Selangor, built on water-level data published by JPS Selangor.

## Language

### Stations and readings

**Station**:
A JPS water-level measuring point on a river, belonging to one District. Every JPS entry is its own Station, including "(F2)" entries that share a name with another Station.
_Avoid_: gauge, sensor, site

**Reading**:
The water height in metres measured at a Station at a specific time.
_Avoid_: current level, water level (on its own)

**Trend**:
A Station's Readings over the last few hours, published in the Snapshot and drawn as its chart.
_Avoid_: history (for this)

**History**:
The permanent record of every Reading, kept long after it leaves the Trend. What matters is the heights over time, not past Statuses.
_Avoid_: archive, log, trends (for this)

**Stale**:
Describes a Reading too old to act on: more than 45 minutes old, or with no usable time. Its Station's Status is shown as Unknown, the last Reading's height is shown greyed out, and it never triggers a Notification.
_Avoid_: outdated, offline (for this)

**Offline**:
Describes a Station JPS has marked as not reporting, whether temporarily or for good. An Offline Station is hidden by default but always shown to its subscribers, and it never sends a Notification. Offline is JPS's judgement about the Station; Stale is ours about a Reading.
_Avoid_: inactive, disabled, dead

**Rate of Rise**:
How fast the water at a Station is climbing, in metres per hour, measured between two Readings about an hour apart. Always shown with the real time between them.
_Avoid_: trend (for this), speed, velocity

**Tidal Station**:
A Station whose Readings follow the tide, so it can reach Danger at high tide without any storm.
_Avoid_: coastal station, tide gate

### Publishing

**Snapshot**:
The complete set of public data the app reads (stations, cameras, trends, meta), published together. A Snapshot can be fresh while some of the Readings in it are Stale.
_Avoid_: feed, dump, export

**Primary**:
The publisher that normally publishes the Snapshot.
_Avoid_: main, worker (as a domain term)

**Publish Cycle**:
One attempt by a publisher to fetch JPS data and publish the Snapshot, ending with its meta and then any Notifications.
_Avoid_: sync, run, job

**Standby**:
The backup publisher that publishes the Snapshot only when the Primary's Snapshot is no longer fresh, and stands down when the Primary recovers.
_Avoid_: fallback, secondary

### Classification

**Status**:
How serious a Station's situation is: Unknown, Normal, Alert, Warning or Danger. JPS's reported status is authoritative. Status is derived from Thresholds only when JPS reports none.
_Avoid_: alert level, water level status

**Unknown**:
The Status when there is no Reading, no usable Threshold, or a JPS status we don't recognise, or when the Reading is Stale or the Station is Offline. Never shown as Normal.

**Alert**:
The first Status above Normal, below Warning. Only this step on the scale, never the scale itself or a message.
_Avoid_: using "alert" for Status, Threshold or Notification

**Threshold**:
A Station's configured height in metres that marks the boundary of a Status (Alert threshold, Warning threshold, Danger threshold).
_Avoid_: alert level, alert water level, danger level

### Notifications

**Rise**:
One Station's situation from entering Warning or Danger until it has stayed below Warning long enough to be over. Dipping below and coming back is the same Rise. It says nothing about whether the river overflowed.
_Avoid_: event, flood, incident, episode

**Notification**:
A push message telling subscribers that a Station is at Warning and rising fast ("get ready"), or has reached Danger ("act now"). A Rise sends each at most once, and Rises at nearby Stations share them. A person can also get one for their own Notify Height, which nearby Stations do not share.
_Avoid_: alert, danger alert

**Subscription**:
A person's opt-in to receive Notifications for one Station.
_Avoid_: alert subscription, follow

**Notify Height**:
A height in metres, below the Danger Threshold, that a person picks for one of their Subscriptions. They get a Notification of their own when the river climbs to it, on top of the usual ones. It never changes the Station's Status.
_Avoid_: personal threshold, custom alert, trigger
