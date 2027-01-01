import { useEffect, useRef, useState } from "react";
import OneSignal from "react-onesignal";
import {
    clearRemovedSubscriptions,
    getRemovedSubscriptions,
    getSubscribedStationIds,
    MAX_SUBSCRIPTIONS,
    reconcileTagsWithLocalStorage,
    UNKNOWN_STATION_NAME,
    type RemovedSubscription,
} from "@/services/notificationService";
import { syncNotifyHeights } from "@/services/notifyHeightService";
import { loadCurrentSnapshot } from "@/hooks/useSnapshot";
import { SERVICE_WORKER } from "@/utils/registerServiceWorker";
import NotificationHandler from "@/components/NotificationHandler";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import type { StationsSnapshot } from "../../convex/lib/snapshotContract";

let oneSignalInitialized = false;

const loadStations = async () =>
    (await loadCurrentSnapshot<StationsSnapshot>("stations"))?.items ?? null;

/** "Sg Klang, Sg Langat and 2 other stations", counting the ones whose name isn't known. */
function describeStations(removed: RemovedSubscription[]): string {
    const labels = removed
        .filter((s) => s.name !== UNKNOWN_STATION_NAME)
        .map(({ name, stationsWithName }) =>
            stationsWithName > 1 ? `${name} (${stationsWithName} stations have this name)` : name
        );
    const names = [...new Set(labels)].join(", ");
    const unnamed = removed.filter((s) => s.name === UNKNOWN_STATION_NAME).length;
    if (unnamed === 0) return names;
    const count = `${unnamed} ${names ? "other " : ""}station${unnamed === 1 ? "" : "s"}`;
    return names ? `${names} and ${count}` : count;
}

/**
 * OneSignalProvider initializes the OneSignal SDK once at app startup
 * and performs tag reconciliation to keep localStorage in sync with
 * the actual OneSignal device tags. If that removed Subscriptions, it asks
 * the person to subscribe again. If more Subscriptions are stored than can
 * notify this device, it opens the list so the person can choose which to remove.
 *
 * This must wrap (or be placed near) the app root so that the SDK is
 * ready before any StationCard bell icons attempt addTag/removeTag.
 */
export default function OneSignalProvider({
    children,
}: {
    children: React.ReactNode;
}) {
    const initAttempted = useRef(false);
    const [removed, setRemoved] = useState<RemovedSubscription[]>(getRemovedSubscriptions);
    const [overLimit, setOverLimit] = useState(false);
    const dismiss = () => {
        clearRemovedSubscriptions();
        setRemoved([]);
    };

    useEffect(() => {
        if (oneSignalInitialized || initAttempted.current) return;
        initAttempted.current = true;

        const appId = import.meta.env.VITE_ONESIGNAL_APP_ID;
        if (!appId) {
            console.warn(
                "[OneSignalProvider] VITE_ONESIGNAL_APP_ID not set, skipping OneSignal init"
            );
            return;
        }

        OneSignal.init({
            appId,
            // Use the app's worker: a second one for the same scope would compete with it.
            path: "/",
            serviceWorkerPath: SERVICE_WORKER.file,
            serviceWorkerParam: { scope: SERVICE_WORKER.scope },
            // Without this, the worker path set in the OneSignal dashboard wins.
            serviceWorkerOverrideForTypical: true,
        })
            .then(async () => {
                oneSignalInitialized = true;
                console.debug("[OneSignalProvider] OneSignal initialized");

                // After successful init, reconcile tags with localStorage
                await reconcileTagsWithLocalStorage(loadStations);
                setRemoved(getRemovedSubscriptions());
            })
            .catch((error) => {
                console.warn(
                    "[OneSignalProvider] OneSignal init failed:",
                    error
                );
            })
            // Even if OneSignal failed. After reconciling, which can change the count.
            .finally(() => {
                setOverLimit(getSubscribedStationIds().length > MAX_SUBSCRIPTIONS);
                void syncNotifyHeights(getSubscribedStationIds);
            });
    }, []);

    return (
        <>
            {children}
            {/* A dialog, not a toast: the next toast would replace it, and nothing else
                tells the person these Subscriptions are gone. Shown on every start until dismissed. */}
            {removed.length > 0 && (
                <Dialog open onOpenChange={(open) => !open && dismiss()}>
                    {/* A stray tap outside must not clear the only record of these. */}
                    <DialogContent onInteractOutside={(event) => event.preventDefault()}>
                        <DialogHeader>
                            <DialogTitle>Please subscribe again</DialogTitle>
                            <DialogDescription>
                                Notifications for {describeStations(removed)} stopped working after an
                                app update. Tap the bell on each station you want to hear about.
                            </DialogDescription>
                        </DialogHeader>
                        <Button onClick={dismiss}>OK</Button>
                    </DialogContent>
                </Dialog>
            )}
            <NotificationHandler
                open={overLimit && removed.length === 0}
                onOpenChange={setOverLimit}
            />
        </>
    );
}
