import { TrendingUp } from "lucide-react";
import { useStationTrend } from "@/hooks/useWaterLevelHistory";
import { formatMetres } from "@/lib/thresholds";
import { cn } from "@/lib/utils";
import { rateOfRise } from "../../convex/lib/rateOfRise";
import type { PublishedStation } from "../../convex/lib/snapshotContract";

interface RateOfRiseProps {
    station: PublishedStation;
    now: number;
    className?: string;
}

/**
 * "Rose 0.6 m in 45 min", or nothing when the rules find no rise to show. Adds "up to
 * 20 min ago" when it was measured to a Reading before the one whose height is shown beside it.
 */
export default function RateOfRise({ station, now, className }: RateOfRiseProps) {
    const { data: trend } = useStationTrend(station.id);
    const rise = trend && rateOfRise(station, trend, now);
    if (!rise) return null;
    const stopsShort = rise.measuredTo < Date.parse(station.current_levels!.updated_at);
    const upTo = stopsShort ? `, up to ${Math.round((now - rise.measuredTo) / 60_000)} min ago` : "";
    return (
        <p className={cn("flex items-center gap-1 text-sm font-medium", className)}>
            <TrendingUp className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
            <span>{`Rose ${formatMetres(rise.metres)} in ${Math.round(rise.minutes)} min${upTo}`}</span>
        </p>
    );
}
