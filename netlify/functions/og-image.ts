import type { PublishedStation, SnapshotEnvelope } from "../../convex/lib/snapshotContract";
import { stationCardSvg } from "../lib/ogCard";
import { measureText, renderJpeg } from "../lib/renderCard";

type StationForCard = Pick<PublishedStation, "id" | "station_name" | "districts" | "cameras">;

/** JPS camera ids are bare integers. Mirrors `cameraImageKey` in the publisher. */
const CAMERA_ID_PATTERN = /^[0-9]{1,10}$/;

/**
 * Each miss costs a Snapshot fetch, a photo fetch and a render, so cards are cached for
 * 5 minutes, and query strings don't make new cache entries.
 */
function imageResponse(body: Uint8Array, contentType: string, maxAge: number): Response {
    return new Response(body as BodyInit, {
        headers: {
            "Content-Type": contentType,
            "Cache-Control": `public, max-age=${maxAge}`,
            "Netlify-CDN-Cache-Control": `public, durable, s-maxage=${maxAge}`,
            "Netlify-Vary": "query=_",
            "X-Content-Type-Options": "nosniff",
        },
    });
}

async function getStation(base: string, stationId: string): Promise<StationForCard | null> {
    const response = await fetch(`${base}/stations.json`, { signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error(`stations.json HTTP ${response.status}`);
    const body = (await response.json()) as SnapshotEnvelope<StationForCard[]>;
    return body.items.find((s) => s.id === stationId) ?? null;
}

/**
 * The Station's mirrored camera frame, or null when there is none. Its age is not checked:
 * the card shows the time JPS burned into it.
 *
 * SECURITY: the id is interpolated into a URL this server fetches, so it must be numeric.
 */
async function getPhoto(base: string, camera: StationForCard["cameras"]): Promise<Uint8Array | null> {
    if (!camera?.is_enabled || !CAMERA_ID_PATTERN.test(camera.jps_camera_id)) return null;
    try {
        const response = await fetch(`${base}/cam/${camera.jps_camera_id}.jpg`, {
            signal: AbortSignal.timeout(3000),
        });
        if (!response.ok) return null;
        const jpeg = new Uint8Array(await response.arrayBuffer());
        // The mirror can hold a non-image if JPS mislabels one.
        if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
        return jpeg;
    } catch (error) {
        console.warn("og-image: camera frame failed", error);
        return null;
    }
}

/** The site-wide card, so a shared link never has a broken preview. */
async function siteCard(request: Request): Promise<Response> {
    const url = new URL("/opengraph-image.png", request.url);
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
        if (response.ok) return imageResponse(new Uint8Array(await response.arrayBuffer()), "image/png", 60);
    } catch (error) {
        console.warn("og-image: site card failed", error);
    }
    return Response.redirect(url, 302);
}

/**
 * SECURITY: everything drawn comes from the Snapshot. Only the station id is read from the
 * request, as a lookup key, so nobody can mint a fake card on our domain.
 */
export default async (request: Request, context: { params: Record<string, string> }): Promise<Response> => {
    try {
        const base = (process.env.VITE_SNAPSHOT_BASE_URL ?? "").replace(/\/+$/, "");
        if (!base) throw new Error("VITE_SNAPSHOT_BASE_URL is not configured");
        const station = await getStation(base, context.params.stationId);
        if (!station) return await siteCard(request);

        const svg = stationCardSvg({
            name: station.station_name,
            district: station.districts?.name ?? null,
            photo: await getPhoto(base, station.cameras),
            measure: measureText,
        });
        return imageResponse(renderJpeg(svg), "image/jpeg", 300);
    } catch (error) {
        console.error("og-image: falling back to the site card", error);
        return siteCard(request);
    }
};

export const config = { path: "/og/station/:stationId" };
