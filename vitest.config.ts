import { defaultExclude, defineConfig } from "vitest/config";
import path from "path";

// Three projects: the existing app/Convex suite in jsdom, the Worker suite which
// runs inside workerd (see workers/vitest.config.ts), and the Worker's plain-Node
// suite. `npm run test` runs all three, so CI needs no change. The app project pins `include` explicitly — the default glob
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
