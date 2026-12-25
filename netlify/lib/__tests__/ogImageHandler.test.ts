// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "../../functions/og-image";
import { siteCardSvg } from "../ogCard";
import { measureText, renderJpeg } from "../renderCard";

const BASE = "https://snapshot.test";
const camera = { jps_camera_id: "17", img_url: "", is_enabled: true, captured_at: null };
const stations = [
    { id: "1", station_name: "NO CAMERA", districts: { name: "KLANG" }, cameras: null },
    { id: "2", station_name: "WITH CAMERA", districts: null, cameras: camera },
    { id: "3", station_name: "BAD ID", districts: null, cameras: { ...camera, jps_camera_id: "../x" } },
];
const SITE_CARD = new Uint8Array([1, 2, 3]);

let routes: Record<string, () => Response>;
const fetched: string[] = [];
const call = (stationId: string) =>
    handler(new Request(`https://site.test/og/station/${stationId}`), { params: { stationId } });
const bytes = async (r: Response) => new Uint8Array(await r.arrayBuffer());

beforeEach(() => {
    vi.stubEnv("VITE_SNAPSHOT_BASE_URL", `${BASE}/`);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetched.length = 0;
    routes = {
        [`${BASE}/stations.json`]: () => Response.json({ generatedAt: "", items: stations }),
        "https://site.test/opengraph-image.png": () => new Response(SITE_CARD),
    };
    vi.stubGlobal("fetch", async (url: string | URL) => {
        fetched.push(String(url));
        return routes[String(url)]?.() ?? new Response("", { status: 404 });
    });
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

async function expectCard(response: Response) {
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    const body = await bytes(response);
    expect([body[0], body[1]]).toEqual([0xff, 0xd8]);
    expect(body.length).toBeGreaterThan(10_000);
    return body;
}

describe("og-image", () => {
    it("finds both font weights", () => {
        expect(measureText("TAMAN", 500)).toBeGreaterThan(0);
        expect(measureText("TAMAN", 800)).toBeGreaterThan(measureText("TAMAN", 500));
    });
    it("draws a Station without a camera", async () => {
        await expectCard(await call("1"));
    });
    it("draws the photo, and leaves it out when the frame is missing or not a JPEG", async () => {
        const url = `${BASE}/cam/17.jpg`;
        routes[url] = () => new Response(renderJpeg(siteCardSvg()) as BodyInit);
        const withPhoto = await expectCard(await call("2"));
        routes[url] = () => new Response("", { status: 500 });
        const noFrame = await expectCard(await call("2"));
        routes[url] = () => new Response("<html>camera down</html>");
        expect(await expectCard(await call("2"))).toEqual(noFrame);
        expect(withPhoto).not.toEqual(noFrame);
    });
    it("never fetches a non-numeric camera id", async () => {
        await expectCard(await call("3"));
        expect(fetched).toEqual([`${BASE}/stations.json`]);
    });
    it("serves the site card for an unknown Station or a Snapshot outage", async () => {
        expect(await bytes(await call("nope"))).toEqual(SITE_CARD);
        routes[`${BASE}/stations.json`] = () => new Response("", { status: 503 });
        const response = await call("1");
        expect(response.status).toBe(200);
        expect(await bytes(response)).toEqual(SITE_CARD);
    });
});
