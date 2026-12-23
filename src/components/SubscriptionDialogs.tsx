import IosInstallDialog from "@/components/IosInstallDialog";
import NotificationPermissionDialog from "@/components/NotificationPermissionDialog";

export interface SubscriptionDialogsProps {
    stationId: string;
    iosInstallOpen: boolean;
    onIosInstallOpenChange: (open: boolean) => void;
    permissionOpen: boolean;
    onPermissionOpenChange: (open: boolean) => void;
    onPermissionConfirm: () => void;
}

/** The dialogs the subscribe flow can open. Spread `dialogProps` from `useStationSubscription`. */
export default function SubscriptionDialogs({
    stationId,
    iosInstallOpen,
    onIosInstallOpenChange,
    permissionOpen,
    onPermissionOpenChange,
    onPermissionConfirm,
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
        </>
    );
}
