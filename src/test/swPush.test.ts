import { readFileSync } from "node:fs";

/** Start public/sw-push.js as the worker at `url`, and return whether it would install. */
async function startWorker(
    url: string,
    importScripts: (src: string) => void,
    subscription: object | null = null
) {
    const installSteps: Promise<unknown>[] = [];
    const self = {
        location: new URL(url, "https://riverlevel.test"),
        registration: { pushManager: { getSubscription: async () => subscription } },
        addEventListener: (type: string, listener: (event: unknown) => void) => {
            if (type === "install") {
                listener({ waitUntil: (step: Promise<unknown>) => installSteps.push(step) });
            }
        },
    };
    new Function("self", "importScripts", readFileSync("public/sw-push.js", "utf8"))(self, importScripts);
    return Promise.all(installSteps).then(
        () => "installed",
        () => "rejected"
    );
}

const unreachable = () => {
    throw new Error("NetworkError");
};

describe("the push half of the service worker (#157)", () => {
    beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));

    it.each(["/sw.js", "/sw.js?appId=abc&sdkVersion=160902"])("loads OneSignal at %s", async (url) => {
        const importScripts = vi.fn();
        expect(await startWorker(url, importScripts)).toBe("installed");
        expect(importScripts).toHaveBeenCalledWith(
            "https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js"
        );
    });

    it("still installs for offline use when OneSignal can't be reached", async () => {
        expect(await startWorker("/sw.js", unreachable)).toBe("installed");
    });

    it("doesn't replace the old OneSignal worker on a subscribed device when OneSignal can't be reached", async () => {
        expect(await startWorker("/sw.js", unreachable, {})).toBe("rejected");
    });

    it("doesn't replace a worker that shows Notifications with one that can't", async () => {
        expect(await startWorker("/sw.js?appId=abc&sdkVersion=160902", unreachable)).toBe("rejected");
    });
});
