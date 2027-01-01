import { useEffect, useState } from "react";
import {
    subscribeToStation,
    unsubscribeFromStation,
    isSubscribedToStation,
    hasRoomForSubscription,
    MAX_SUBSCRIPTIONS,
    type SubscribeResult,
} from "@/services/notificationService";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { canChooseHeight, type NotifyHeightStation } from "@/components/NotifyHeight";
import { canReceivePush, getPushSupport } from "@/utils/pushSupport";
import type { SubscriptionDialogsProps } from "@/components/SubscriptionDialogs";
import type { Status } from "../../convex/lib/stationRules";

interface UseStationSubscriptionInput {
    stationId: string;
    /** Shown in the toasts, and stored alongside the ID. */
    stationName: string;
    /** Recorded on the `station_watched` event. */
    district?: string;
    /** The Status the Station rules give; Stale and Offline are already `Unknown`. */
    status: Status;
    currentLevel: number | null | undefined;
    /** The Station, for choosing a Notify Height. Absent until it has loaded. */
    heightStation?: NotifyHeightStation;
}

interface UseStationSubscriptionReturn {
    isSubscribed: boolean;
    isLoading: boolean;
    /** The visitor has blocked notifications. Read at render, so it can lag a mid-session change. */
    isBlocked: boolean;
    toggle: () => void;
    /** Opens the dialog for the person's Notify Height. */
    chooseHeight: () => void;
    /** Spread onto `<SubscriptionDialogs />`. */
    dialogProps: SubscriptionDialogsProps;
}

const BLOCKED_TOAST = {
    title: "Notifications blocked",
    description: "Notifications blocked \u2014 enable in browser settings",
};

const LIMIT_TOAST = {
    title: "Subscription limit reached",
    description: `You can watch up to ${MAX_SUBSCRIPTIONS} Stations. Remove one to add another.`,
};

const readPermission = (): NotificationPermission =>
    typeof Notification !== "undefined" ? Notification.permission : "default";

/**
 * The whole subscribe flow for one Station: what the bell shows, and what
 * tapping it does.
 *
 * A station only reads as subscribed when this device can actually receive
 * push (supported platform + granted permission). Otherwise an iOS Safari tab,
 * or a browser whose permission was later revoked, would show "Notifications On" for
 * Notifications that can never arrive (#78).
 */
export function useStationSubscription({
    stationId,
    stationName,
    district,
    status,
    currentLevel,
    heightStation,
}: UseStationSubscriptionInput): UseStationSubscriptionReturn {
    const readSubscribed = () => isSubscribedToStation(stationId) && canReceivePush();

    const [isSubscribed, setIsSubscribed] = useState<boolean>(readSubscribed);
    const [isLoading, setIsLoading] = useState(false);
    const [iosInstallOpen, setIosInstallOpen] = useState(false);
    const [permissionOpen, setPermissionOpen] = useState(false);
    const [heightOpen, setHeightOpen] = useState(false);
    const { toast } = useToast();

    // The stored Subscriptions changed elsewhere: another tab, or the startup migration.
    // Ignored mid-toggle, where the bell is showing the optimistic state.
    useEffect(() => {
        if (isLoading) return;
        const refresh = () => setIsSubscribed(isSubscribedToStation(stationId) && canReceivePush());
        window.addEventListener("storage", refresh);
        return () => window.removeEventListener("storage", refresh);
    }, [stationId, isLoading]);

    const subscribeOptimistically = async (): Promise<SubscribeResult> => {
        setIsLoading(true);
        setIsSubscribed(true); // optimistic update
        try {
            const result = await subscribeToStation(stationId, stationName, district);
            if (!result.permissionGranted) {
                // Revert optimistic React state; localStorage rollback is handled by subscribeToStation
                setIsSubscribed(false);
            }
            return result;
        } catch {
            setIsSubscribed(readSubscribed());
            return { permissionGranted: false, reason: "unavailable" };
        } finally {
            setIsLoading(false);
        }
    };

    const subscribe = async () => {
        const result = await subscribeOptimistically();
        if (result.permissionGranted) {
            // Only an offer, so that subscribing stays one tap (#81).
            const action =
                heightStation && canChooseHeight(heightStation) ? (
                    <ToastAction altText="Choose your own height" onClick={() => setHeightOpen(true)}>
                        Choose a height
                    </ToastAction>
                ) : undefined;
            if (status === "Danger") {
                toast({
                    title: `\u26A0\uFE0F ${stationName} is currently at Danger level`,
                    description: `Current level: ${currentLevel ?? "unknown"}m`,
                    action,
                });
            } else {
                toast({
                    title: `\uD83D\uDD14 Subscribed to ${stationName}`,
                    description: "You'll receive notifications when this station is rising fast at Warning level, or reaches Danger level",
                    action,
                });
            }
        } else if (result.reason === "denied") {
            toast(BLOCKED_TOAST);
        } else if (result.reason === "limit-reached") {
            toast(LIMIT_TOAST);
        } else {
            toast({
                title: "Notifications not turned on",
                description: "We couldn't set up notifications on this device. Please try again.",
            });
        }
    };

    const unsubscribe = async () => {
        setIsLoading(true);
        setIsSubscribed(false); // optimistic update
        // Said straight away; a background failure only puts the bell back.
        toast({
            title: `\uD83D\uDD15 Unsubscribed from ${stationName}`,
            description: "You'll no longer receive notifications for this station",
        });
        try {
            await unsubscribeFromStation(stationId);
        } catch {
            setIsSubscribed(readSubscribed());
        } finally {
            setIsLoading(false);
        }
    };

    const toggle = () => {
        if (isSubscribed) {
            void unsubscribe();
            return;
        }

        const support = getPushSupport();
        if (support === "ios-install-required") {
            setIosInstallOpen(true);
            return;
        }
        if (support === "unsupported") {
            toast({
                title: "Notifications not available",
                description: "This browser can't receive push notifications.",
            });
            return;
        }

        // Before anything about permission, so nobody grants it and is then refused.
        if (!hasRoomForSubscription(stationId)) {
            toast(LIMIT_TOAST);
            return;
        }

        // Read again at click time: the visitor may have changed it since the last render.
        const permission = readPermission();
        if (permission === "denied") {
            toast(BLOCKED_TOAST);
            return;
        }
        if (permission === "default") {
            setPermissionOpen(true);
            return;
        }
        void subscribe();
    };

    return {
        isSubscribed,
        isLoading,
        isBlocked: readPermission() === "denied",
        toggle,
        chooseHeight: () => setHeightOpen(true),
        dialogProps: {
            stationId,
            iosInstallOpen,
            onIosInstallOpenChange: setIosInstallOpen,
            permissionOpen,
            onPermissionOpenChange: setPermissionOpen,
            onPermissionConfirm: () => void subscribe(),
            heightStation,
            heightOpen,
            onHeightOpenChange: setHeightOpen,
        },
    };
}
