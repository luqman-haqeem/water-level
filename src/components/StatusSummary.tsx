import { useMemo } from 'react'
import { useFilter } from '@/lib/FilterContext'
import { useNow } from '@/hooks/useNow'
import { evaluateStation, statusLevel, type Status } from '../../convex/lib/stationRules'

interface StationForSummary {
    station_status: boolean
    current_levels: {
        current_level: number
        updated_at: string | number | undefined
        alert_level: string
    } | null
}

interface StatusSummaryProps {
    stations: StationForSummary[]
}

// Display order of the segments.
const STATUS_ORDER: Status[] = ['Normal', 'Alert', 'Warning', 'Danger', 'Unknown']

const STATUS_CONFIG: Record<Status, { label: string; dotClass: string }> = {
    Normal: { label: 'normal', dotClass: 'bg-normal' },
    Alert: { label: 'alert', dotClass: 'bg-alert' },
    Warning: { label: 'warning', dotClass: 'bg-warning' },
    Danger: { label: 'danger', dotClass: 'bg-danger' },
    Unknown: { label: 'no data', dotClass: 'bg-muted-foreground/50' },
}

export default function StatusSummary({ stations }: StatusSummaryProps) {
    const { advancedFilters, updateAdvancedFilters } = useFilter()

    const now = useNow()

    const counts = useMemo(() => {
        const result: Record<Status, number> = {
            Unknown: 0,
            Normal: 0,
            Alert: 0,
            Warning: 0,
            Danger: 0,
        }

        // Only count online stations
        const onlineStations = stations.filter(s => s.station_status)

        // Bucket on the shown Status: Stale or missing data counts as "no data".
        for (const station of onlineStations) {
            result[evaluateStation(station, now).status]++
        }

        return result
    }, [stations, now])

    const handleSegmentClick = (filterValue: string) => {
        const currentLevels = advancedFilters.alertLevels
        // If this level is already the only active filter, clear it
        if (currentLevels.length === 1 && currentLevels[0] === filterValue) {
            updateAdvancedFilters({ alertLevels: [] })
        } else {
            updateAdvancedFilters({ alertLevels: [filterValue] })
        }
    }

    return (
        <div className="flex items-center gap-3 flex-wrap px-1 py-2">
            {STATUS_ORDER.map((key) => {
                const config = STATUS_CONFIG[key]
                const filterValue = String(statusLevel(key))
                const count = counts[key]
                if (count === 0) return null

                const isActive =
                    advancedFilters.alertLevels.length === 1 &&
                    advancedFilters.alertLevels[0] === filterValue

                return (
                    <button
                        key={key}
                        type="button"
                        onClick={() => handleSegmentClick(filterValue)}
                        className={`flex items-center gap-1.5 text-sm transition-opacity ${
                            isActive ? 'opacity-100 font-medium' : 'opacity-70 hover:opacity-100'
                        }`}
                    >
                        <span
                            className={`w-2 h-2 rounded-full flex-shrink-0 ${config.dotClass}`}
                            aria-hidden="true"
                        />
                        <span>{count} {config.label}</span>
                    </button>
                )
            })}
        </div>
    )
}
