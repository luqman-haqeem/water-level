import { describe, it, expect } from "vitest";
import { TRENDS_WINDOW_MS } from "../retention";

describe("TRENDS_WINDOW_MS", () => {
    it("publishes a 3-hour trend window", () => {
        expect(TRENDS_WINDOW_MS).toBe(3 * 60 * 60 * 1000);
    });
});
