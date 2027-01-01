import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useNotifyHeight } from "@/hooks/useNotifyHeight";
import { track } from "@/lib/analytics";
import {
    notifyHeightsAvailable,
    removeNotifyHeight,
    saveNotifyHeight,
    type SaveFailure,
} from "@/services/notifyHeightService";
import {
    HEIGHT_STEP_METRES,
    maxStepsBelowDanger,
    stepsToHeight,
    type HeightStation,
} from "../../convex/lib/notifyHeight";
import { formatMetres } from "../../convex/lib/rateOfRise";

export type NotifyHeightStation = HeightStation & { id: string; station_name: string };

const DEFAULT_STEPS = 5;

const FAILURES: Record<SaveFailure, string> = {
    unavailable: "Your height wasn't saved. Check your connection and try again.",
    "too-low": "Your height wasn't saved: it is now too low for this station. Choose a higher one.",
    "not-below-danger": "Your height wasn't saved: it must be below Danger. Choose a lower one.",
    "no-danger-height": "Your height wasn't saved: this station no longer has a Danger height.",
    "limit-reached": "Your height wasn't saved: you have too many already. Remove one and try again.",
};

/** Whether someone subscribed to this Station can choose a Notify Height for it. */
export const canChooseHeight = (station: HeightStation): boolean =>
    notifyHeightsAvailable() && maxStepsBelowDanger(station) > 0;

/** Chooses, changes or removes the Notify Height for one Station. */
export function NotifyHeightDialog({ station, open, onOpenChange }: {
    station: NotifyHeightStation;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Choose your own height</DialogTitle>
                    <DialogDescription>
                        If your road floods before Danger, pick the height where it starts. You&apos;ll get
                        one more notification when the river climbs to it. The usual ones stay the same.
                    </DialogDescription>
                </DialogHeader>
                {/* Mounted only while open, so it starts from what is saved each time. */}
                <HeightForm station={station} onDone={() => onOpenChange(false)} />
            </DialogContent>
        </Dialog>
    );
}

function HeightForm({ station, onDone }: { station: NotifyHeightStation; onDone: () => void }) {
    const saved = useNotifyHeight(station.id);
    const danger = station.danger_water_level;
    const maxSteps = maxStepsBelowDanger(station);
    const [chosenSteps, setSteps] = useState(() =>
        saved !== null && danger !== null ? Math.round((danger - saved) / HEIGHT_STEP_METRES) : DEFAULT_STEPS
    );
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<SaveFailure | null>(null);
    const { toast } = useToast();

    // The limits move with each new Reading.
    const steps = Math.min(Math.max(chosenSteps, 1), maxSteps);
    const height = danger !== null && maxSteps > 0 ? stepsToHeight(danger, steps) : null;
    const reached = height !== null && station.current_levels !== null && station.current_levels.current_level >= height;

    const move = (by: number) => {
        setFailure(null);
        setSteps(steps + by);
    };

    const save = async () => {
        if (height === null) return;
        setBusy(true);
        setFailure(null);
        const result = await saveNotifyHeight(station.id, height);
        setBusy(false);
        if (!result.ok) {
            setFailure(result.reason);
            return;
        }
        track("notify_height_saved", { stationId: station.id });
        toast({
            title: `Height saved for ${station.station_name}`,
            description: result.mustDropFirst
                ? "The river is or was recently at this height. We'll notify you after it has stayed lower for some hours and climbs back."
                : `We'll also notify you when the river reaches ${formatMetres(result.height)}.`,
        });
        onDone();
    };

    const remove = async () => {
        setBusy(true);
        const told = await removeNotifyHeight(station.id);
        setBusy(false);
        track("notify_height_removed", { stationId: station.id });
        toast({
            title: `Height removed for ${station.station_name}`,
            description: told
                ? "You'll still get the usual notifications."
                : "We couldn't reach the server, so you may still get a notification for it until you open the app again.",
        });
        onDone();
    };

    return (
        <div className="space-y-4">
            {height !== null ? (
                <div className="space-y-2 text-center">
                    <p className="text-sm text-muted-foreground">Tell me when it&apos;s</p>
                    <div className="flex items-center justify-center gap-3">
                        <Button
                            variant="outline" size="icon" aria-label="Lower" className="min-h-touch min-w-touch"
                            disabled={busy || steps >= maxSteps} onClick={() => move(1)}
                        >
                            <Minus className="h-4 w-4" />
                        </Button>
                        <p className="min-w-44 text-lg font-semibold tabular-nums" aria-live="polite">
                            {formatMetres(steps * HEIGHT_STEP_METRES)} below Danger
                        </p>
                        <Button
                            variant="outline" size="icon" aria-label="Higher" className="min-h-touch min-w-touch"
                            disabled={busy || steps <= 1} onClick={() => move(-1)}
                        >
                            <Plus className="h-4 w-4" />
                        </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">That is {formatMetres(height)} at this station.</p>
                    {reached && (
                        <p className="text-sm text-warning">
                            The last reading is already at this height, so you won&apos;t be notified now. We&apos;ll
                            notify you after it drops, stays lower for some hours, and climbs back.
                        </p>
                    )}
                </div>
            ) : (
                <p className="text-sm text-muted-foreground">No height can be chosen for this station right now.</p>
            )}
            {failure && <p role="alert" className="text-sm text-destructive">{FAILURES[failure]}</p>}
            <div className="flex justify-end gap-2">
                {saved !== null && (
                    <Button variant="ghost" disabled={busy} onClick={() => void remove()}>Remove</Button>
                )}
                {height !== null && (
                    <Button disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button>
                )}
            </div>
        </div>
    );
}

/** On the Station page, for a subscriber: the saved Notify Height, or the offer to choose one. */
export function NotifyHeightRow({ station, onEdit }: { station: NotifyHeightStation; onEdit: () => void }) {
    const saved = useNotifyHeight(station.id);
    if (!notifyHeightsAvailable() || (saved === null && !canChooseHeight(station))) return null;

    const danger = station.danger_water_level;
    return (
        <div className="mb-6 flex items-center justify-between gap-3 rounded-md border px-4 py-3">
            <p className="text-sm">
                {saved === null ? (
                    "Does your road flood before Danger?"
                ) : danger !== null && saved >= danger ? (
                    <>Danger is now at or below your height of {formatMetres(saved)}, so you&apos;ll only get the Danger one.</>
                ) : danger !== null ? (
                    <>
                        We&apos;ll also notify you at {formatMetres(danger - saved)} below Danger{" "}
                        <span className="text-xs text-muted-foreground">({formatMetres(saved)})</span>
                    </>
                ) : (
                    <>We&apos;ll also notify you at {formatMetres(saved)}</>
                )}
            </p>
            <Button variant="outline" size="sm" className="shrink-0" onClick={onEdit}>
                {saved === null ? "Choose a height" : "Change"}
            </Button>
        </div>
    );
}
