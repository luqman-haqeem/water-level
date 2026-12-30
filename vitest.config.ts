import { defaultExclude, defineConfig } from "vitest/config";
import path from "path";

// Four projects: the existing app/Convex suite in jsdom, two Worker suites which run
// inside workerd (workers/vitest.config.ts, and vitest.heights.config.ts for wl-heights),
// and the Worker's plain-Node suite. `npm run test` runs them all, so CI needs no change. The app project pins `include` explicitly — the default glob
// would otherwise sweep up workers/**, which cannot run in jsdom.
export default defineConfig({
    test: {
        projects: [
            {
                test: {
                    name: "app",
                    environment: "jsdom",
                    globals: true,
                    setupFiles: ["./src/test/setup.ts"],
                    include: [
                        "src/**/*.{test,spec}.{ts,tsx}",
                        "convex/**/*.{test,spec}.{ts,tsx}",
                        "netlify/**/*.{test,spec}.{ts,tsx}",
                        "scripts/**/*.{test,spec}.{ts,tsx}",
                    ],
                    // Keep vitest's defaults and skip nested git worktrees under .claude/.
                    exclude: [...defaultExclude, "**/.claude/**"],
                },
                resolve: {
                    alias: { "@": path.resolve(__dirname, "./src") },
                },
            },
            "./workers/vitest.config.ts",
            "./workers/vitest.heights.config.ts",
            // The Publish Cycle and the other workerd-free Worker modules, in plain Node
            // with in-memory ports: fast, and proof they need no Cloudflare runtime.
            {
                test: {
                    name: "workers-node",
                    environment: "node",
                    include: ["workers/src/**/*.node.test.ts"],
                },
            },
        ],
    },
});
