import type { Status } from "../../convex/lib/stationRules";

/** The dot shown beside a Status wherever Statuses are listed with their counts. */
export const STATUS_DOT_CLASS: Record<Status, string> = {
    Normal: "bg-normal",
    Alert: "bg-alert",
    Warning: "bg-warning",
    Danger: "bg-danger",
    Unknown: "bg-muted-foreground/50",
};
