import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOUR, MIN, START, storm } from "./storm";

/**
 * Notifications for people's own heights (#81). Test Stations have Warning at 7 m and
 * Danger at 7.5 m, and "me" is the device that chose the height.
 */

const at = (distance: string, id = 101) => `S${id}: ${distance} below Danger`;
const danger = (id: number) => `Danger: S${id}`;

beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** One Station, reporting low once, with one person's height at 6 m. */
async function river(height = 6) {
    const s = storm({ 101: 0 });
    await s.at(0, { 101: 5.2 });
    s.choose(101, height);
    return s;
}

describe("reaching it", () => {
    it("sends the message to that device only, linked to the Station", async () => {
        const s = await river();
        s.choose(101, 7.4, { deviceId: "other" });
        await s.at(30, { 101: 5.6 });
        const result = await s.at(60, { 101: 6.1 });

        expect(result).toMatchObject({ heightsSent: 1, notifications: { sent: 0 } });
        expect(s.messages).toEqual([{
            app_id: "app",
            include_subscription_ids: ["me"],
            headings: { en: "S101: 1.4 m below Danger" },
            contents: { en: "The river has reached the height you set. Rose 0.9 m in 60 min. Check your road and decide if you need to move." },
            url: `https://site.test/stations/101?src=height&sent=${START + 60 * MIN}`,
        }]);
        expect(s.heights.rows[0]).toMatchObject({ armed: false, notifiedAt: START + 60 * MIN });
    });

    it("leaves the rise out when the river is not climbing", async () => {
        const s = await river();
        await s.at(15, { 101: 6 });
        expect(s.messages[0].contents.en).toBe("The river has reached the height you set. Check your road and decide if you need to move.");
    });

    it("sends one request for everyone due at a Station, naming each device once", async () => {
        const s = await river();
        s.choose(101, 5.8, { deviceId: "other" });
        s.choose(101, 5.9);
        await s.at(15, { 101: 6.1 });
        expect(s.messages.map((m) => m.include_subscription_ids)).toEqual([["me", "other"]]);
    });

    it("adds to the official Notifications rather than replacing them", async () => {
        const s = await river(7);
        await s.at(30, { 101: 6.7 });
        await s.at(60, { 101: 7 });
        await s.at(75, { 101: 7.6 });
        expect(s.inbox(101)).toEqual(["River rising fast: S101", danger(101)]);
        expect(s.heightInbox()).toEqual([at("0.5 m")]);
    });

    it("is not held back by a nearby Station", async () => {
        const s = storm({ 101: 0, 102: 5 });
        await s.at(0);
        s.choose(102, 5.8);
        await s.at(15, { 101: 8 });
        await s.at(30, { 102: 5.9 });
        expect(s.heightInbox()).toEqual([at("1.6 m", 102)]);
    });
});

describe("repeating", () => {
    it("sends one while the river hovers around it", async () => {
        const s = await river();
        for (let m = 15; m <= 5 * HOUR; m += 15) await s.at(m, { 101: m % 30 === 0 ? 6.1 : 5.9 });
        expect(s.heightInbox()).toHaveLength(1);
    });

    it("sends another only once the river has stayed below for 6 hours", async () => {
        const s = await river();
        await s.at(15, { 101: 6 });
        await s.hold(30, 30 + 5 * HOUR, { 101: 5.5 });
        await s.at(45 + 5 * HOUR, { 101: 6 });
        expect(s.heightInbox()).toHaveLength(1);

        await s.hold(6 * HOUR, 12 * HOUR, { 101: 5.5 });
        await s.at(12 * HOUR + 15, { 101: 6 });
        expect(s.heightInbox()).toHaveLength(2);
    });

    it("waits 24 hours at a Tidal Station", async () => {
        const s = storm({ 157: 0 });
        await s.at(0, { 157: 5.5 });
        s.choose(157, 6);
        await s.at(15, { 157: 6 });
        expect(s.heightInbox()).toHaveLength(1);
        await s.hold(30, 12 * HOUR, { 157: 5.5 });
        await s.at(12 * HOUR + 15, { 157: 6 });
        expect(s.heightInbox()).toHaveLength(1);
        await s.hold(12 * HOUR + 30, 36 * HOUR + 30, { 157: 5.5 });
        await s.at(36 * HOUR + 45, { 157: 6 });
        expect(s.heightInbox()).toHaveLength(2);
    });

    it("says nothing when chosen with the river already above it, until it falls and climbs back", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: 6.5 });
        s.choose(101, 6, { armed: false, armedAt: undefined });
        await s.at(15, { 101: 6.6 });
        expect(s.heightInbox()).toEqual([]);
        await s.hold(30, 30 + 6 * HOUR, { 101: 5.5 });
        await s.at(45 + 6 * HOUR, { 101: 6 });
        expect(s.heightInbox()).toHaveLength(1);
    });

    it("writes to the database only when something changed", async () => {
        const s = await river();
        await s.hold(15, 5 * HOUR, { 101: 5.5 });
        expect(s.heights.saves).toHaveLength(0);
        await s.at(5 * HOUR + 15, { 101: 6 });
        await s.hold(5 * HOUR + 30, 7 * HOUR, { 101: 5.5 });
        // The message, then the start of the wait.
        expect(s.heights.saves).toHaveLength(2);
    });
});

