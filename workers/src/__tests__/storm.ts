import { runPublishCycle, type CycleConfig } from "../publishCycle";
import type { StoredHeight } from "../heightStore";
import { memoryHeights, memorySnapshot, memoryState, routedFetch, type JpsWorld } from "./memoryPorts";

/**
 * A simulated storm: Readings go in through JPS, whole Publish Cycles run, and tests ask
 * what a device received.
 */

export const START = Date.parse("2026-09-05T00:00:00.000Z");
export const MIN = 60_000;
export const HOUR = 60;
export const PRIMARY: CycleConfig = {
    jpsBaseUrl: "https://jps.test/api", siteUrl: "https://site.test",
    oneSignal: { appId: "app", restApiKey: "key" }, publisher: "primary",
};

// Every test Station has Warning at 7 m and Danger at 7.5 m unless it says otherwise.
export const LOW = 5;
export const WARNING = 7.2;
export const DANGER = 8;
const jpsStatus = (level: number) => (level >= 7.5 ? 3 : level >= 7 ? 2 : level >= 6.5 ? 1 : 0);

export const jpsTime = (ms: number) => {
    const d = new Date(ms + 8 * HOUR * MIN);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00`;
};

type Filter = { operator: "OR" } | { field: "tag"; key: string; relation: "exists" | "not_exists" | ">"; value?: string };
export interface Message { filters?: Filter[]; include_subscription_ids?: string[]; headings: { en: string }; contents: { en: string }; url: string }

/** A Station a device watches, with the minute it subscribed, or just the id for a tag from before #139. */
type Watch = number | { id: number; since: number };
const watchOf = (w: Watch) => (typeof w === "number" ? { id: w, since: -Infinity } : w);

/** OneSignal's documented semantics: filters are ANDed, and an OR starts a new branch. */
function reaches(message: Message, watching: Watch[]): boolean {
    const sentAt = Number(new URL(message.url).searchParams.get("sent"));
    const tags = new Map(
        watching.map(watchOf)
            .map(({ id, since }) => ({ id, at: START + since * MIN }))
            .filter(({ at }) => at <= sentAt)
            .map(({ id, at }) => [`station_${id}`, Number.isFinite(at) ? String(at / 1000) : "true"])
    );
    if (!message.filters) return false;
    let branch = true;
    for (const f of message.filters ?? []) {
        if ("operator" in f) {
            if (branch) return true;
            branch = true;
        } else {
            const value = tags.get(f.key);
            branch &&= f.relation === ">" ? Number(value) > Number(f.value) : (value !== undefined) === (f.relation === "exists");
        }
    }
    return branch;
}

/** Kilometres north of a fixed point, as JPS index coordinates. */
const north = (km: number) => ({ latitude: String(3 + km / 111.195), longitude: "101.5" });

/** Stations by id, each with its place in km along a line; null for one without coordinates. */
export function storm(places: Record<number, number | null>) {
    let clock = START;
    const world: JpsWorld = {
        index: Object.entries(places).flatMap(([id, km]) => (km === null ? [] : [{ stationId: Number(id), ...north(km) }])),
    };
    const snapshot = memorySnapshot();
    const state = memoryState(() => clock);
    const heights = memoryHeights();
    const jps = routedFetch(world);
    const stations = new Map<number, Record<string, unknown>>();
    const accepted: Message[] = [];

    async function cycle() {
        const before = jps.oneSignalCalls().length;
        const result = await runPublishCycle({
            snapshot: snapshot.store, state: state.store, heights: heights.store, fetch: jps.fetch, config: s.config,
            now: () => clock, retry: { sleep: async () => {} },
        });
        if (!world.oneSignal) {
            accepted.push(...jps.oneSignalCalls().slice(before).map((c) => JSON.parse(c.init!.body as string) as Message));
        }
        return result;
    }

    const s = {
        world, snapshot, state, heights, config: PRIMARY,
        /**
         * Runs a cycle at `minute`, after the given Stations report new heights. On the
         * first one the rest report LOW: JPS lists every Station from the start, and
         * coordinates are fetched only once a day.
         */
        async at(minute: number, levels: Record<number, number | Record<string, unknown>> = {}) {
            clock = START + minute * MIN;
            const unlisted = Object.keys(places).filter((id) => !stations.has(Number(id)));
            const reports: typeof levels = { ...Object.fromEntries(unlisted.map((id) => [id, LOW])), ...levels };
            for (const [key, value] of Object.entries(reports)) {
                const id = Number(key);
                const over = typeof value === "number" ? { waterLevel: value } : value;
                const waterLevel = (over.waterLevel as number) ?? LOW;
                stations.set(id, {
                    id, stationId: key, stationName: `S${id}`, stationCode: "X", referenceName: "X", districtName: "D1",
                    wlth_normal: 5, wlth_alert: 6.5, wlth_warning: 7, wlth_danger: 7.5, stationStatus: 1,
                    latitude: "", longitude: "", waterlevelStatus: jpsStatus(waterLevel),
                    lastUpdate: jpsTime(clock), ...over, waterLevel,
                });
            }
            const stamp = jpsTime(clock);
            world.summary = [{ districtId: 1, district: "D1", normal: 1, alert: 0, warning: 0, danger: 0, lastUpdated: stamp, allLastUpdated: stamp }];
            world.districts = { 1: { stations: [...stations.values()] } };
            return await cycle();
        },
        /** JPS has nothing new: the cycle only retries. */
        async quiet(minute: number) {
            clock = START + minute * MIN;
            return await cycle();
        },
        /** The same heights every 15 minutes, from one minute to another inclusive. */
        async hold(from: number, to: number, levels: Record<number, number>) {
            for (let m = from; m <= to; m += 15) await s.at(m, levels);
        },
        /** Titles received, in order, by a device watching exactly these Stations. */
        inbox: (...watching: Watch[]) => accepted.filter((m) => reaches(m, watching)).map((m) => m.headings.en),
        messages: accepted,
        /** Someone picks this height for a Station, now, with the river below it. */
        choose(id: number, height: number, over: Partial<StoredHeight> = {}) {
            heights.rows.push({
                keyHash: `k${heights.rows.length}`, stationId: String(id), deviceId: "me", height,
                armed: true, armedAt: clock, ...over,
            });
        },
        /** Titles of the Notify Height messages a device received, in order. */
        heightInbox: (deviceId = "me") =>
            accepted.filter((m) => m.include_subscription_ids?.includes(deviceId)).map((m) => m.headings.en),
    };
    return s;
}
