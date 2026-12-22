import { useState } from 'react'
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { cn } from '@/lib/utils'
import formatTimestamp from '@/utils/timeUtils'
import { useNow } from '@/hooks/useNow'
import { evaluateStation, type Status } from '../../convex/lib/stationRules'
import { formatDistance } from '@/utils/locationUtils'
import AlertLevelBadge from "@/components/AlertLevelBadge"
import WaterLevelGauge from "@/components/WaterLevelGauge"
import { haptics } from '@/utils/haptics'
import {
    WaterIcon,
    LocationIcon,
    TimeIcon,
    CameraIcon,
    BellIcon,
    BellRingIcon,
} from '@/components/icons/IconLibrary'
import { BellOff } from 'lucide-react'
import { Id } from "../../convex/_generated/dataModel"
import MicroTrendChart from './MicroTrendChart'
import { useStationSubscription } from '@/hooks/useStationSubscription'
import { useToast } from '@/hooks/use-toast'
import NotificationPermissionDialog from '@/components/NotificationPermissionDialog'
import IosInstallDialog from '@/components/IosInstallDialog'
import { getPushSupport } from '@/utils/pushSupport'

interface Station {
    id: Id<"stations"> | number
    station_name: string
    districts: {
        name: string
    }
    current_levels: {
        current_level: number
        updated_at: string | number | undefined
        alert_level: string
    } | null
    cameras: {
        img_url: string | undefined
        jps_camera_id: string
        is_enabled: boolean
    } | null
    // null = JPS publishes no threshold for this station. Must not be coerced to
    // 0: `level >= 0` is true for every reading, which is the #73 DANGER bug.
    normal_water_level: number | null
    alert_water_level: number | null
    warning_water_level: number | null
    danger_water_level: number | null
    station_status: boolean
}

interface StationCardProps {
    station: Station
    isSelected: boolean
    onSelect: (station: Station) => void
    className?: string
    showGauge?: boolean
    distance?: number
}

const CARD_BG: Record<Status, string> = {
    Unknown: 'opacity-60',
    Normal: '',
    Alert: 'bg-alert/5',
    Warning: 'bg-warning/8',
    Danger: 'bg-danger/10',
};

const LEVEL_COLOR: Record<Status, string> = {
    Unknown: 'text-muted-foreground',
    Normal: '',  // inherit default foreground
    Alert: 'text-alert',
    Warning: 'text-warning',
    Danger: 'text-danger',
};

