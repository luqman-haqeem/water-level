import { useEffect, useState } from "react";

/**
 * The current time in epoch milliseconds, refreshed every `intervalMs`.
 *
 * The Station rules take `now` rather than reading the clock, so a view that shows a
 * Status needs a `now` that moves: without it a Reading that turns Stale while the
 * page is open would keep its old Status until something else re-rendered.
 */
export function useNow(intervalMs = 60_000): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), intervalMs);
        return () => clearInterval(id);
    }, [intervalMs]);
    return now;
}
