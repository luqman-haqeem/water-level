/// <reference types="vite/client" />

interface ImportMetaEnv {
    readonly VITE_POSTHOG_KEY: string;
    readonly VITE_POSTHOG_HOST: string;
    readonly VITE_SITE_URL?: string;
    readonly VITE_SNAPSHOT_BASE_URL?: string;
    /** wl-heights. Unset: Notify Heights are not offered. */
    readonly VITE_HEIGHTS_BASE_URL?: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}
