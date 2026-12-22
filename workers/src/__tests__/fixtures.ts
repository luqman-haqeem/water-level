import type { PublishedCamera } from "../shared";

/** A complete `cameras.json` entry; override only what the test is about. */
export const publishedCamera = (id: string, over: Partial<PublishedCamera> = {}): PublishedCamera => ({
    id,
    jps_camera_id: id,
    camera_name: `Camera ${id}`,
    img_url: `https://jps.test/${id}.jpg`,
    districts: { name: "D" },
    station_id: null,
    captured_at: null,
    ...over,
});
