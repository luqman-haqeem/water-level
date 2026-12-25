/** The one service worker, for offline use and Notifications. Built by vite.config.ts. */
export const SERVICE_WORKER = { file: "sw.js", scope: "/" };

/**
 * Register the service worker, unless it is already there.
 *
 * OneSignal registers the same worker once Notifications are allowed, but under its own
 * URL (sw.js?appId=...&sdkVersion=...). Registering plain sw.js again would replace that
 * one on every start, so any sw.js counts as registered. The browser checks it for
 * updates by itself on each page load.
 */
export async function registerServiceWorker(
    container: ServiceWorkerContainer | undefined = navigator.serviceWorker
): Promise<void> {
    if (!container) return;
    const path = `/${SERVICE_WORKER.file}`;
    try {
        const registration = await container.getRegistration(SERVICE_WORKER.scope);
        // The newest one: a waiting OneSignalSDKWorker.js would take over from sw.js later.
        const newest = registration?.installing ?? registration?.waiting ?? registration?.active;
        if (newest && new URL(newest.scriptURL).pathname === path) return;
        await container.register(path, { scope: SERVICE_WORKER.scope });
    } catch (error) {
        console.warn("[registerServiceWorker] Service worker not registered:", error);
    }
}
