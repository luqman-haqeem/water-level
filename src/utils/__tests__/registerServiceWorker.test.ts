import { registerServiceWorker } from "@/utils/registerServiceWorker";

const worker = (path: string) => ({ scriptURL: `https://riverlevel.test${path}` });

/** A browser whose registration at "/" holds the given workers. */
function browserWith(registration?: Record<string, { scriptURL: string }>) {
    return {
        getRegistration: vi.fn(async () => registration),
        register: vi.fn(async () => ({})),
    };
}

const run = (browser: ReturnType<typeof browserWith>) =>
    registerServiceWorker(browser as unknown as ServiceWorkerContainer);

describe("registerServiceWorker (#157)", () => {
    it("registers the worker on a first visit", async () => {
        const browser = browserWith();
        await run(browser);
        expect(browser.register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
    });

    it("leaves the worker alone once OneSignal has registered it under its own URL", async () => {
        const browser = browserWith({ active: worker("/sw.js?appId=abc&sdkVersion=160902") });
        await run(browser);
        expect(browser.register).not.toHaveBeenCalled();
    });

    it("replaces the old OneSignal worker", async () => {
        const browser = browserWith({ active: worker("/OneSignalSDKWorker.js?appId=abc") });
        await run(browser);
        expect(browser.register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
    });

    it("replaces the old OneSignal worker when it is waiting to take over", async () => {
        const browser = browserWith({
            active: worker("/sw.js"),
            waiting: worker("/OneSignalSDKWorker.js?appId=abc"),
        });
        await run(browser);
        expect(browser.register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
    });

    it("doesn't throw when the browser refuses", async () => {
        const browser = browserWith();
        browser.register.mockRejectedValue(new Error("blocked"));
        vi.spyOn(console, "warn").mockImplementation(() => {});
        await expect(run(browser)).resolves.toBeUndefined();
    });
});
