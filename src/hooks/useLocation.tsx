import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import {
    LocationState,
    Coordinates,
    getCurrentPosition,
    isGeolocationSupported,
    requestLocationPermission
} from '@/utils/locationUtils';
import { track } from '@/lib/analytics';

function useLocationState() {
    const [locationState, setLocationState] = useState<LocationState>({
        isLoading: false,
        isSupported: false,
        isPermissionGranted: false,
        coordinates: null,
        error: null
    });

    // Check geolocation support on mount
    useEffect(() => {
        setLocationState(prev => ({
            ...prev,
            isSupported: isGeolocationSupported()
        }));
    }, []);

    const requestLocation = useCallback(async () => {
        if (!isGeolocationSupported()) {
            track('location_denied', { reason: 'unsupported' });
            setLocationState(prev => ({
                ...prev,
                error: 'Geolocation is not supported by this browser',
                coordinates: null // Don't use fallback coordinates
            }));
            return;
        }

        setLocationState(prev => ({
            ...prev,
            isLoading: true,
            error: null
        }));

        try {
            // Check permission first
            const permissionState = await requestLocationPermission();

            if (permissionState === 'denied') {
                track('location_denied', { reason: 'permission' });
                setLocationState(prev => ({
                    ...prev,
                    isLoading: false,
                    isPermissionGranted: false,
                    error: 'Location permission denied',
                    coordinates: null // Don't use fallback coordinates
                }));
                return;
            }

            // Get current position
            const position = await getCurrentPosition();
            const coordinates: Coordinates = {
                latitude: position.coords.latitude,
                longitude: position.coords.longitude
            };

            track('location_granted', {});
            setLocationState({
                isLoading: false,
                isSupported: true,
                isPermissionGranted: true,
                coordinates,
                error: null
            });

        } catch (error) {
            // GeolocationPositionError.PERMISSION_DENIED === 1 (prompt refused)
            if ((error as GeolocationPositionError | undefined)?.code === 1) {
                track('location_denied', { reason: 'permission' });
            }
            console.warn('Failed to get location:', error);
            setLocationState(prev => ({
                ...prev,
                isLoading: false,
                error: error instanceof Error ? error.message : 'Failed to get location',
                coordinates: null // Don't use fallback coordinates
            }));
        }
    }, []);

    const clearLocation = useCallback(() => {
        setLocationState({
            isLoading: false,
            isSupported: isGeolocationSupported(),
            isPermissionGranted: false,
            coordinates: null,
            error: null
        });
    }, []);

    return {
        ...locationState,
        requestLocation,
        clearLocation,
        hasLocation: !!locationState.coordinates
    };
}

const LocationContext = createContext<ReturnType<typeof useLocationState> | undefined>(undefined);

/** Holds the one position every `useLocation` reads, so it outlives the page that asked for it. */
export function LocationProvider({ children }: { children: ReactNode }) {
    return <LocationContext.Provider value={useLocationState()}>{children}</LocationContext.Provider>;
}

/** The shared position. Reading it never prompts; only `requestLocation` can. */
export function useLocation() {
    const context = useContext(LocationContext);
    if (context === undefined) {
        throw new Error('useLocation must be used within a LocationProvider');
    }
    return context;
}