export default function StationCard({
    station,
    isSelected,
    onSelect,
    className,
    showGauge = false,
    distance
}: StationCardProps) {
    const { isSubscribed, subscribe, unsubscribe } = useStationSubscription(station.id.toString(), station.station_name, station.districts?.name);
    const { toast } = useToast();
    const [animKey, setAnimKey] = useState(0);
    const [showPermDialog, setShowPermDialog] = useState(false);
    const [showIosDialog, setShowIosDialog] = useState(false);

    const now = useNow();
    const { status, isStale: stale } = evaluateStation(station, now);

    // Severity styling: colour the data, not the container.
    // Normal cards are plain; only exceptions get visual treatment.
    const cardBg = CARD_BG[status];
    const levelColor = LEVEL_COLOR[status];

    const doSubscribe = async () => {
        const result = await subscribe();
        if (result.permissionGranted) {
            if (status === 'Danger') {
                toast({
                    title: `\u26A0\uFE0F ${station.station_name} is currently at Danger level`,
                    description: `Current level: ${station.current_levels?.current_level ?? 'unknown'}m`,
                });
            } else {
                toast({
                    title: `\uD83D\uDD14 Subscribed to ${station.station_name}`,
                    description: "You'll receive alerts when this station reaches danger level",
                });
            }
        } else if (result.reason === "denied") {
            toast({
                title: "Notifications blocked",
                description: "Notifications blocked \u2014 enable in browser settings",
            });
        } else {
            toast({
                title: "Alerts not turned on",
                description: "We couldn't set up notifications on this device. Please try again.",
            });
        }
    };

    const handleBellClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        setAnimKey(k => k + 1);

        if (isSubscribed) {
            unsubscribe().catch(() => {
                // silently handle background unsubscribe failure
            });
            toast({
                title: `\uD83D\uDD15 Unsubscribed from ${station.station_name}`,
                description: "You'll no longer receive alerts for this station",
            });
        } else {
            const support = getPushSupport();
            if (support === "ios-install-required") {
                setShowIosDialog(true);
                return;
            }
            if (support === "unsupported") {
                toast({
                    title: "Alerts not available",
                    description: "This browser can't receive push notifications.",
                });
                return;
            }
            // Read permission at click time for accurate functional check
            const permissionState = typeof Notification !== 'undefined' ? Notification.permission : 'default';
            if (permissionState === 'denied') {
                toast({
                    title: "Notifications blocked",
                    description: "Notifications blocked \u2014 enable in browser settings",
                });
                return;
            }
            if (permissionState === 'default') {
                setShowPermDialog(true);
                return;
            }
            // Permission already granted
            doSubscribe();
        }
    };

    // Render-time check for visual indicator (may be slightly stale if user changes permission mid-session)
    const isDenied = typeof Notification !== 'undefined' && Notification.permission === 'denied';

    return (
        <>
            <Card
                className={cn(
                    "mb-3 cursor-pointer transition-all duration-200 hover:shadow-md",
                    "border border-border/50 hover:border-primary/50",
                    "active:scale-[0.98] active:border-primary",
                    cardBg,
                    isSelected && "border-primary shadow-md ring-2 ring-primary/20 bg-primary/5",
                    className
                )}
                onClick={() => {
                    haptics.select()
                    onSelect(station)
                }}
            >
                <CardContent className="p-4 space-y-3">
                    {/* Header Row */}
                    <div className="flex items-start justify-between">
                        <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1">
                                <LocationIcon size="sm" className="flex-shrink-0" />
                                <h3 className="text-station-name truncate">{station.station_name}</h3>
                                {station.cameras && (
                                    <CameraIcon size="sm" className="text-muted-foreground flex-shrink-0" />
                                )}
                            </div>
                            <div className="flex items-center justify-between">
                                <p className="text-metadata truncate">{station.districts.name}</p>
                                {distance !== undefined && (
                                    <Badge variant="secondary" className="ml-2 text-xs">
                                        {formatDistance(distance)}
                                    </Badge>
                                )}
                            </div>
                        </div>
                        <button
                            type="button"
                            aria-label={isDenied ? "Notifications blocked" : "Toggle notification subscription"}
                            data-subscribed={isSubscribed ? "true" : "false"}
                            onClick={handleBellClick}
                            className="ml-2 p-1 rounded-full hover:bg-muted transition-colors flex-shrink-0"
                        >
                            <span key={animKey} className={cn("inline-flex", animKey > 0 && "animate-bell-ring")}>
                                {isSubscribed ? (
                                    <BellRingIcon size="sm" className="text-primary" />
                                ) : isDenied ? (
                                    <BellOff className="h-4 w-4 text-muted-foreground opacity-50" />
                                ) : (
                                    <BellIcon size="sm" className="text-muted-foreground" />
                                )}
                            </span>
                        </button>
                    </div>

                    {/* Data Row with Mini Chart */}
                    <div className="flex items-center justify-between">
                        {/* Left: Water Level */}
                        <div className="flex items-center gap-2">
                            <WaterIcon size="sm" />
                            <div>
                                <span className={cn("text-water-level", levelColor)}>
                                    {station.current_levels?.current_level ?? '\u2014'}<span className="text-body-small font-normal">m</span>
                                </span>
                            </div>
                        </div>

                        {/* Center: Mini Trend Chart */}
                        <div className="flex-1 flex justify-center px-4">
                            <MicroTrendChart
                                stationId={station.id.toString()}
                                currentLevel={station.current_levels?.current_level ?? 0}
                                status={status}
                                normalLevel={station.normal_water_level}
                                dangerLevel={station.danger_water_level}
                            />
                        </div>

                        {/* Right: Status */}
                        <div className="text-right">
                            <div className="flex items-center gap-1 justify-end">
                                <AlertLevelBadge
                                    status={status}
                                    className="text-xs"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Bottom Row: Last Updated */}
                    <div className={cn("flex items-center justify-center gap-1 pt-1", stale ? "text-destructive" : "text-metadata")}>
                        <TimeIcon size="xs" />
                        <span>
                            {station.current_levels?.updated_at
                                ? formatTimestamp(station.current_levels.updated_at.toString())
                                : 'Unknown'}
                        </span>
                    </div>

                    {/* Visual Water Level Gauge */}
                    {showGauge && station.current_levels && (
                        <div className="pt-2 border-t border-border/50">
                            <WaterLevelGauge
                                currentLevel={station.current_levels.current_level}
                                levels={{
                                    normal: station.normal_water_level,
                                    alert: station.alert_water_level,
                                    warning: station.warning_water_level,
                                    danger: station.danger_water_level
                                }}
                                size="sm"
                                orientation="horizontal"
                                showLabels={false}
                                showCurrentValue={false}
                                className="mt-2"
                            />
                        </div>
                    )}

                    {/* Station Status Indicator */}
                    {!station.station_status && (
                        <div className="flex items-center gap-1 text-caption text-destructive">
                            <div className="w-2 h-2 bg-destructive rounded-full"></div>
                            <span>Station Offline</span>
                        </div>
                    )}
                </CardContent>
            </Card>

            <IosInstallDialog
                open={showIosDialog}
                onOpenChange={setShowIosDialog}
                stationId={station.id.toString()}
            />
            <NotificationPermissionDialog
                open={showPermDialog}
                onOpenChange={setShowPermDialog}
                onConfirm={doSubscribe}
            />
        </>
    )
}
