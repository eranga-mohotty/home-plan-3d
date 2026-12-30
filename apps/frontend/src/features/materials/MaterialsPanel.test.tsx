/** @vitest-environment jsdom */
import { ProjectExportEnvelopeSchema } from "@hometwin/shared-schemas";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import rectRoomSample from "../../../../../samples/rect-room.hometwin.json";
import { MaterialsPanel } from "./MaterialsPanel";
import { PRICE_ESTIMATE_NOTE } from "./materialsViewModel";

const rectEnvelope = ProjectExportEnvelopeSchema.parse(rectRoomSample);
const rectScenario = rectEnvelope.scenarios[0];
if (!rectScenario) throw new Error("Expected rect-room base scenario");

describe("MaterialsPanel", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders rect-room quantities with blank prices showing 'Enter unit price' and updates totals on user input", () => {
    render(
      <MaterialsPanel
        projectName={rectEnvelope.project.name}
        walls={rectScenario.snapshot.walls}
        rooms={rectScenario.snapshot.rooms}
      />,
    );

    expect(screen.getByTestId("price-estimate-disclaimer").textContent).toContain(PRICE_ESTIMATE_NOTE);
    expect(screen.getByTestId("quantity-wall-paint").textContent).toContain("34.11 m²");
    expect(screen.getByTestId("quantity-wall-paint").textContent).toContain("6.82 L");
    expect(screen.getByTestId("quantity-floor-area").textContent).toContain("12.00 m²");
    expect(screen.getByTestId("quantity-perimeter").textContent).toContain("14.00 m");

    expect(screen.getByTestId("cost-paint").textContent).toBe("Enter unit price");
    expect(screen.getByTestId("materials-total-cost").textContent).toContain("Enter unit price");

    fireEvent.change(screen.getByLabelText("Unit price / L"), { target: { value: "10" } });
    expect(screen.getByTestId("cost-paint").textContent).toBe("68.22");
    expect(screen.getByTestId("materials-total-cost").textContent).toContain("partial");
    expect(screen.getByTestId("materials-total-cost").textContent).toContain("68.22");

    fireEvent.change(screen.getByLabelText("Unit price / m²"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Unit price / m"), { target: { value: "5" } });
    expect(screen.getByTestId("materials-total-cost").textContent).toContain("378.22");
    expect(screen.getByTestId("materials-total-cost").textContent).not.toContain("partial");
  });

  it("generates a deck cut list with SVG board diagrams, supports dynamic rows, and alerts on ERR_CUT_EXCEEDS_STOCK", () => {
    render(
      <MaterialsPanel
        projectName="Deck Project"
        walls={rectScenario.snapshot.walls}
        rooms={rectScenario.snapshot.rooms}
        initialTab="cut-list"
      />,
    );

    fireEvent.change(screen.getByLabelText("Label 1"), { target: { value: "Deck Beam" } });
    fireEvent.change(screen.getByLabelText("Length (m)"), { target: { value: "3.2" } });
    fireEvent.change(screen.getByLabelText("Qty"), { target: { value: "1" } });

    fireEvent.click(screen.getByRole("button", { name: "Add Cut Row" }));
    fireEvent.change(screen.getByLabelText("Label 2"), { target: { value: "Spacer" } });
    const lengthInputs = screen.getAllByLabelText("Length (m)");
    const qtyInputs = screen.getAllByLabelText("Qty");
    const firstLengthInput = lengthInputs[0];
    const secondLengthInput = lengthInputs[1];
    const secondQtyInput = qtyInputs[1];
    if (!firstLengthInput || !secondLengthInput || !secondQtyInput) {
      throw new Error("Expected two cut rows with length and quantity inputs");
    }
    fireEvent.change(secondLengthInput, { target: { value: "1.1" } });
    fireEvent.change(secondQtyInput, { target: { value: "2" } });

    const summary = screen.getByTestId("cut-list-summary");
    expect(summary.textContent).toContain("2");
    expect(summary.textContent).toContain("6.00 m");

    const board0 = screen.getByTestId("board-diagram-0");
    const svg0 = within(board0).getByRole("img");
    expect(svg0.getAttribute("data-stock-length")).toBe("3.6");
    expect(board0.querySelector('[data-segment-kind="left_trim"]')).not.toBeNull();
    expect(board0.querySelector('[data-segment-kind="cut"]')).not.toBeNull();
    expect(board0.querySelector('[data-segment-kind="offcut"]')).not.toBeNull();
    expect(board0.querySelector('[data-segment-kind="right_trim"]')).not.toBeNull();

    const board1 = screen.getByTestId("board-diagram-1");
    expect(within(board1).getByRole("img").getAttribute("data-stock-length")).toBe("2.4");
    expect(board1.querySelector('[data-segment-kind="kerf"]')).not.toBeNull();

    // Blank board price displays prompt; entering user price computes board total
    expect(screen.getByTestId("cost-boards").textContent).toBe("Enter unit price");
    fireEvent.change(screen.getByLabelText("Unit price / board"), { target: { value: "30" } });
    expect(screen.getByTestId("cost-boards").textContent).toBe("60.00");

    // Exceed max stock length -> role="alert" with ERR_CUT_EXCEEDS_STOCK
    fireEvent.change(firstLengthInput, { target: { value: "5.5" } });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("ERR_CUT_EXCEEDS_STOCK");

    // Remove the oversized row -> alert clears
    fireEvent.click(screen.getByRole("button", { name: "Remove cut row 1" }));
    expect(screen.queryByTestId("cut-list-error")).toBeNull();
  });

  it("exports CSV, Markdown, and printable HTML reports with escaped values", () => {
    const onExport = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:mock-url");
    URL.revokeObjectURL = vi.fn();
    try {
      render(
        <MaterialsPanel
          projectName="Patio <Deck>"
          walls={rectScenario.snapshot.walls}
          rooms={rectScenario.snapshot.rooms}
          initialCutList={{
            stockLengthsText: "2.4",
            kerfMeters: "0.003",
            endTrimMeters: "0",
            cuts: [{ id: "1", label: "=Joist, \"A\"", lengthMeters: "1.1", quantity: "2" }],
          }}
          initialUnitPrices={{ boardPerUnit: "25" }}
          onExport={onExport}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
      expect(onExport).toHaveBeenCalledWith(
        "csv",
        "patio-deck-materials.csv",
        expect.stringContaining("Section,Item,Quantity,Unit,UnitPrice,EstimatedCost,Details,Notes"),
      );
      const csvCall = onExport.mock.calls[0];
      expect(csvCall?.[2]).toContain("WallPaint,wall-north,9");
      expect(csvCall?.[2]).toContain(PRICE_ESTIMATE_NOTE);
      expect(csvCall?.[2]).toContain('Board #1 (2.40 m): =Joist, ""A""');

      fireEvent.click(screen.getByRole("button", { name: "Export Report (Markdown)" }));
      expect(onExport).toHaveBeenCalledWith(
        "markdown",
        "patio-deck-materials.md",
        expect.stringContaining("## 1D Board Cut List"),
      );

      fireEvent.click(screen.getByRole("button", { name: "Export Report (Print HTML)" }));
      const htmlCall = onExport.mock.calls[2];
      expect(htmlCall?.[0]).toBe("html");
      expect(htmlCall?.[1]).toBe("patio-deck-materials.html");
      expect(htmlCall?.[2]).toContain("Patio &lt;Deck&gt;");
      expect(clickSpy).toHaveBeenCalledTimes(3);
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });
});
