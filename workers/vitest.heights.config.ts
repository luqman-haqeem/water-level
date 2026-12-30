import path from "node:path";
import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// wl-heights in workerd, with its own config: its D1, R2 and rate limit bindings are not
// wl-sync's. The real migrations are applied, so the tests cover the schema too.
export default defineConfig({
    plugins: [
        cloudflareTest(async () => ({
            wrangler: { configPath: "./wrangler.heights.toml" },
            miniflare: {
                bindings: { MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations/heights")) },
            },
        })),
    ],
    test: {
        name: "workers-heights",
        include: ["src/heights/**/*.test.ts"],
    },
});
