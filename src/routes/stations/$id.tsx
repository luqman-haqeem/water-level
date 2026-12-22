import { useState, useMemo } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChevronLeft, ChevronRight, Expand, BellOff, X } from "lucide-react";
import { BellIcon, BellRingIcon } from "@/components/icons/IconLibrary";
import useSwipeGestures from "@/hooks/useSwipeGestures";
import AlertLevelBadge from "@/components/AlertLevelBadge";
import WaterLevelGauge from "@/components/WaterLevelGauge";
import LoadingSpinner from "@/components/LoadingSpinner";
import { Badge } from "@/components/ui/badge";
import formatTimestamp from "@/utils/timeUtils";
import { useNow } from "@/hooks/useNow";
import { evaluateStation, statusLevel, type Status, type ThresholdDistance } from "../../../convex/lib/stationRules";
import FullscreenModal from "@/components/FullscreenModal";
import { useStationDetail } from "@/hooks/useStationDetail";
import { useStations } from "@/hooks/useStations";
import { useFilter } from "@/lib/FilterContext";
import MiniTrendChart from "@/components/MiniTrendChart";
import { useEffect } from "react";
import { useStationSubscription } from "@/hooks/useStationSubscription";
import { getSubscribedStationIds } from "@/services/notificationService";
import { passesOfflineFilter } from "@/lib/offlineFilter";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import NotificationPermissionDialog from "@/components/NotificationPermissionDialog";
import { cameraFrameUrl, NO_FRAME_IMAGE } from "@/lib/cameraImageUrl";
import { snapshotBaseUrl } from "@/lib/snapshotEnv";
import { formatThreshold } from "@/lib/thresholds";
import IosInstallDialog from "@/components/IosInstallDialog";
import { getPushSupport } from "@/utils/pushSupport";
import { track, trackAlertOpenFromUrl } from "@/lib/analytics";

// Severity colour for the hero number
const HERO_LEVEL_COLOR: Record<Status, string> = {
    Unknown: "text-muted-foreground",
    Normal: "", // inherit default foreground
    Alert: "text-alert",
    Warning: "text-warning",
    Danger: "text-danger",
};

type DeltaSeverity = "unknown" | "normal" | "alert" | "warning" | "danger";

/**
 * Words the Station rules' Threshold distance. The colour is the Threshold just below
 * the one measured to, when the Station publishes it: below Danger with Warning
 * reached reads as warning, below Warning with Alert reached as alert, and anything
 * measured from under every published Threshold as normal.
 */
function describeThresholdDistance(
    distance: ThresholdDistance,
    station: {
        current_levels: unknown;
        alert_water_level: number | null;
        warning_water_level: number | null;
    }
): { text: string; severity: DeltaSeverity } | null {
    if (!station.current_levels) return null;
    switch (distance.kind) {
        case "none":
            return { text: "No threshold levels published for this station", severity: "unknown" };
        case "atOrAboveDanger":
            return { text: "At or above Danger level", severity: "danger" };
        case "below": {
            const reached =
                distance.threshold === "Danger"
                    ? station.warning_water_level !== null && "warning"
                    : distance.threshold === "Warning"
                      ? station.alert_water_level !== null && "alert"
                      : false;
            return {
                text: `${distance.metres.toFixed(2)}m below ${distance.threshold}`,
                severity: reached || "normal",
            };
        }
    }
}

