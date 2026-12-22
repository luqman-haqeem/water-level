/**
 * Time windows for the published Snapshot. Pure and dependency-free, so the Worker and
 * the Standby share them.
 */

/**
 * Window published in trends.json: 3 hours.
 *
 * Raising this would grow every snapshot publish. It is only what the UI draws: the
 * permanent record is the History store (`workers/src/history.ts`), which is never
 * pruned (#80).
 */
export const TRENDS_WINDOW_MS = 3 * 60 * 60 * 1000;

/**
 * When a published snapshot counts as stale: 45 minutes, three missed 15-minute cycles.
 *
 * Deliberately generous. It gates the standby publisher, and two publishers writing
 * `trends.json` — a read-modify-write file — would silently drop one side's readings,
 * so waiting out three cycles keeps them apart.
 *
 * It measures a Snapshot's age, not a Reading's, so it is deliberately not the Station
 * rules' Stale rule (`READING_STALE_AFTER_MS` in `stationRules.ts`, #114) and nothing
 * should converge on it. The two match in value today; they need not stay matched.
 */
export const STALENESS_THRESHOLD_MS = 45 * 60 * 1000;
