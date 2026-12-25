import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { runPublishCycle, type CycleConfig } from "../publishCycle";
import { RISES_KEY } from "../rises";
import { memorySnapshot, memoryState, routedFetch, type JpsWorld } from "./memoryPorts";

/**
 * Who is sent what, and when (#139, ADR-0004), seen from the outside: Readings go in
 * through JPS, and each test asks what a device watching some Stations received. The
 * filters are evaluated the way OneSignal documents them, so tests do not care how a
 * request is phrased.
 */

const START = Date.parse("2026-09-05T00:00:00.000Z");
const MIN = 60_000;
const HOUR = 60;
const PRIMARY: CycleConfig = {
    jpsBaseUrl: "https://jps.test/api", siteUrl: "https://site.test",
    oneSignal: { appId: "app", restApiKey: "key" }, publisher: "primary",
};

// Every test Station has Warning at 7 m and Danger at 7.5 m unless it says otherwise.
const LOW = 5;
const WARNING = 7.2;
const DANGER = 8;
const jpsStatus = (level: number) => (level >= 7.5 ? 3 : level >= 7 ? 2 : level >= 6.5 ? 1 : 0);

const jpsTime = (ms: number) => {
    const d = new Date(ms + 8 * HOUR * MIN);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00`;
};

type Filter = { operator: "OR" } | { field: "tag"; key: string; relation: "exists" | "not_exists" | ">"; value?: string };
interface Message { filters: Filter[]; headings: { en: string }; contents: { en: string }; url: string }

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
    let branch = true;
    for (const f of message.filters) {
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
function storm(places: Record<number, number | null>) {
    let clock = START;
    const world: JpsWorld = {
        index: Object.entries(places).flatMap(([id, km]) => (km === null ? [] : [{ stationId: Number(id), ...north(km) }])),
    };
    const snapshot = memorySnapshot();
    const state = memoryState(() => clock);
    const jps = routedFetch(world);
    const stations = new Map<number, Record<string, unknown>>();
    const accepted: Message[] = [];

    const s = {
        world, snapshot, state, config: PRIMARY,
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
            const before = jps.oneSignalCalls().length;
            const result = await runPublishCycle({
                snapshot: snapshot.store, state: state.store, fetch: jps.fetch, config: s.config,
                now: () => clock, retry: { sleep: async () => {} },
            });
            if (!world.oneSignal) {
                accepted.push(...jps.oneSignalCalls().slice(before).map((c) => JSON.parse(c.init!.body as string) as Message));
            }
            return result;
        },
        /** The same heights every 15 minutes, from one minute to another inclusive. */
        async hold(from: number, to: number, levels: Record<number, number>) {
            for (let m = from; m <= to; m += 15) await s.at(m, levels);
        },
        /** Titles received, in order, by a device watching exactly these Stations. */
        inbox: (...watching: Watch[]) => accepted.filter((m) => reaches(m, watching)).map((m) => m.headings.en),
        messages: accepted,
    };
    return s;
}

const ready = (id: number) => `River rising fast: S${id}`;
const act = (id: number) => `Danger: S${id}`;

/** Climbs 0.6 m in the hour up to `until`, ending at Warning. */
async function fastWarning(s: ReturnType<typeof storm>, id: number, until = 60) {
    await s.at(until - 60, { [id]: 6.4 });
    await s.at(until - 30, { [id]: 6.7 });
    await s.at(until, { [id]: 7 });
}

beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("one Rise", () => {
    it("sends one Notification while a Station flaps around Danger", async () => {
        const s = storm({ 101: 0 });
        for (let m = 0; m <= 5 * HOUR; m += 30) await s.at(m, { 101: m % 60 === 0 ? 7.6 : 7.4 });
        expect(s.inbox(101)).toEqual([act(101)]);
    });

    it("sends one Notification for 12 hours at Danger", async () => {
        const s = storm({ 101: 0 });
        await s.hold(0, 12 * HOUR, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
    });

    it("sends two when a fast Warning turns into Danger", async () => {
        const s = storm({ 101: 0 });
        await fastWarning(s, 101);
        await s.at(75, { 101: 7.3 });
        await s.at(90, { 101: 7.6 });
        await s.at(105, { 101: 7.8 });
        expect(s.inbox(101)).toEqual([ready(101), act(101)]);
    });

    it("sends nothing for a slow Warning", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: 6.6 });
        await s.at(30, { 101: 6.8 });
        await s.at(60, { 101: 7.09 }); // 0.49 m in an hour
        expect(s.inbox(101)).toEqual([]);
    });

    it("sends when a Station that has been at Warning starts climbing fast", async () => {
        const s = storm({ 101: 0 });
        await s.hold(0, 60, { 101: 7 });
        expect(s.inbox(101)).toEqual([]);
        const high = { waterlevelStatus: 2, wlth_danger: 9 };
        await s.at(90, { 101: { waterLevel: 7.2, ...high } });
        await s.at(120, { 101: { waterLevel: 7.5, ...high } }); // 0.5 m in an hour
        expect(s.inbox(101)).toEqual([ready(101)]);
    });

    it("sends no Warning message after a Danger one", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: DANGER });
        await s.at(30, { 101: 6.5 });
        await s.at(60, { 101: 6.6 });
        await s.at(90, { 101: 7.2 });
        expect(s.inbox(101)).toEqual([act(101)]);
    });
});

describe("a 1 m jump", () => {
    it("holds back the Warning message until the next Reading confirms it", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: 5.4 });
        await s.at(30, { 101: 5.9 });
        await s.at(45, { 101: 6 });
        await s.at(60, { 101: 7.1 });
        expect(s.inbox(101)).toEqual([]);
        await s.at(75, { 101: 7.2 });
        expect(s.inbox(101)).toEqual([ready(101)]);
    });

    it("does not hold back a Station that climbs 1 m at every Reading and was already at Warning", async () => {
        const s = storm({ 101: 0 });
        const high = (waterLevel: number) => ({ waterLevel, waterlevelStatus: waterLevel >= 7 ? 2 : 0, wlth_danger: 12 });
        await s.at(0, { 101: high(5.9) });
        await s.at(30, { 101: high(6) });
        await s.at(60, { 101: high(7.2) });
        expect(s.inbox(101)).toEqual([]);
        await s.at(75, { 101: high(8.4) });
        expect(s.inbox(101)).toEqual([ready(101)]);
    });

    it("never delays Danger", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: LOW });
        await s.at(15, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
    });
});

describe("when a Rise is over", () => {
    /** Danger, then below Warning until the given minute, then Danger again. */
    async function dangerAgainAfter(id: number, minutes: number) {
        const s = storm({ [id]: 0 });
        await s.at(0, { [id]: DANGER });
        await s.hold(15, 15 + minutes, { [id]: LOW });
        await s.at(30 + minutes, { [id]: DANGER });
        return s.inbox(id).length;
    }

    it("ends after 6 hours below Warning", async () => {
        expect(await dangerAgainAfter(101, 5 * HOUR + 45)).toBe(1);
        expect(await dangerAgainAfter(101, 6 * HOUR)).toBe(2);
    });

    it("ends after 24 hours at a Tidal Station", async () => {
        expect(await dangerAgainAfter(157, 12 * HOUR)).toBe(1);
        expect(await dangerAgainAfter(157, 24 * HOUR)).toBe(2);
    });

    it("starts the 6 hours again when the Station goes back above Warning", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: DANGER });
        await s.hold(15, 5 * HOUR, { 101: LOW });
        await s.at(5 * HOUR + 15, { 101: WARNING });
        await s.hold(5 * HOUR + 30, 10 * HOUR, { 101: LOW });
        await s.at(10 * HOUR + 15, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
    });

    it("does not count the time a Station was silent", async () => {
        const s = storm({ 101: 0, 201: 100 });
        await s.at(0, { 101: DANGER, 201: LOW });
        await s.at(15, { 101: LOW, 201: LOW });
        await s.hold(30, 8 * HOUR, { 201: LOW }); // 101 stops reporting
        await s.at(8 * HOUR + 15, { 101: LOW });
        await s.at(8 * HOUR + 30, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
    });

    it("does not count a silence that ends with a Reading arriving Stale", async () => {
        const s = storm({ 101: 0, 201: 100 });
        const late = (minute: number, waterLevel: number) => ({ waterLevel, lastUpdate: jpsTime(START + minute * MIN) });
        await s.at(0, { 101: DANGER });
        await s.at(15, { 101: LOW });
        await s.hold(30, 6 * HOUR + 15, { 201: LOW });
        await s.at(6 * HOUR + 31, { 101: late(5 * HOUR + 45, LOW) });
        await s.at(6 * HOUR + 32, { 101: late(6 * HOUR, LOW) });
        await s.at(6 * HOUR + 33, { 101: late(6 * HOUR + 15, LOW) });
        await s.at(6 * HOUR + 45, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
    });

    it("starts again after a Warning Reading that arrives Stale", async () => {
        const s = storm({ 101: 0 });
        const late = (minute: number, waterLevel: number) => ({ waterLevel, lastUpdate: jpsTime(START + minute * MIN) });
        await s.at(0, { 101: DANGER });
        await s.hold(15, 5 * HOUR, { 101: LOW });
        await s.at(6 * HOUR + 1, { 101: late(5 * HOUR + 15, WARNING) });
        await s.at(6 * HOUR + 16, { 101: late(5 * HOUR + 30, LOW) });
        await s.at(6 * HOUR + 17, { 101: late(6 * HOUR, LOW) });
        await s.at(6 * HOUR + 18, { 101: LOW });
        await s.at(6 * HOUR + 30, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
    });

    it("still ends for a Station that only reports hourly", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: DANGER });
        // Each hour counts for the 45 minutes its Reading was not Stale: 8 hours make 6.
        for (let h = 1; h <= 9; h++) await s.at(h * HOUR, { 101: LOW });
        await s.at(10 * HOUR, { 101: DANGER });
        expect(s.inbox(101)).toHaveLength(2);
    });

    it("does not count the same silence twice", async () => {
        const s = storm({ 101: 0, 201: 100 });
        await s.at(0, { 101: DANGER, 201: LOW });
        await s.at(15, { 101: LOW, 201: LOW });
        await s.at(135, { 101: LOW, 201: LOW }); // 2 h, of which 45 min count
        for (const m of [140, 145, 150]) await s.at(m, { 201: LOW }); // same Reading of 101
        // 45 min so far, so 5 h 15 min more ends it.
        await s.hold(150, 135 + 5 * HOUR + 15, { 101: LOW });
        await s.at(135 + 5 * HOUR + 30, { 101: DANGER });
        expect(s.inbox(101)).toHaveLength(2);
    });
});

describe("a second peak in a Rise that never ends", () => {
    it("sends Danger again 24 hours after the last one", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: DANGER });
        await s.hold(15, 23 * HOUR, { 101: WARNING });
        await s.at(23 * HOUR + 15, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
        await s.at(24 * HOUR, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101), act(101)]);
        // And then waits another 24 hours.
        await s.at(24 * HOUR + 15, { 101: WARNING });
        await s.at(24 * HOUR + 30, { 101: DANGER });
        expect(s.inbox(101)).toHaveLength(2);
    });

    it("sends again at a Tidal Station whose high tides keep reaching Warning", async () => {
        const s = storm({ 157: 0 });
        await s.at(0, { 157: DANGER });
        for (let tide = 1; tide <= 4; tide++) {
            await s.hold(tide * 12 * HOUR - 11 * HOUR, tide * 12 * HOUR - 15, { 157: LOW });
            await s.at(tide * 12 * HOUR, { 157: WARNING });
        }
        await s.at(48 * HOUR + 15, { 157: DANGER });
        expect(s.inbox(157)).toEqual([act(157), act(157)]);
    });

    it("never repeats while the Station stays at Danger", async () => {
        const s = storm({ 101: 0 });
        await s.hold(0, 50 * HOUR, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
    });
});

describe("Stations that never notify", () => {
    it.each([
        ["Offline", { waterLevel: DANGER, stationStatus: 0 }],
        ["Stale", { waterLevel: DANGER, lastUpdate: jpsTime(START - 46 * MIN) }],
        ["without a usable Reading time (#100)", { waterLevel: DANGER, lastUpdate: "" }],
    ])("%s", async (_, station) => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: station });
        expect(s.messages).toEqual([]);
    });
});

describe("sharing between nearby Stations", () => {
    it("sends one message to someone watching two Stations 5 km apart", async () => {
        const s = storm({ 101: 0, 201: 5 });
        await s.at(0, { 101: DANGER, 201: LOW });
        await s.at(15, { 201: DANGER });
        expect(s.inbox(101, 201)).toEqual([act(101)]);
        // Someone watching only the second Station still hears about it.
        expect(s.inbox(201)).toEqual([act(201)]);
    });

    it("does not leave out someone who subscribed after the neighbour's message", async () => {
        const s = storm({ 101: 0, 201: 5 });
        await s.at(0, { 101: DANGER });
        await s.at(3 * HOUR, { 201: DANGER });
        expect(s.inbox({ id: 101, since: 60 }, { id: 201, since: 60 })).toEqual([act(201)]);
        // Watching the neighbour before its message still means one is enough.
        expect(s.inbox({ id: 101, since: -60 }, { id: 201, since: 60 })).toEqual([act(101)]);
    });

    it("sends one message when both reach Danger in the same cycle", async () => {
        const s = storm({ 101: 0, 201: 5 });
        await s.at(0, { 101: DANGER, 201: DANGER });
        expect(s.inbox(101, 201)).toHaveLength(1);
        expect(s.inbox(101)).toHaveLength(1);
        expect(s.inbox(201)).toHaveLength(1);
    });

    it("sends two when they are 25 km apart", async () => {
        const s = storm({ 101: 0, 201: 25 });
        await s.at(0, { 101: DANGER, 201: DANGER });
        expect(s.inbox(101, 201)).toEqual([act(101), act(201)]);
    });

    it("never shares for a Station without coordinates", async () => {
        const s = storm({ 101: 0, 201: null });
        await s.at(0, { 101: DANGER, 201: DANGER });
        expect(s.inbox(101, 201)).toHaveLength(2);
    });

    it("never lets a neighbour's Warning message hold back Danger", async () => {
        const s = storm({ 101: 0, 201: 5 });
        await fastWarning(s, 101);
        await s.at(75, { 201: DANGER });
        expect(s.inbox(101, 201)).toEqual([ready(101), act(201)]);
    });

    it("holds back a Warning message after a neighbour's Danger one, even in the same cycle", async () => {
        const s = storm({ 101: 0, 201: 5 });
        await s.at(0, { 101: 6.4 });
        await s.at(30, { 101: 6.7 });
        await s.at(60, { 101: 7, 201: DANGER });
        expect(s.inbox(101, 201)).toEqual([act(201)]);
        expect(s.inbox(101)).toEqual([ready(101)]);
    });

    it("stops a Station stuck at Danger from silencing its neighbours after 6 hours", async () => {
        const s = storm({ 101: 0, 201: 5, 301: -5 });
        await s.hold(0, 5 * HOUR + 45, { 101: DANGER });
        await s.at(5 * HOUR + 50, { 201: DANGER });
        await s.at(6 * HOUR, { 101: DANGER, 201: DANGER, 301: DANGER });
        expect(s.inbox(101, 201)).toEqual([act(101)]);
        expect(s.inbox(101, 301)).toEqual([act(101), act(301)]);
    });

    it("does not count a message that was itself held back", async () => {
        // 301 is near 201 but not near 101. Someone watching all three was not sent
        // 201's message, so nothing has told them about 301's stretch of river.
        const s = storm({ 101: 0, 201: 8, 301: 16 });
        await s.at(0, { 101: DANGER });
        await s.at(15, { 201: DANGER });
        await s.at(30, { 301: DANGER });
        expect(s.inbox(101, 201, 301)).toEqual([act(101), act(301)]);
        expect(s.inbox(201, 301)).toEqual([act(201)]);
        expect(s.inbox(301)).toEqual([act(301)]);
    });

    it("stays within OneSignal's 200 filter entries, and never drops a message to do so", async () => {
        // 40 Stations 1 km apart all reach Danger, one per cycle.
        const ids = Array.from({ length: 40 }, (_, i) => 101 + i);
        const s = storm(Object.fromEntries(ids.map((id, i) => [id, i])));
        for (const [i, id] of ids.entries()) await s.at(i * 5, { [id]: DANGER });

        expect(s.messages).toHaveLength(40);
        for (const m of s.messages) expect(m.filters.length).toBeLessThanOrEqual(200);
        for (const id of ids) expect(s.inbox(id)).toEqual([act(id)]);
        // Sharing still works at that density, and far-apart Stations are both heard of.
        expect(s.inbox(101, 102)).toEqual([act(101)]);
        expect(s.inbox(101, 111, 140)).toContain(act(140));
    });
});

describe("the shared state", () => {
    it("is not repeated by the Standby after a handover", async () => {
        const s = storm({ 101: 0, 201: 5 });
        await s.at(0, { 101: DANGER, 201: LOW });
        s.config = { ...PRIMARY, publisher: "standby" };
        await s.at(60, { 101: DANGER, 201: DANGER });
        expect(s.inbox(101, 201)).toEqual([act(101)]);
    });

    it("is written only when something changes", async () => {
        const s = storm({ 101: 0 });
        const puts = vi.spyOn(s.state.store, "put");
        const writes = () => puts.mock.calls.filter(([key]) => key === RISES_KEY).length;

        await s.hold(0, 60, { 101: 7.2 });
        expect(writes()).toBe(0); // at Warning, nothing sent
        await s.hold(75, 180, { 101: DANGER });
        expect(writes()).toBe(1); // sent
        await s.hold(195, 300, { 101: LOW });
        expect(writes()).toBe(2); // dropped below Warning
        await s.at(315, { 101: WARNING });
        expect(writes()).toBe(3); // back above
        await s.hold(330, 330 + 7 * HOUR, { 101: LOW });
        expect(writes()).toBe(5); // below again, then the Rise is over
    });

    it("records a message only once OneSignal accepts it", async () => {
        for (const failure of [new Response("nope", { status: 500 }), new Error("network")]) {
            const s = storm({ 101: 0, 201: 5 });
            s.world.oneSignal = failure;
            expect((await s.at(0, { 101: DANGER })).notifications.sent).toBe(0);
            s.world.oneSignal = undefined;
            // Not held back by the neighbour's failed message, and 101 is sent after all.
            await s.at(15, { 101: DANGER, 201: DANGER });
            expect(s.inbox(101)).toEqual([act(101)]);
            expect(s.inbox(201)).toEqual([act(201)]);
        }
    });

    it("still leaves out people a nearby Station reached when a send is retried", async () => {
        const s = storm({ 101: 0, 201: 5 });
        await s.at(0, { 101: DANGER });
        s.world.oneSignal = new Response("nope", { status: 500 });
        await s.at(15, { 201: DANGER });
        s.world.oneSignal = undefined;
        expect((await s.at(15)).outcome).toBe("unchanged");
        expect(s.inbox(201)).toEqual([act(201)]);
        expect(s.inbox(101, 201)).toEqual([act(101)]);
    });

    it("sends nothing, and overwrites nothing, when it cannot be read", async () => {
        const s = storm({ 101: 0, 201: 100 });
        await s.at(0, { 101: DANGER });
        const saved = s.state.values.get(RISES_KEY);
        const get = s.state.store.get;
        s.state.store.get = async (key) => {
            if (key === RISES_KEY) throw new Error("KV GET failed: HTTP 503");
            return get(key);
        };
        expect((await s.at(15, { 101: DANGER, 201: DANGER })).notifications).toEqual({ sent: 0, skipped: 2 });
        expect(s.state.values.get(RISES_KEY)).toEqual(saved);
        s.state.store.get = get;
        await s.at(30, { 101: DANGER, 201: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
        expect(s.inbox(201)).toEqual([act(201)]);
    });

    it("starts afresh when it is unparseable, rather than staying silent for good", async () => {
        const s = storm({ 101: 0 });
        await s.state.store.put(RISES_KEY, "{oops");
        await s.at(0, { 101: DANGER });
        expect(s.inbox(101)).toEqual([act(101)]);
    });

    it("still counts a message as sent when it cannot be written, and reports it", async () => {
        const s = storm({ 101: 0 });
        s.state.setUnwritable();
        const result = await s.at(0, { 101: DANGER });
        expect(result.notifications).toEqual({ sent: 1, skipped: 0 });
        expect(result.writeFailures).toContain(RISES_KEY);
    });
});

describe("wording", () => {
    const text = (s: ReturnType<typeof storm>) => s.messages.map((m) => m.contents.en);
    const level = (s: ReturnType<typeof storm>) => new URL(s.messages[0].url).searchParams.get("level");

    it("says how fast the river rose and how far it is below Danger", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: 6.5 });
        await s.at(20, { 101: 6.8 });
        await s.at(45, { 101: 7.1 });
        // 7.5 - 7.1 = 0.4 below Danger.
        expect(text(s)).toEqual(["Rose 0.6 m in 45 min, now 0.4 m below Danger. Get ready to move."]);
        expect(level(s)).toBe("2");
    });

    it("leaves out the distance when the Station publishes no Danger Threshold", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: 6.5 });
        await s.at(20, { 101: 6.8 });
        await s.at(45, { 101: { waterLevel: 7.1, waterlevelStatus: 2, wlth_danger: 0 } });
        expect(text(s)).toEqual(["Rose 0.6 m in 45 min. Get ready to move."]);
    });

    it("invents no distance for a Station below its datum without a Danger Threshold", async () => {
        const s = storm({ 101: 0 });
        const tidal = (waterLevel: number, waterlevelStatus: number) => ({ waterLevel, waterlevelStatus, wlth_danger: 0 });
        await s.at(0, { 101: tidal(-1, 0) });
        await s.at(20, { 101: tidal(-0.7, 0) });
        await s.at(45, { 101: tidal(-0.4, 2) });
        expect(text(s)).toEqual(["Rose 0.6 m in 45 min. Get ready to move."]);
    });

    it("says to act at Danger, with the rise only when there is one", async () => {
        const jumped = storm({ 101: 0 });
        await jumped.at(0, { 101: DANGER });
        expect(text(jumped)).toEqual(["The river has reached Danger level. Act now."]);
        expect(level(jumped)).toBe("3");

        const rising = storm({ 101: 0 });
        await rising.at(0, { 101: 7 });
        await rising.at(30, { 101: 7.2 });
        await rising.at(60, { 101: 7.5 });
        expect(text(rising)).toEqual(["The river has reached Danger level. Rose 0.5 m in 60 min. Act now."]);
    });

    it("links to the Station with the params the app reads to fire alert_opened (#119)", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: DANGER });
        const url = new URL(s.messages[0].url);
        expect(url.origin + url.pathname).toBe("https://site.test/stations/101");
        // Names must match ALERT_URL_PARAMS in src/lib/analytics.ts.
        expect(Object.fromEntries(url.searchParams)).toEqual({ src: "alert", level: "3", sent: String(START) });
    });
});
