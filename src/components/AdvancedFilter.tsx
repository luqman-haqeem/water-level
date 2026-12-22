import { useState, useMemo } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { cn } from '@/lib/utils'
import { haptics } from '@/utils/haptics'
import {
    FilterIcon,
    //   SearchIcon, 
    CloseIcon,
    LocationIcon,
    WaterIcon,
    CameraIcon,
    TimeIcon
} from '@/components/icons/IconLibrary'
import { useFilter, FilterOptions } from '../lib/FilterContext'
import { STATUS_ORDER, type StatusCounts } from '@/lib/stationListQuery'
import { STATUS_LABEL, type Status } from '../../convex/lib/stationRules'

interface AdvancedFilterProps {
    stations: { districts: { name: string } }[]
    /** Stations per Status, from the Station list query. */
    counts: StatusCounts
    /** How many Stations match the current filters. */
    resultCount: number
    className?: string
}

const STATUS_DOT: Record<Status, string> = {
    Normal: 'bg-normal',
    Alert: 'bg-alert',
    Warning: 'bg-warning',
    Danger: 'bg-danger',
    Unknown: 'bg-muted-foreground/50',
}

export default function AdvancedFilter({
    stations,
    counts,
    resultCount,
    className
}: AdvancedFilterProps) {
    const [isOpen, setIsOpen] = useState(false)

    // Use the global filter context instead of local state
    const { advancedFilters: filters, updateAdvancedFilters, clearAdvancedFilters, hasActiveAdvancedFilters, activeAdvancedFilterCount } = useFilter()

    // Get unique districts
    const availableDistricts = useMemo(() => {
        const districts = new Set(stations.map(station => station.districts.name))
        return Array.from(districts).sort()
    }, [stations])

    // Update filters - no need to call onFilterChange since we use global context
    const updateFilters = (newFilters: Partial<FilterOptions>) => {
        updateAdvancedFilters(newFilters)
    }

    // Clear all filters
    const clearFilters = () => {
        if (typeof window !== 'undefined') {
            haptics.tap()
        }
        clearAdvancedFilters()
    }

    const toggleDistrict = (district: string) => {
        const newDistricts = filters.districts.includes(district)
            ? filters.districts.filter(d => d !== district)
            : [...filters.districts, district]
        updateFilters({ districts: newDistricts })
    }

    const toggleAlertLevel = (level: Status) => {
        const newLevels = filters.alertLevels.includes(level)
            ? filters.alertLevels.filter(l => l !== level)
            : [...filters.alertLevels, level]
        updateFilters({ alertLevels: newLevels })
    }

    return (
        <Dialog open={isOpen} onOpenChange={setIsOpen}>
            <DialogTrigger asChild>
                <Button
                    variant="outline"
                    size="sm"
                    className={cn(
                        "relative theme-transition-colors",
                        hasActiveAdvancedFilters && "border-primary bg-primary/5",
                        className
                    )}
                >
                    <FilterIcon size="sm" />
                    <span className="hidden sm:inline sm:ml-2">Filter</span>
                    {hasActiveAdvancedFilters && (
                        <Badge className="absolute -top-2 -right-2 h-5 w-5 p-0 text-xs">
                            {activeAdvancedFilterCount}
                        </Badge>
                    )}
                </Button>
            </DialogTrigger>

            <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col theme-transition-colors">
                <DialogHeader className="flex-shrink-0">
                    <DialogTitle className="flex items-center gap-2">
                        <FilterIcon size="md" />
                        Advanced Filters
                    </DialogTitle>
                </DialogHeader>

                <div className="flex-1 overflow-y-auto space-y-6 pr-1">
                    {/* Search */}
                    {/* <div className="space-y-2">
            <label className="text-sm font-medium">Search Stations</label>
            <div className="relative">
              <SearchIcon size="sm" className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search by station name or district..."
                value={filters.search}
                onChange={(e) => updateFilters({ search: e.target.value })}
                className="pl-10"
              />
            </div>
          </div> */}

                    <Separator />

                    {/* Districts */}
                    <div className="space-y-3">
                        <label className="text-sm font-medium flex items-center gap-2">
                            <LocationIcon size="sm" />
                            Districts ({filters.districts.length} selected)
                        </label>
                        <div className="flex flex-wrap gap-2">
                            {availableDistricts.map(district => (
                                <Button
                                    key={district}
                                    variant={filters.districts.includes(district) ? "default" : "outline"}
                                    size="sm"
                                    onClick={() => toggleDistrict(district)}
                                    className="theme-transition-colors"
                                >
                                    {district}
                                </Button>
                            ))}
                        </div>
                    </div>

                    <Separator />

                    {/* Alert Levels */}
                    <div className="space-y-3">
                        <label className="text-sm font-medium flex items-center gap-2">
                            <WaterIcon size="sm" />
                            Alert Levels ({filters.alertLevels.length} selected)
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                            {STATUS_ORDER.map((status) => (
                                <Button
                                    key={status}
                                    variant={filters.alertLevels.includes(status) ? "default" : "outline"}
                                    size="sm"
                                    onClick={() => toggleAlertLevel(status)}
                                    className="justify-start theme-transition-colors"
                                >
                                    <div className="flex items-center gap-2 w-full">
                                        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${STATUS_DOT[status]}`} aria-hidden="true" />
                                        <span>{STATUS_LABEL[status]}</span>
                                        <Badge variant="secondary" className="ml-auto">
                                            {counts[status]}
                                        </Badge>
                                    </div>
                                </Button>
                            ))}
                        </div>
                    </div>

                    <Separator />

                    {/* Sorting */}
                    <div className="space-y-3">
                        <label className="text-sm font-medium">Sort & Order</label>
                        <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <label className="text-xs text-muted-foreground">Sort by</label>
                                <Select value={filters.sortBy} onValueChange={(value) => updateFilters({ sortBy: value as FilterOptions['sortBy'] })}>
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="name">Station Name</SelectItem>
                                        <SelectItem value="waterLevel">Water Level</SelectItem>
                                        <SelectItem value="lastUpdated">Last Updated</SelectItem>
                                        <SelectItem value="district">District</SelectItem>
                                        <SelectItem value="nearest">Nearest to Me</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="space-y-2">
                                <label className="text-xs text-muted-foreground">Order</label>
                                <Select value={filters.sortOrder} onValueChange={(value) => updateFilters({ sortOrder: value as FilterOptions['sortOrder'] })}>
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="asc">Ascending</SelectItem>
                                        <SelectItem value="desc">Descending</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>
                    </div>

                    <Separator />

                    {/* Toggle Filters */}
                    <div className="space-y-4">
                        <label className="text-sm font-medium">Filter Options</label>

                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <CameraIcon size="sm" />
                                <span>Stations with cameras only</span>
                            </div>
                            <Switch
                                checked={filters.showCameraOnly}
                                onCheckedChange={(checked) => updateFilters({ showCameraOnly: checked })}
                            />
                        </div>

                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <TimeIcon size="sm" />
                                <span>Include offline stations</span>
                            </div>
                            <Switch
                                checked={filters.showOfflineStations}
                                onCheckedChange={(checked) => updateFilters({ showOfflineStations: checked })}
                            />
                        </div>
                    </div>

                    <Separator />

                    {/* Water Level Range */}
                    <div className="space-y-3 pb-4">
                        <label className="text-sm font-medium">Water Level Range (meters)</label>
                        <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <label className="text-xs text-muted-foreground">Minimum</label>
                                <Input
                                    type="number"
                                    step="0.1"
                                    placeholder="0.0"
                                    value={filters.waterLevelRange.min?.toString() || ''}
                                    onChange={(e) => {
                                        const value = e.target.value ? parseFloat(e.target.value) : null
                                        updateFilters({
                                            waterLevelRange: { ...filters.waterLevelRange, min: value }
                                        })
                                    }}
                                />
                            </div>
                            <div className="space-y-2">
                                <label className="text-xs text-muted-foreground">Maximum</label>
                                <Input
                                    type="number"
                                    step="0.1"
                                    placeholder="10.0"
                                    value={filters.waterLevelRange.max?.toString() || ''}
                                    onChange={(e) => {
                                        const value = e.target.value ? parseFloat(e.target.value) : null
                                        updateFilters({
                                            waterLevelRange: { ...filters.waterLevelRange, max: value }
                                        })
                                    }}
                                />
                            </div>
                        </div>
                    </div>
                </div>

                {/* Sticky Footer */}
                <div className="flex-shrink-0 border-t bg-background/95 backdrop-blur-sm p-4 -mx-6 -mb-6 mt-4">
                    <div className="flex justify-between items-center">
                        <Button
                            variant="outline"
                            onClick={clearFilters}
                            className="theme-transition-colors"
                        >
                            <CloseIcon size="sm" className="mr-2" />
                            Reset
                        </Button>
                        <span className="text-sm text-muted-foreground">
                            {resultCount} results
                        </span>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}