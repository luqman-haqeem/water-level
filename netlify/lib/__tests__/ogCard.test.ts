import { describe, expect, it } from "vitest";
import { escapeXml, fitName, stationCardSvg, titleCase, type Measure } from "../ogCard";

// Every character is 70px wide at 100px, close to Inter's capitals.
const measure: Measure = (text) => text.length * 70;
const base = { name: "TAMAN SRI MUDA", district: "KUALA LANGAT", photo: null, measure };

describe("fitName", () => {
    it("sets a short name at the largest size", () => {
        expect(fitName("PEKAN MERU", 1072, measure)).toEqual({ size: 96, lines: ["PEKAN MERU"] });
    });
    it("keeps the whole of a long name, inside the width", () => {
        const name = "JAMBATAN SEMPADAN SABAK BERNAM/TELUK INTAN (F2)";
        const { size, lines } = fitName(name, 536, measure);
        expect(lines.join(" ")).toBe(name);
        expect(lines.length).toBeLessThanOrEqual(3);
        for (const line of lines) expect((measure(line, 800) * size) / 100).toBeLessThanOrEqual(536);
    });
    it("cuts a name no size can fit", () => {
        const { lines } = fitName("LONGWORD ".repeat(30), 536, measure);
        expect(lines).toHaveLength(3);
        expect(lines[2]).toMatch(/…$/);
    });
});

describe("stationCardSvg", () => {
    it("names the Station and district and invites a tap", () => {
        const svg = stationCardSvg(base);
        expect(svg).toContain("TAMAN SRI MUDA");
        expect(svg).toContain("Kuala Langat district");
        expect(svg).toContain("See the latest water level");
        expect(svg).not.toContain("<image");
    });
    it("shows a photo with JPS's stamp strip and claims no time of its own", () => {
        const svg = stationCardSvg({ ...base, photo: new Uint8Array([0xff, 0xd8]) });
        expect(svg.match(/<use xlink:href="#frame"/g)).toHaveLength(2);
        expect(svg).toContain('viewBox="0 0 770 80"');
        expect(svg).not.toContain("Photo taken");
    });
    it("escapes names", () => {
        expect(stationCardSvg({ ...base, name: "A<B>&C" })).toContain("A&lt;B&gt;&amp;C");
    });
});

describe("helpers", () => {
    it("title-cases districts", () => expect(titleCase("HULU SELANGOR")).toBe("Hulu Selangor"));
    it("drops characters XML forbids", () => expect(escapeXml("a\u0000b\"")).toBe("ab&quot;"));
});