export function StationDetailRoute() {
    const navigate = useNavigate();
    const { id: stationId } = useParams({ strict: false });

    // Fetch ONLY this station's details (optimized: 4 DB lookups instead of all stations)
    const { data: currentStation, isLoading: isLoadingStation } = useStationDetail(stationId);

    // Computed once so the click target and the rendered frame can never disagree, and
    // because narrowing `currentStation.cameras` does not survive into the onClick callback.
    const stationCamera = currentStation?.cameras ?? null;
    const stationFrameUrl = stationCamera ? cameraFrameUrl(snapshotBaseUrl(), stationCamera) : null;

    const { isSubscribed, subscribe, unsubscribe } = useStationSubscription(
        stationId || "",
        currentStation?.station_name || "Unknown Station",
        currentStation?.districts?.name
    );

    // Fetch full station list only for prev/next navigation (cached from list page visit)
    const { data: stations } = useStations();
    const { advancedFilters } = useFilter();
    const now = useNow();
    const stationsData = useMemo(() => {
        if (!stations) return [];
        // Offline Stations are hidden unless "show offline" is on, but a subscriber
        // keeps theirs (ADR-0001). Re-read on isSubscribed so (un)subscribing here
        // updates prev/next at once.
        const offlineFilter = {
            showOffline: advancedFilters.showOfflineStations,
            subscribedIds: getSubscribedStationIds(),
        };
        let list = stations.filter((s) => passesOfflineFilter(s, offlineFilter));
        // Apply district filter
        if (advancedFilters.districts.length > 0) {
            list = list.filter((s) => advancedFilters.districts.includes(s.districts.name));
        }
        // Apply alert level filter
        if (advancedFilters.alertLevels.length > 0) {
            // Same bucket as the list page: the shown Status, so Stale or missing is "No data".
            list = list.filter((s) =>
                advancedFilters.alertLevels.includes(String(statusLevel(evaluateStation(s, now).status)))
            );
        }
        // Apply camera filter
        if (advancedFilters.showCameraOnly) {
            list = list.filter((s) => s.cameras !== null);
        }
        // Apply water level range filter
        if (advancedFilters.waterLevelRange.min !== null || advancedFilters.waterLevelRange.max !== null) {
            const { min, max } = advancedFilters.waterLevelRange;
            list = list.filter((s) => {
                const level = s.current_levels?.current_level;
                if (level === undefined) return false;
                return (min === null || level >= min) && (max === null || level <= max);
            });
        }
        return list;
        // isSubscribed isn't read here, but it's what changes when the stored Subscriptions do.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stations, advancedFilters, now, isSubscribed]);

    const [isFullscreenOpen, setIsFullscreenOpen] = useState(false);
    const [fullscreenImageSrc, setFullscreenImageSrc] = useState("");
    const [showPermDialog, setShowPermDialog] = useState(false);
    const [showIosDialog, setShowIosDialog] = useState(false);
    const [showDetailHint, setShowDetailHint] = useState(
        () => localStorage.getItem("hint-detail-dismissed") !== "true"
    );

    const dismissDetailHint = () => {
        localStorage.setItem("hint-detail-dismissed", "true");
        setShowDetailHint(false);
    };

    // Find current station's position in the list for navigation
    const currentIndex = stationsData.findIndex(
        (s) => s.id.toString() === stationId
    );

    // Update document title
    useEffect(() => {
        if (currentStation) {
            document.title = `${currentStation.station_name} - River Water Level`;
        }
        return () => {
            document.title = "River Water Level";
        };
    }, [currentStation]);

    // Attribute opens that came from a push notification (#75)
    useEffect(() => {
        if (stationId) trackAlertOpenFromUrl(stationId);
    }, [stationId]);
    const { toast } = useToast();

    const evaluation = currentStation ? evaluateStation(currentStation, now) : null;
    const status: Status = evaluation?.status ?? "Unknown";
    const stale = evaluation?.isStale ?? false;

    const doSubscribe = async () => {
        const result = await subscribe();
        if (result.permissionGranted) {
            if (status === "Danger") {
                toast({
                    title: `\u26A0\uFE0F ${currentStation?.station_name} is currently at Danger level`,
                    description: `Current level: ${currentStation?.current_levels?.current_level ?? 'unknown'}m`,
                });
            } else {
                toast({
                    title: `\uD83D\uDD14 Subscribed to ${currentStation?.station_name}`,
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

    const handleSubscribeClick = () => {
        if (isSubscribed) {
            unsubscribe().catch(() => {
                // silently handle background unsubscribe failure
            });
            toast({
                title: `\uD83D\uDD15 Unsubscribed from ${currentStation?.station_name}`,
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

    const navigateToStation = (direction: "next" | "prev") => {
        if (stationsData.length === 0 || currentIndex === -1) return;

        let newIndex: number;
        if (direction === "next") {
            newIndex =
                currentIndex + 1 >= stationsData.length
                    ? 0
                    : currentIndex + 1;
        } else {
            newIndex =
                currentIndex - 1 < 0
                    ? stationsData.length - 1
                    : currentIndex - 1;
        }

        const newStation = stationsData[newIndex];
        if (newStation) {
            navigate({
                to: "/stations/$id",
                params: { id: newStation.id.toString() },
            });
        }
    };

    const openFullscreen = (src: string) => {
        track("camera_opened", {
            stationId,
            cameraId: currentStation?.cameras?.jps_camera_id,
            source: "station",
        });
        setFullscreenImageSrc(src);
        setIsFullscreenOpen(true);
    };

    const closeFullscreen = () => {
        setIsFullscreenOpen(false);
        setFullscreenImageSrc("");
    };

    // Swipe gesture support for station navigation
    const swipeRef = useSwipeGestures({
        onSwipeLeft: () => navigateToStation("next"),
        onSwipeRight: () => navigateToStation("prev"),
        threshold: 80,
        restoreScrollOnUp: true,
    });

    if (isLoadingStation) {
        return (
            <div className="flex-1 flex items-center justify-center">
                <LoadingSpinner size="lg" />
            </div>
        );
    }

    if (!currentStation) {
        return (
            <div className="flex-1 flex items-center justify-center">
                <p>Station not found</p>
            </div>
        );
    }

    // Plain-language delta to next threshold. The Station rules work out the
    // distance; the wording stays here.
    const thresholdDelta = evaluation ? describeThresholdDistance(evaluation.thresholdDistance, currentStation) : null;
    const heroLevelColor = HERO_LEVEL_COLOR[status];
    // Render-time check for visual indicator (may be slightly stale if user changes permission mid-session)
    const isDenied = typeof Notification !== 'undefined' && Notification.permission === 'denied';

    return (
        <>
            <div className="flex-1 flex flex-col bg-background">
                {/* Header with back button */}
                <header className="border-b px-4 py-3 flex items-center gap-3 min-h-touch">
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => navigate({ to: "/stations" })}
                        className="min-w-touch min-h-touch"
                    >
                        <ChevronLeft className="w-5 h-5" />
                        <span className="sr-only">Back to stations</span>
                    </Button>
                    <div className="flex-1 min-w-0">
                        <h1 className="text-heading-2 truncate">
                            {currentStation.station_name}
                        </h1>
                        <p className="text-sm text-muted-foreground">
                            {currentStation.districts.name}
                        </p>
                    </div>
                    <Button
                        variant={isSubscribed ? "default" : "outline"}
                        size="sm"
                        onClick={handleSubscribeClick}
                        className="shrink-0 gap-1.5"
                    >
                        {isSubscribed ? (
                            <>
                                <BellRingIcon size="sm" className="text-current" />
                                <span>Alerts On</span>
                            </>
                        ) : isDenied ? (
                            <>
                                <BellOff className="h-4 w-4 opacity-50" />
                                <span>Alerts Blocked</span>
                            </>
                        ) : (
                            <>
                                <BellIcon size="sm" className="text-current" />
                                <span>Get Alerts</span>
                            </>
                        )}
                    </Button>
                </header>

                {/* Main Content */}
                <div
                    ref={swipeRef}
                    className="flex-1 p-4 sm:p-6 overflow-auto pb-20"
                >
                    {/* First-visit detail hint */}
                    {showDetailHint && (
                        <div className="mb-4 p-3 bg-primary/5 border border-primary/20 rounded-lg flex items-start justify-between gap-2">
                            <p className="text-sm text-muted-foreground">
                                This shows how close the river is to flooding. Tap &quot;Get Alerts&quot; to be notified when it reaches Danger level.
                            </p>
                            <button onClick={dismissDetailHint} aria-label="Dismiss" className="text-muted-foreground hover:text-foreground flex-shrink-0">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                    )}

                    {/* Station Status Badge */}
                    {!currentStation.station_status && (
                        <div className="mb-4">
                            <Badge variant="outline">Station disabled</Badge>
                        </div>
                    )}

                    {/* Staleness Banner */}
                    {stale && (
                        <div className="mb-4 rounded-md bg-destructive/10 border border-destructive/30 px-4 py-3">
                            <p className="text-sm font-medium text-destructive">
                                Data may be delayed — last updated{" "}
                                {currentStation.current_levels?.updated_at
                                    ? new Date(currentStation.current_levels.updated_at).toLocaleString()
                                    : "unknown"}
                            </p>
                        </div>
                    )}

                    {/* 1. Hero Section — no card wrapper */}
                    <div className="mb-6 space-y-2">
                        <div className="flex items-center justify-between">
                            <p className="text-sm font-medium text-muted-foreground">
                                Current Water Level
                            </p>
                            <AlertLevelBadge
                                status={status}
                            />
                        </div>
                        <p className={cn("text-4xl font-bold tabular-nums", heroLevelColor)}>
                            {currentStation.current_levels?.current_level ?? "\u2014"}{" "}
                            m
                        </p>
                        {thresholdDelta && (
                            <p className={cn(
                                "text-sm",
                                thresholdDelta.severity === 'danger' && "text-danger",
                                thresholdDelta.severity === 'warning' && "text-warning",
                                thresholdDelta.severity === 'alert' && "text-alert",
                                thresholdDelta.severity === 'normal' && "text-muted-foreground",
                                thresholdDelta.severity === 'unknown' && "text-muted-foreground italic"
                            )}>
                                {thresholdDelta.text}
                            </p>
                        )}
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>
                                Last updated:{" "}
                                {currentStation.current_levels?.updated_at
                                    ? formatTimestamp(
                                          currentStation.current_levels.updated_at.toString()
                                      )
                                    : "Unknown"}
                            </span>
                            <span className="flex items-center gap-1">
                                <div
                                    className={`w-2 h-2 rounded-full ${currentStation.station_status ? "bg-success" : "bg-destructive"}`}
                                />
                                {currentStation.station_status
                                    ? "Station Online"
                                    : "Station Offline"}
                            </span>
                        </div>
                    </div>

                    {/* 2. Gauge — rendered directly */}
                    {currentStation.current_levels && (
                        <div className="mb-6">
                            <WaterLevelGauge
                                currentLevel={
                                    currentStation.current_levels.current_level
                                }
                                levels={{
                                    normal: currentStation.normal_water_level,
                                    alert: currentStation.alert_water_level,
                                    warning: currentStation.warning_water_level,
                                    danger: currentStation.danger_water_level,
                                }}
                                size="md"
                                orientation="horizontal"
                                showLabels={true}
                                showCurrentValue={false}
                            />
                        </div>
                    )}

                    {/* 3. Trend Chart — rendered directly */}
                    {currentStation.current_levels && (
                        <div className="mb-6">
                            <p className="text-sm font-medium text-muted-foreground mb-3">
                                3-Hour Water Level Trend
                            </p>
                            <MiniTrendChart
                                stationId={currentStation.id.toString()}
                                currentLevel={
                                    currentStation.current_levels?.current_level || 0
                                }
                                thresholds={{
                                    normal: currentStation.normal_water_level,
                                    alert: currentStation.alert_water_level,
                                    warning: currentStation.warning_water_level,
                                    danger: currentStation.danger_water_level,
                                }}
                                status={status}
                                height={120}
                            />
                        </div>
                    )}

                    {/* 4. Threshold Reference — vertical list */}
                    <div className="mb-6">
                        <p className="text-sm font-medium text-muted-foreground mb-2">
                            Threshold Levels
                        </p>
                        <div className="space-y-1.5">
                            <div className="flex items-center gap-2">
                                <div className="w-2.5 h-2.5 bg-normal rounded-full" />
                                <span className="text-sm text-muted-foreground w-16">Normal</span>
                                <span className="text-sm font-medium">{formatThreshold(currentStation.normal_water_level)}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <div className="w-2.5 h-2.5 bg-alert rounded-full" />
                                <span className="text-sm text-muted-foreground w-16">Alert</span>
                                <span className="text-sm font-medium">{formatThreshold(currentStation.alert_water_level)}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <div className="w-2.5 h-2.5 bg-warning rounded-full" />
                                <span className="text-sm text-muted-foreground w-16">Warning</span>
                                <span className="text-sm font-medium">{formatThreshold(currentStation.warning_water_level)}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <div className="w-2.5 h-2.5 bg-danger rounded-full" />
                                <span className="text-sm text-muted-foreground w-16">Danger</span>
                                <span className="text-sm font-medium">{formatThreshold(currentStation.danger_water_level)}</span>
                            </div>
                        </div>
                    </div>

                    {/* 5. Camera Feed */}
                    <Card className="mb-6">
                        <CardHeader className="p-4">
                            <CardTitle className="text-sm font-medium">
                                Camera Feed
                            </CardTitle>
                        </CardHeader>
                        <CardContent className="p-4 pt-0">
                            {currentStation?.cameras &&
                            currentStation?.cameras?.is_enabled ? (
                                <div>
                                    <div
                                        onClick={() =>
                                            stationFrameUrl &&
                                            openFullscreen(stationFrameUrl)
                                        }
                                        className="relative cursor-pointer"
                                    >
                                        <img
                                            key={currentStation.current_levels?.updated_at?.toString()}
                                            src={stationFrameUrl ?? NO_FRAME_IMAGE}
                                            alt="Live camera feed"
                                            className="w-full rounded-md"
                                            onError={(e) =>
                                                (e.currentTarget.src =
                                                    NO_FRAME_IMAGE)
                                            }
                                        />
                                        <div className="absolute top-0 right-0 m-2">
                                            <Expand className="h-6 w-6 text-white bg-black bg-opacity-50 rounded-full p-1" />
                                        </div>
                                    </div>
                                    {stale && (
                                        <p className="text-xs text-destructive mt-2">
                                            Sensor data may be delayed — check camera for current conditions
                                        </p>
                                    )}
                                </div>
                            ) : (
                                <p className="text-center text-muted-foreground">
                                    No camera feed available.
                                </p>
                            )}
                        </CardContent>
                    </Card>
                </div>

                {/* Mobile Navigation Footer - only shown when station list is available */}
                {stationsData.length > 0 && currentIndex !== -1 && (
                    <footer className="border-t bg-background/95 backdrop-blur p-4 flex justify-between items-center md:hidden">
                        <Button
                            variant="outline"
                            onClick={() => navigateToStation("prev")}
                            className="min-w-touch min-h-touch px-4"
                        >
                            <ChevronLeft className="w-5 h-5 mr-1" />
                            <span>Previous</span>
                        </Button>
                        <div className="text-sm text-muted-foreground text-center px-2">
                            <div className="font-medium">
                                Station {currentIndex + 1}
                            </div>
                            <div className="text-xs">
                                of {stationsData.length}
                            </div>
                        </div>
                        <Button
                            variant="outline"
                            onClick={() => navigateToStation("next")}
                            className="min-w-touch min-h-touch px-4"
                        >
                            <span>Next</span>
                            <ChevronRight className="w-5 h-5 ml-1" />
                        </Button>
                    </footer>
                )}
            </div>

            <FullscreenModal
                open={isFullscreenOpen}
                onOpenChange={closeFullscreen}
                imageSrc={fullscreenImageSrc}
                cameraName={`${currentStation.station_name} Camera Feed`}
                onSwipeUp={() => closeFullscreen()}
                showControls={false}
            />

            <IosInstallDialog
                open={showIosDialog}
                onOpenChange={setShowIosDialog}
                stationId={stationId}
            />
            <NotificationPermissionDialog
                open={showPermDialog}
                onOpenChange={setShowPermDialog}
                onConfirm={doSubscribe}
            />
        </>
    );
}
