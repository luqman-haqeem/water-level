import { createContext, useContext, ReactNode, useState, useEffect } from 'react';
import { STATUS_ORDER, type StationListCriteria } from '@/lib/stationListQuery';
import { statusLevel, type Status } from '../../convex/lib/stationRules';

/** The filters a person has chosen: exactly what the Station list query takes. */
export type FilterOptions = StationListCriteria

// Default filter state
const DEFAULT_FILTERS: FilterOptions = {
    districts: [],
    statuses: [],
    sortBy: 'nearest',
    sortOrder: 'asc',
    showCameraOnly: false,
    showOfflineStations: false,
    waterLevelRange: { min: null, max: null }
}

interface FilterContextType {
    advancedFilters: FilterOptions;
    setAdvancedFilters: (filters: FilterOptions) => void;
    updateAdvancedFilters: (filters: Partial<FilterOptions>) => void;
    clearAdvancedFilters: () => void;
    hasActiveAdvancedFilters: boolean;
    /** How many filters differ from the defaults. */
    activeAdvancedFilterCount: number;
}

const FilterContext = createContext<FilterContextType | undefined>(undefined);

/** What may be found under the storage key: today's fields, plus `alertLevels`, the old name for `statuses`. */
type SavedFilters = Partial<Record<keyof FilterOptions | 'alertLevels', unknown>>

/**
 * Reads filters saved by any earlier version. Before #116 Statuses were saved as "-1".."3",
 * and the range minimum defaulted to 0, which hid Stations with no Reading. That default
 * was saved for every visitor, so a saved 0 is read as no minimum. Before #122 `statuses`
 * was saved as `alertLevels`; that is read when `statuses` is absent and never written back.
 */
const restoreFilters = (saved: SavedFilters | null): FilterOptions => {
    const { alertLevels: legacyStatuses, ...current } = saved ?? {};
    const range = current.waterLevelRange as Partial<FilterOptions['waterLevelRange']> | null | undefined;
    const savedStatuses = current.statuses !== undefined ? current.statuses : legacyStatuses;
    const statuses: unknown[] = Array.isArray(savedStatuses) ? savedStatuses : [];
    return {
        ...DEFAULT_FILTERS,
        ...(current as Partial<FilterOptions>),
        districts: Array.isArray(current.districts) ? current.districts : [],
        statuses: statuses
            .map((entry) => STATUS_ORDER.find((status) => entry === status || entry === String(statusLevel(status))))
            .filter((status): status is Status => status !== undefined),
        waterLevelRange: { min: range?.min || null, max: range?.max ?? null },
    };
};

// Helper function to load filters from localStorage
const loadFiltersFromStorage = (): FilterOptions => {
    if (typeof window === 'undefined') return DEFAULT_FILTERS;

    try {
        const stored = localStorage.getItem('water-level-advanced-filters');
        if (stored) {
            return restoreFilters(JSON.parse(stored));
        }
    } catch (error) {
        console.warn('Failed to load filters from localStorage:', error);
    }

    return DEFAULT_FILTERS;
};

// Helper function to save filters to localStorage
const saveFiltersToStorage = (filters: FilterOptions) => {
    if (typeof window === 'undefined') return;

    try {
        localStorage.setItem('water-level-advanced-filters', JSON.stringify(filters));
    } catch (error) {
        console.warn('Failed to save filters to localStorage:', error);
    }
};

const countActiveFilters = (filters: FilterOptions): number =>
    [
        filters.districts.length > 0,
        filters.statuses.length > 0,
        filters.showCameraOnly,
        filters.showOfflineStations,
        filters.waterLevelRange.min !== null || filters.waterLevelRange.max !== null,
        filters.sortBy !== DEFAULT_FILTERS.sortBy,
        filters.sortOrder !== DEFAULT_FILTERS.sortOrder,
    ].filter(Boolean).length;

export function FilterProvider({ children }: { children: ReactNode }) {
    // Loaded before the first render: loading in an effect would let the save below
    // overwrite the saved filters with the defaults first.
    const [advancedFilters, setAdvancedFiltersState] = useState<FilterOptions>(loadFiltersFromStorage);

    // Save filters to localStorage whenever they change
    useEffect(() => {
        if (typeof window !== 'undefined') {
            saveFiltersToStorage(advancedFilters);
        }
    }, [advancedFilters]);

    const setAdvancedFilters = (filters: FilterOptions) => {
        setAdvancedFiltersState(filters);
    };

    const updateAdvancedFilters = (newFilters: Partial<FilterOptions>) => {
        setAdvancedFiltersState(prev => ({ ...prev, ...newFilters }));
    };

    const clearAdvancedFilters = () => {
        setAdvancedFiltersState(DEFAULT_FILTERS);
    };

    const activeAdvancedFilterCount = countActiveFilters(advancedFilters);

    return (
        <FilterContext.Provider value={{
            advancedFilters,
            setAdvancedFilters,
            updateAdvancedFilters,
            clearAdvancedFilters,
            hasActiveAdvancedFilters: activeAdvancedFilterCount > 0,
            activeAdvancedFilterCount
        }}>
            {children}
        </FilterContext.Provider>
    );
}

export function useFilter() {
    const context = useContext(FilterContext);
    if (context === undefined) {
        throw new Error('useFilter must be used within a FilterProvider');
    }
    return context;
}

export { DEFAULT_FILTERS };
