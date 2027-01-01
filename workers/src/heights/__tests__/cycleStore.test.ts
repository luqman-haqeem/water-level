import { applyD1Migrations, env as testEnv, type D1Migration } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { d1Database } from "../../bindings";
import { heightStore } from "../../heightStore";
import { saveHeight } from "../store";
import type { HeightsEnv } from "../index";

/** The Publish Cycle's SQL against the rows the API saves, on the real schema. */

const env = testEnv as unknown as HeightsEnv & { MIGRATIONS: D1Migration[] };
const store = heightStore(d1Database(env.HEIGHTS));
const save = (height: number, armed = true, now = 1000) =>
    saveHeight(env.HEIGHTS, { keyHash: "k", stationId: "1", deviceId: "d", height, armed, now });

beforeEach(async () => {
    await applyD1Migrations(env.HEIGHTS, env.MIGRATIONS);
    await env.HEIGHTS.exec("DELETE FROM notify_heights");
});

it("reads what the API saved", async () => {
    await save(2.6);
    expect(await store.list()).toEqual([{
        keyHash: "k", stationId: "1", deviceId: "d", height: 2.6, armed: true, armedAt: 1000,
        belowSince: undefined, resumedAt: undefined, notifiedAt: undefined,
    }]);
    await save(2.7, false, 2000);
    expect(await store.list()).toMatchObject([{ height: 2.7, armed: false, armedAt: undefined }]);
});

it("keeps the cycle's progress when the same height is saved again, and drops it for a new one", async () => {
    await save(2.6);
    const [row] = await store.list();
    const progress = { armed: false, armedAt: 1000, belowSince: 5, resumedAt: 6, notifiedAt: 7 };
    await store.save([{ ...row, ...progress }]);
    // So the app can say that the river has to drop first.
    expect(await save(2.6, true, 3000)).toEqual({ armed: false });
    expect(await store.list()).toMatchObject([progress]);

    await save(2.7, true, 3000);
    expect(await store.list()).toMatchObject([{ armed: true, armedAt: 3000, belowSince: undefined, resumedAt: undefined, notifiedAt: undefined }]);
});

it("does not touch a height that was changed or removed during the cycle", async () => {
    await save(2.6);
    const [row] = await store.list();
    await save(2.7);
    await store.save([{ ...row, armed: false }]);
    expect(await store.list()).toMatchObject([{ height: 2.7, armed: true }]);

    await env.HEIGHTS.exec("DELETE FROM notify_heights");
    await store.save([{ ...row, armed: false }]);
    expect(await store.list()).toEqual([]);
    await store.save([]);
});
