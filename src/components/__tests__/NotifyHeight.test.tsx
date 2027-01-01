import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NotifyHeightDialog, NotifyHeightRow } from "@/components/NotifyHeight";
import type { SaveResult } from "@/services/notifyHeightService";

const mockSave = vi.fn<(id: string, height: number) => Promise<SaveResult>>();
const mockRemove = vi.fn<(id: string) => Promise<boolean>>();
let saved: number | null;
vi.mock("@/services/notifyHeightService", () => ({
    getNotifyHeight: () => saved,
    notifyHeightsAvailable: () => true,
    saveNotifyHeight: (id: string, height: number) => mockSave(id, height),
    removeNotifyHeight: (id: string) => mockRemove(id),
}));
const mockToast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));

const STATION = {
    id: "101", station_name: "Sg Klang", danger_water_level: 3.1, normal_water_level: 1,
    current_levels: { current_level: 1.5, updated_at: "2026-09-05T00:00:00.000Z", alert_level: "0" },
};
const onOpenChange = vi.fn();
const openDialog = (over: Partial<typeof STATION> = {}) =>
    render(<NotifyHeightDialog station={{ ...STATION, ...over }} open onOpenChange={onOpenChange} />);
const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
    vi.clearAllMocks();
    saved = null;
    mockSave.mockImplementation(async (_, height) => ({ ok: true, height, mustDropFirst: false }));
    mockRemove.mockResolvedValue(true);
});

describe("choosing a Notify Height", () => {
    it("starts at 0.5 m below Danger, with the actual height beside it", async () => {
        openDialog();
        expect(screen.getByText("0.5 m below Danger")).toBeInTheDocument();
        expect(screen.getByText(/2\.6 m at this station/)).toBeInTheDocument();
        await userEvent.click(button("Save"));
        expect(mockSave).toHaveBeenCalledWith("101", 2.6);
        expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("moves in steps of 0.1 m, staying below Danger and above the river's usual height", async () => {
        openDialog({ normal_water_level: 2.75, current_levels: { ...STATION.current_levels, current_level: 2.9 } });
        // 2.8 m is the lowest allowed.
        expect(screen.getByText("0.3 m below Danger")).toBeInTheDocument();
        expect(button("Lower")).toBeDisabled();
        await userEvent.click(button("Higher"));
        await userEvent.click(button("Higher"));
        expect(screen.getByText("0.1 m below Danger")).toBeInTheDocument();
        expect(button("Higher")).toBeDisabled();
        await userEvent.click(button("Save"));
        expect(mockSave).toHaveBeenCalledWith("101", 3);
    });

    it("says when the river is already above it, before and after saving", async () => {
        mockSave.mockResolvedValue({ ok: true, height: 2.6, mustDropFirst: true });
        openDialog({ current_levels: { ...STATION.current_levels, current_level: 2.7 } });
        expect(screen.getByText(/last reading is already at this height/i)).toBeInTheDocument();
        await userEvent.click(button("Save"));
        expect(mockToast.mock.calls[0][0].description).toMatch(/recently at this height/);
    });

    it.each([
        ["unavailable", /wasn't saved.*try again/i],
        ["too-low", /wasn't saved.*too low/i],
        ["limit-reached", /wasn't saved.*remove one/i],
    ] as const)("stays open and says it was not saved when the answer is %s", async (reason, message) => {
        mockSave.mockResolvedValue({ ok: false, reason });
        openDialog();
        await userEvent.click(button("Save"));
        expect(screen.getByRole("alert")).toHaveTextContent(message);
        expect(onOpenChange).not.toHaveBeenCalled();
        expect(mockToast).not.toHaveBeenCalled();
    });

    it("starts from the saved height and can remove it", async () => {
        saved = 2.8;
        openDialog();
        expect(screen.getByText("0.3 m below Danger")).toBeInTheDocument();
        await userEvent.click(button("Remove"));
        expect(mockRemove).toHaveBeenCalledWith("101");
        expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("says so when the server could not be told about a removal", async () => {
        saved = 2.8;
        mockRemove.mockResolvedValue(false);
        openDialog();
        await userEvent.click(button("Remove"));
        expect(mockToast.mock.calls[0][0].description).toMatch(/may still get/);
    });
});

describe("the row on the Station page", () => {
    const row = (over: Partial<Omit<typeof STATION, "danger_water_level">> & { danger_water_level?: number | null } = {}) =>
        render(<NotifyHeightRow station={{ ...STATION, ...over }} onEdit={() => {}} />);

    it("offers one when none is saved", () => {
        row();
        expect(button(/choose a height/i)).toBeInTheDocument();
    });

    it("shows the saved one against today's Danger, and its actual height", () => {
        saved = 2.6;
        row({ danger_water_level: 3 });
        expect(screen.getByText(/0\.4 m below Danger/)).toBeInTheDocument();
        expect(screen.getByText(/2\.6 m/)).toBeInTheDocument();
        expect(button("Change")).toBeInTheDocument();
    });

    it("says it no longer applies once JPS moves Danger down to it", () => {
        saved = 2.6;
        row({ danger_water_level: 2.6 });
        expect(screen.getByText(/only get the Danger one/)).toBeInTheDocument();
    });

    it("is absent when the Station allows no height", () => {
        expect(row({ danger_water_level: null }).container).toBeEmptyDOMElement();
    });
});
