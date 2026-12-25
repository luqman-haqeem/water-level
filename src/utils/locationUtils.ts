/**
 * Location utilities for distance calculation and geolocation
 */

import type { Coordinates } from "../../convex/lib/distance";

export { calculateDistance, type Coordinates } from "../../convex/lib/distance";

export interface LocationState {
    isLoading: boolean;
    isSupported: boolean;
    isPermissionGranted: boolean;
    coordinates: Coordinates | null;
    error: string | null;
}

/**
 * Request user's current location
 */
export function getCurrentPosition(): Promise<GeolocationPosition> {
    return new Promise((resolve, reject) => {
        if (!navigator.geolocation) {
            reject(new Error('Geolocation is not supported by this browser'));
            return;
        }

        navigator.geolocation.getCurrentPosition(
            resolve,
            reject,
            {
                enableHighAccuracy: true,
                timeout: 10000,
                maximumAge: 300000 // 5 minutes cache
            }
        );
    });
}

/**
 * Check if geolocation is supported
 */
export function isGeolocationSupported(): boolean {
    return 'geolocation' in navigator;
}

/**
 * Request geolocation permission
 */
export async function requestLocationPermission(): Promise<PermissionState> {
    if (!('permissions' in navigator)) {
        // Fallback for browsers without permission API
        try {
            await getCurrentPosition();
            return 'granted';
        } catch {
            return 'denied';
        }
    }

    try {
        const permission = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
        return permission.state;
    } catch {
        // Fallback if permission query fails
        try {
            await getCurrentPosition();
            return 'granted';
        } catch {
            return 'denied';
        }
    }
}

/**
 * Read the geolocation permission state without ever showing a prompt.
 * Returns 'prompt' when the Permissions API is unavailable.
 */
export async function getLocationPermissionState(): Promise<PermissionState> {
    if (!('permissions' in navigator)) return 'prompt';

    try {
        const permission = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
        return permission.state;
    } catch {
        return 'prompt';
    }
}

/**
 * Format distance for display
 */
export function formatDistance(distance: number): string {
    if (distance < 1) {
        return `${Math.round(distance * 1000)}m`;
    }
    return `${distance}km`;
}

