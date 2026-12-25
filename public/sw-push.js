// The push half of the service worker. The generated sw.js (vite.config.ts) loads this
// file, so one worker does both offline use and Notifications (#157).
try {
    importScripts("https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js");
} catch (error) {
    console.warn("[sw-push] OneSignal could not be loaded:", error);
    // The OneSignal SDK registers this worker as sw.js?appId=...; the app registers plain
    // sw.js. A worker installed without OneSignal never shows a Notification, so refuse to
    // install under the SDK's URL: the browser keeps the worker it has, and the SDK tries
    // again on the next start. Plain sw.js still installs, for offline use.
    if (new URLSearchParams(self.location.search).has("appId")) {
        self.addEventListener("install", (event) => event.waitUntil(Promise.reject(error)));
    }
}
