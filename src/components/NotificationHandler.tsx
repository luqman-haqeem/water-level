import { useState, useEffect } from "react";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
} from "@/components/ui/dialog";
import {
    getSubscribedStations,
    MAX_SUBSCRIPTIONS,
    unsubscribeFromStation,
} from "@/services/notificationService";
import type { SubscribedStation } from "@/services/notificationService";
import { canReceivePush, getPushSupport } from "@/utils/pushSupport";

interface NotificationHandlerProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export default function NotificationHandler({
    open,
    onOpenChange,
}: NotificationHandlerProps) {
    const [stations, setStations] = useState<SubscribedStation[]>([]);

    useEffect(() => {
        if (!open) return;
        const refresh = () => setStations(getSubscribedStations());
        refresh();
        window.addEventListener("storage", refresh);
        return () => window.removeEventListener("storage", refresh);
    }, [open]);

    const handleUnsubscribe = async (stationId: string) => {
        await unsubscribeFromStation(stationId);
        setStations(getSubscribedStations());
        // Browsers only send this to other tabs; bells already on screen here need it too.
        window.dispatchEvent(new Event("storage"));
    };

    const overLimitBy = stations.length - MAX_SUBSCRIPTIONS;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Station Notifications</DialogTitle>
                    <DialogDescription>
                        Manage your per-station push notification subscriptions.
                        You will receive notifications when subscribed stations are
                        rising fast at Warning level, or reach Danger level.
                        Stations near each other can share one.
                    </DialogDescription>
                </DialogHeader>
                {stations.length > 0 && !canReceivePush() && (
                    <p role="alert" className="text-sm text-destructive">
                        {getPushSupport() === "ios-install-required"
                            ? "Notifications can't reach this device yet. Add the app to your Home Screen and open it from there."
                            : "Notifications can't reach this device. Allow notifications for this site in your browser settings."}
                    </p>
                )}
                {overLimitBy > 0 && (
                    <p role="alert" className="text-sm text-destructive">
                        You can watch up to {MAX_SUBSCRIPTIONS} Stations, so some of these may
                        not notify you. Remove {overLimitBy} to fix this.
                    </p>
                )}
                <div className="py-4 space-y-2">
                    {stations.length === 0 ? (
                        <p className="text-sm text-muted-foreground text-center py-4">
                            No stations subscribed
                        </p>
                    ) : (
                        stations.map((station) => (
                            <div
                                key={station.id}
                                className="flex items-center justify-between p-2 rounded-md border border-border"
                            >
                                <span className="text-sm">
                                    {station.name}
                                </span>
                                <button
                                    type="button"
                                    aria-label="Unsubscribe"
                                    onClick={() =>
                                        handleUnsubscribe(station.id)
                                    }
                                    className="text-xs text-destructive hover:text-destructive/80 px-2 py-1 rounded"
                                >
                                    Unsubscribe
                                </button>
                            </div>
                        ))
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
