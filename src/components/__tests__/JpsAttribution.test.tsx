import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import JpsAttribution from "@/components/JpsAttribution";
import HowItWorksDialog from "@/components/HowItWorksDialog";

const PORTAL = "https://infobanjirjps.selangor.gov.my/";

describe("JPS attribution", () => {
    it("links the page credit to the JPS Selangor portal", () => {
        render(<JpsAttribution />);
        expect(screen.getByText(/Data from/)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "JPS Selangor" })).toHaveAttribute("href", PORTAL);
    });

    it("links the portal and states the Notification limit in How it works", () => {
        render(<HowItWorksDialog open onOpenChange={() => {}} />);
        expect(screen.getByRole("link", { name: "JPS Selangor" })).toHaveAttribute("href", PORTAL);
        expect(screen.getByText(/It can be late or fail to arrive/)).toBeInTheDocument();
    });
});
