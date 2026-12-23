import { useFilter } from '@/lib/FilterContext'
import { STATUS_ORDER, type StatusCounts } from '@/lib/stationListQuery'
import { STATUS_DOT_CLASS } from '@/lib/statusStyles'
import type { Status } from '../../convex/lib/stationRules'

interface StatusSummaryProps {
    counts: StatusCounts
}

const SEGMENT_LABEL: Record<Status, string> = {
    Normal: 'normal',
    Alert: 'alert',
    Warning: 'warning',
    Danger: 'danger',
    Unknown: 'no data',
}

export default function StatusSummary({ counts }: StatusSummaryProps) {
    const { advancedFilters, updateAdvancedFilters } = useFilter()

    const handleSegmentClick = (status: Status) => {
        const currentLevels = advancedFilters.alertLevels
        // If this level is already the only active filter, clear it
        if (currentLevels.length === 1 && currentLevels[0] === status) {
            updateAdvancedFilters({ alertLevels: [] })
        } else {
            updateAdvancedFilters({ alertLevels: [status] })
        }
    }

    return (
        <div className="flex items-center gap-3 flex-wrap px-1 py-2">
            {STATUS_ORDER.map((status) => {
                const count = counts[status]
                if (count === 0) return null

                const isActive =
                    advancedFilters.alertLevels.length === 1 &&
                    advancedFilters.alertLevels[0] === status

                return (
                    <button
                        key={status}
                        type="button"
                        onClick={() => handleSegmentClick(status)}
                        className={`flex items-center gap-1.5 text-sm transition-opacity ${
                            isActive ? 'opacity-100 font-medium' : 'opacity-70 hover:opacity-100'
                        }`}
                    >
                        <span
                            className={`w-2 h-2 rounded-full flex-shrink-0 ${STATUS_DOT_CLASS[status]}`}
                            aria-hidden="true"
                        />
                        <span>{count} {SEGMENT_LABEL[status]}</span>
                    </button>
                )
            })}
        </div>
    )
}
