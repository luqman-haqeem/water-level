/**
 * The link-preview cards, drawn as SVG strings. Pure: no fonts, network or clock, so
 * text widths come in through `measure`.
 *
 * A chat app keeps a preview for as long as the message exists, so a card never shows
 * a Status or a Reading: "Normal" would still be on screen while the river rises. It
 * also avoids green, orange and red, so the design can't be mistaken for a Status.
 * The camera photo is the one dated thing, and it always carries JPS's own time stamp.
 */

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

const NAVY = "#0B1F3A";
const SKY = "#7DD3FC";
const MUTED = "#B6C8DE";
const MARGIN = 64;
const PHOTO_X = 640;

export type FontWeight = 500 | 800;
/** Each bundled font file is its own family, so a weight alone would not select it. */
export const FONT_FAMILY: Record<FontWeight, string> = { 500: "Inter Medium", 800: "Inter ExtraBold" };
/** Width in pixels of `text` set at 100px. */
export type Measure = (text: string, weight: FontWeight) => number;

export function escapeXml(text: string): string {
    return text
        // Characters XML 1.0 forbids would make the whole card unparseable.
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

/** "KUALA LANGAT" -> "Kuala Langat". */
export function titleCase(text: string): string {
    return text.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
}

function wrap(text: string, maxWidth: number, size: number, measure: Measure): string[] {
    const lines: string[] = [];
    for (const word of text.trim().split(/\s+/)) {
        const joined = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
        if (lines.length && (measure(joined, 800) * size) / 100 <= maxWidth) lines[lines.length - 1] = joined;
        else lines.push(word);
    }
    return lines;
}

/** Largest size first. Two lines while the name stays big, a third before it gets small. */
const NAME_FITS = [
    ...[96, 88, 80, 72, 64, 56].map((size) => ({ size, maxLines: 2 })),
    ...[56, 50, 44, 38].map((size) => ({ size, maxLines: 3 })),
];

export function fitName(name: string, maxWidth: number, measure: Measure): { size: number; lines: string[] } {
    const fits = (line: string, size: number) => (measure(line, 800) * size) / 100 <= maxWidth;
    for (const { size, maxLines } of NAME_FITS) {
        const lines = wrap(name, maxWidth, size, measure);
        if (lines.length <= maxLines && lines.every((line) => fits(line, size))) return { size, lines };
    }
    // Longer than any real Station name: cut it rather than overflow.
    const { size, maxLines } = NAME_FITS[NAME_FITS.length - 1];
    const all = wrap(name, maxWidth, size, measure);
    const lines = all.slice(0, maxLines).map((line, i) => {
        let text = i === maxLines - 1 && all.length > maxLines ? `${line}…` : line;
        while (text.length > 2 && !fits(text, size)) text = `${text.replace(/…$/, "").slice(0, -1)}…`;
        return text;
    });
    return { size, lines };
}

function text(x: number, y: number, size: number, weight: FontWeight, fill: string, content: string): string {
    return `<text x="${x}" y="${y}" font-family="${FONT_FAMILY[weight]}" font-size="${size}" font-weight="${weight}" fill="${fill}">${escapeXml(content)}</text>`;
}

function drop(x: number, y: number, scale: number, fill: string): string {
    return `<path transform="translate(${x} ${y}) scale(${scale})" fill="${fill}" d="M0 -30C10 -12 18 -2 18 11A18 18 0 0 1 -18 11C-18 -2 -10 -12 0 -30Z"/>`;
}

function brand(y: number): string {
    return (
        drop(MARGIN + 15, y - 10, 0.85, SKY) +
        drop(MARGIN + 40, y - 3, 0.5, "#FFFFFF") +
        text(MARGIN + 64, y, 32, 800, "#FFFFFF", "River Water Level")
    );
}

/** Three layered waves from `left` to the right edge, with the first crest at `top`. */
function waves(left: number, top: number): string {
    const layer = (y: number, shift: number, fill: string) => {
        let d = `M${left - 400 + shift} ${y}`;
        for (let x = left - 400 + shift; x < CARD_WIDTH + 200; x += 400) d += "q100 -56 200 0t200 0";
        return `<path fill="${fill}" d="${d}V${CARD_HEIGHT}H${left - 400}Z"/>`;
    };
    return layer(top, 0, "#123A66") + layer(top + 60, 130, "#17508A") + layer(top + 120, 260, "#1D6BB3");
}

function card(body: string): string {
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">` +
        `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${NAVY}"/>${body}</svg>`
    );
}

/**
 * The right half: JPS's time stamp on top, the river below.
 *
 * JPS burns the camera name and time into the top-left of each 1280x720 frame, and that
 * is the only true record of when it was taken. Our mirror time and JPS's file dates can
 * be over two hours later, so neither may be shown as the photo's time. The stamp is
 * wider than the crop of the river, so it gets its own full-width strip.
 */
function photoPanel(jpeg: Uint8Array): string {
    const width = CARD_WIDTH - PHOTO_X;
    const stamp = { width: 770, height: 80 };
    const stripHeight = Math.round((stamp.height * width) / stamp.width);
    const riverHeight = CARD_HEIGHT - stripHeight;
    const cropHeight = 720 - stamp.height;
    const cropWidth = (cropHeight * width) / riverHeight;
    const view = (y: number, height: number, viewBox: string) =>
        `<svg x="${PHOTO_X}" y="${y}" width="${width}" height="${height}" viewBox="${viewBox}"><use xlink:href="#frame"/></svg>`;
    return (
        `<defs><image id="frame" width="1280" height="720" xlink:href="data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}"/></defs>` +
        view(0, stripHeight, `0 0 ${stamp.width} ${stamp.height}`) +
        view(stripHeight, riverHeight, `${(1280 - cropWidth) / 2} ${stamp.height} ${cropWidth} ${cropHeight}`)
    );
}

export function stationCardSvg(input: {
    name: string;
    district: string | null;
    /** A camera frame, as JPEG. */
    photo: Uint8Array | null;
    measure: Measure;
}): string {
    const { photo, measure } = input;
    const right = photo ? PHOTO_X - 40 : CARD_WIDTH - MARGIN;
    const { size, lines } = fitName(input.name, right - MARGIN, measure);
    const lineHeight = size * 1.12;

    let y = 190 + size * 0.73;
    const name = lines
        .map((line, i) => text(MARGIN, y + i * lineHeight, size, 800, "#FFFFFF", line))
        .join("");
    y += (lines.length - 1) * lineHeight + 62;
    const district = input.district ? text(MARGIN, y, 36, 500, MUTED, `${titleCase(input.district)} district`) : "";

    const visual = photo ? photoPanel(photo) : waves(0, 520);
    const callToAction = text(MARGIN, photo ? 566 : 480, 34, 800, SKY, "See the latest water level →");
    return card(visual + brand(104) + name + district + callToAction);
}

export function siteCardSvg(): string {
    return card(
        waves(0, 460) +
            drop(MARGIN + 34, 150, 2, SKY) +
            drop(MARGIN + 94, 168, 1.15, "#FFFFFF") +
            text(MARGIN, 318, 112, 800, "#FFFFFF", "River Water Level") +
            text(MARGIN, 388, 40, 500, MUTED, "Selangor river levels and cameras, from JPS data")
    );
}
