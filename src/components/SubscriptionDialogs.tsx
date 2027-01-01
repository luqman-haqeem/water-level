import IosInstallDialog from "@/components/IosInstallDialog";
import NotificationPermissionDialog from "@/components/NotificationPermissionDialog";
import { NotifyHeightDialog, type NotifyHeightStation } from "@/components/NotifyHeight";

export interface SubscriptionDialogsProps {
    stationId: string;
    iosInstallOpen: boolean;
    onIosInstallOpenChange: (open: boolean) => void;
    permissionOpen: boolean;
    onPermissionOpenChange: (open: boolean) => void;
    onPermissionConfirm: () => void;
    /** Absent until the Station has loaded. */
    heightStation?: NotifyHeightStation;
    heightOpen: boolean;
    onHeightOpenChange: (open: boolean) => void;
}

/** The dialogs the subscribe flow can open. Spread `dialogProps` from `useStationSubscription`. */
export default function SubscriptionDialogs({
    stationId,
    iosInstallOpen,
    onIosInstallOpenChange,
    permissionOpen,
    onPermissionOpenChange,
    onPermissionConfirm,
    heightStation,
    heightOpen,
    onHeightOpenChange,
}: SubscriptionDialogsProps) {
    return (
        <>
            <IosInstallDialog
                open={iosInstallOpen}
                onOpenChange={onIosInstallOpenChange}
                stationId={stationId}
            />
            <NotificationPermissionDialog
                open={permissionOpen}
                onOpenChange={onPermissionOpenChange}
                onConfirm={onPermissionConfirm}
            />
            {heightStation && (
                <NotifyHeightDialog
                    station={heightStation}
                    open={heightOpen}
                    onOpenChange={onHeightOpenChange}
                />
            )}
        </>
    );
}
