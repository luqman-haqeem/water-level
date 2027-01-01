-- What the Publish Cycle needs to notify once per climb (#81). Times are epoch ms.
-- When `armed` last became 1. A Danger Notification sent since then covers this height.
ALTER TABLE notify_heights ADD COLUMN armed_at INTEGER;
-- While not armed: since when the river has been below the height, and the Reading that
-- ended the last silence taken off that time. See workers/src/belowClock.ts.
ALTER TABLE notify_heights ADD COLUMN below_since INTEGER;
ALTER TABLE notify_heights ADD COLUMN resumed_at INTEGER;
-- When its Notification was last sent.
ALTER TABLE notify_heights ADD COLUMN notified_at INTEGER;
