// The push half of the service worker. The generated sw.js (vite.config.ts) loads this
// file, so one worker does both offline use and Notifications (#157).
try {
    importScripts("https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js");
} catch (error) {
    console.warn("[sw-push] OneSignal could not be loaded:", error);
    // A worker installed without OneSignal never shows a Notification. Refusing to install
    // makes the browser keep the worker it has. So refuse if the device is subscribed, or
    // if the OneSignal SDK is registering this (as sw.js?appId=...), because the SDK would
    // take it for a working one. Otherwise install, for offline use.
    const registeredByOneSignal = new URLSearchParams(self.location.search).has("appId");
    const refuseIfNeeded = async () => {
        const subscription = await self.registration.pushManager?.getSubscription();
        if (registeredByOneSignal || subscription) throw error;
    };
    self.addEventListener("install", (event) => event.waitUntil(refuseIfNeeded()));
}
