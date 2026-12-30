-- One Notify Height: a person's own height at one Station (#81, ADR-0005).
CREATE TABLE notify_heights (
    -- SHA-256 of the app's key, in hex. The key itself is never stored.
    key_hash TEXT NOT NULL,
    -- JPS id.
    station_id TEXT NOT NULL,
    -- OneSignal's push subscription id: the one device to notify.
    device_id TEXT NOT NULL,
    -- Metres, on the Station's own scale. Not the distance to Danger, so it stays where the
    -- person put it if JPS changes the Danger Threshold.
    height REAL NOT NULL,
    -- 1 when the next Reading at or above the height should notify. 0 when the river was
    -- already there as it was chosen: it has to drop first.
    armed INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (key_hash, station_id)
) WITHOUT ROWID;
