import type { Status } from "../../convex/lib/stationRules";

/**
 * The one place the web app maps a Status to its classes. Every web view reads its
 * Status colours from here. The OG card and Notifications keep their own (ADR-0002).
 */

/** The dot shown beside a Status wherever Statuses are listed with their counts. */
export const STATUS_DOT_CLASS: Record<Status, string> = {
    Normal: "bg-normal",
    Alert: "bg-alert",
    Warning: "bg-warning",
    Danger: "bg-danger",
    Unknown: "bg-muted-foreground/50",
};

/** Text colour for a Status-coloured reading. Normal inherits the default foreground. */
export const STATUS_TEXT_CLASS: Record<Status, string> = {
    Normal: "",
    Alert: "text-alert",
    Warning: "text-warning",
    Danger: "text-danger",
    Unknown: "text-muted-foreground",
};

/** A Station card's background: Normal cards are plain, only exceptions get a tint. */
export const STATUS_CARD_BG_CLASS: Record<Status, string> = {
    Normal: "",
    Alert: "bg-alert/5",
    Warning: "bg-warning/8",
    Danger: "bg-danger/10",
    Unknown: "opacity-60",
};

/** The Status badge's background and foreground. */
export const STATUS_BADGE_CLASS: Record<Status, string> = {
    Normal: "bg-normal text-normal-foreground hover:bg-normal/80",
    Alert: "bg-alert text-alert-foreground hover:bg-alert/80",
    Warning: "bg-warning text-warning-foreground hover:bg-warning/80",
    Danger: "bg-danger text-danger-foreground hover:bg-danger/80",
    Unknown: "bg-muted text-muted-foreground",
};

/** A trend chart's line stroke, and the outline of its points. */
export const STATUS_STROKE_CLASS: Record<Status, string> = {
    Normal: "stroke-normal",
    Alert: "stroke-alert",
    Warning: "stroke-warning",
    Danger: "stroke-danger",
    Unknown: "stroke-muted-foreground",
};

/** A trend chart point's fill, drawn with the matching stroke. */
export const STATUS_FILL_CLASS: Record<Status, string> = {
    Normal: "fill-normal",
    Alert: "fill-alert",
    Warning: "fill-warning",
    Danger: "fill-danger",
    Unknown: "fill-muted-foreground",
};
