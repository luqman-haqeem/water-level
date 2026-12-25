import { existsSync } from "node:fs";
import path from "node:path";
import { Resvg, type ResvgRenderOptions } from "@resvg/resvg-js";
import jpeg from "jpeg-js";
import { FONT_FAMILY, type Measure } from "./ogCard";

// Resolved from the repo root, which is also the deployed function's working directory:
// netlify.toml's `included_files` keeps the same relative path there.
const FONT_FILES = ["Inter-Medium.ttf", "Inter-ExtraBold.ttf"].map((file) =>
    path.resolve("netlify/assets/fonts", file)
);

function options(): ResvgRenderOptions {
    // resvg draws no text at all when a font is missing, without an error.
    const missing = FONT_FILES.filter((file) => !existsSync(file));
    if (missing.length) throw new Error(`card fonts missing: ${missing.join(", ")}`);
    return { font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: FONT_FAMILY[500] } };
}

export const measureText: Measure = (text, weight) => {
    const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text y="100" font-family="${FONT_FAMILY[weight]}" font-size="100" font-weight="${weight}">${escaped}</text></svg>`;
    return new Resvg(svg, options()).getBBox()?.width ?? 0;
};

export function renderPng(svg: string): Buffer {
    return new Resvg(svg, options()).render().asPng();
}

/** JPEG, because a photo as PNG passes the size at which chat apps drop the preview. */
export function renderJpeg(svg: string): Buffer {
    const image = new Resvg(svg, options()).render();
    return jpeg.encode({ data: image.pixels, width: image.width, height: image.height }, 85).data;
}