describe("with Danger", () => {
    it("sends only the Danger one when a Reading reaches both", async () => {
        const s = await river(7);
        await s.at(15, { 101: 7.6 });
        await s.at(30, { 101: 7.3 });
        expect(s.inbox(101)).toEqual([danger(101)]);
        expect(s.heightInbox()).toEqual([]);
    });

    it("still speaks when the Danger one left out people told about a nearby Station", async () => {
        const s = storm({ 101: 0, 102: 5 });
        await s.at(0, { 102: 6.7 });
        s.choose(102, 7);
        await s.at(15, { 101: 8 });
        await s.at(30, { 102: 7.6 });
        // Someone watching both is not sent the second Danger one.
        expect(s.inbox(101, 102)).toEqual([danger(101)]);
        expect(s.heightInbox()).toEqual(["S102: at or above Danger"]);
    });

    it("does not follow it when the database was down as it went out", async () => {
        const s = await river(7);
        s.heights.fail("list");
        await s.at(15, { 101: 7.6 });
        s.heights.fail(null);
        await s.quiet(30);
        await s.at(45, { 101: 7.2 });
        expect(s.inbox(101)).toEqual([danger(101)]);
        expect(s.heightInbox()).toEqual([]);
    });

    it("waits for a Danger one that failed, then stays quiet", async () => {
        const s = await river(7);
        s.world.oneSignal = new Response("no", { status: 500 });
        await s.at(15, { 101: 7.6 });
        s.world.oneSignal = undefined;
        await s.quiet(30);
        await s.at(45, { 101: 7.6 });
        expect(s.inbox(101)).toEqual([danger(101)]);
        expect(s.heightInbox()).toEqual([]);
    });

    it("still speaks at Danger when no new Danger one is due", async () => {
        // Above Warning the whole time, so it is one Rise and Danger is not said again.
        const s = await river(7.3);
        await s.at(15, { 101: 7.6 });
        await s.hold(30, 30 + 6 * HOUR, { 101: 7.1 });
        await s.at(45 + 6 * HOUR, { 101: 7.6 });
        expect(s.inbox(101)).toEqual([danger(101)]);
        expect(s.heightInbox()).toEqual(["S101: at or above Danger"]);
    });

    it("stops when JPS moves Danger down to it", async () => {
        const s = await river(6);
        await s.at(15, { 101: { waterLevel: 6.1, wlth_danger: 6, waterlevelStatus: 1 } });
        expect(s.heightInbox()).toEqual([]);
    });
});

describe("Readings we cannot act on", () => {
    it("waits for the next Reading to confirm a jump of 1 m or more", async () => {
        const s = await river();
        await s.at(15, { 101: 6.4 });
        expect(s.heightInbox()).toEqual([]);
        await s.at(30, { 101: 6.4 });
        expect(s.heightInbox()).toEqual([at("1.1 m")]);
    });

    it("sends nothing for a jump that was a glitch", async () => {
        const s = await river();
        await s.at(15, { 101: 6.4 });
        await s.hold(30, 90, { 101: 5.2 });
        expect(s.heightInbox()).toEqual([]);
    });

    it("speaks at once when only the part beyond the height is a jump", async () => {
        const s = storm({ 101: 0 });
        await s.at(0, { 101: 4.9 });
        await s.at(15, { 101: 5.4 });
        s.choose(101, 5.3);
        await s.at(30, { 101: 6.6 });
        expect(s.heightInbox()).toHaveLength(1);
    });

    it("says nothing for a Stale Reading or an Offline Station", async () => {
        const s = await river();
        await s.at(HOUR, { 101: { waterLevel: 6, lastUpdate: "05/09/2026 08:10:00" } });
        await s.at(HOUR + 15, { 101: { waterLevel: 6, stationStatus: 0 } });
        expect(s.heightInbox()).toEqual([]);
    });
});

describe("when something is down", () => {
    it("still sends the official Notifications without the database, and catches up on the rest", async () => {
        const s = storm({ 101: 0, 102: 50 });
        await s.at(0, { 101: 5.2 });
        s.choose(101, 6);
        s.heights.fail("list");
        expect(await s.at(15, { 101: 6, 102: 8 })).toMatchObject({ outcome: "published", notifications: { sent: 1 }, heightsSent: 0 });
        expect(await s.quiet(30)).toMatchObject({ outcome: "unchanged", heightsSent: 0 });

        s.heights.fail(null);
        expect(await s.quiet(45)).toMatchObject({ outcome: "unchanged", heightsSent: 1 });
        await s.quiet(60);
        expect(s.heightInbox()).toEqual([at("1.5 m")]);
    });

    it("gives up once the Reading is Stale", async () => {
        const s = await river();
        s.heights.fail("list");
        await s.at(15, { 101: 6 });
        s.heights.fail(null);
        await s.quiet(75);
        expect(s.heightInbox()).toEqual([]);
    });

    it("tries again after a failed send", async () => {
        const s = await river();
        s.world.oneSignal = new Response("no", { status: 500 });
        expect((await s.at(15, { 101: 6 })).heightsSent).toBe(0);
        s.world.oneSignal = undefined;
        await s.quiet(30);
        await s.quiet(45);
        expect(s.heightInbox()).toEqual([at("1.5 m")]);
    });

    it("sends nothing it cannot record, rather than repeating it every cycle", async () => {
        const s = await river();
        s.heights.fail("save");
        expect(await s.at(15, { 101: 6 })).toMatchObject({ outcome: "published", heightsSent: 0, writeFailures: ["notify_heights"] });
        await s.at(30, { 101: 6.1 });
        expect(s.heightInbox()).toEqual([]);

        s.heights.fail(null);
        await s.quiet(45);
        await s.at(60, { 101: 6.1 });
        expect(s.heightInbox()).toHaveLength(1);
    });

    it("does not repeat a message when the Standby takes over", async () => {
        const s = await river();
        await s.at(15, { 101: 6 });
        s.config = { ...s.config, publisher: "standby" };
        await s.at(30, { 101: 6.1 });
        expect(s.heightInbox()).toHaveLength(1);
    });
});
