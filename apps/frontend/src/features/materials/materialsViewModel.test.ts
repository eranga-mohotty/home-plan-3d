import { ProjectExportEnvelopeSchema } from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import poolPatioSample from "../../../../../samples/pool-patio.hometwin.json";
import rectRoomSample from "../../../../../samples/rect-room.hometwin.json";
import {
  buildBoardDiagramLayout,
  buildMaterialsReportData,
  buildPricingSummary,
  calculateLineCost,
  computeCutListPlan,
  computeMaterialsQuantities,
  DEFAULT_QUANTITY_OPTIONS,
  EMPTY_UNIT_PRICES,
  escapeCsvCell,
  escapeHtml,
  formatArea,
  formatCost,
  formatLength,
  PRICE_ESTIMATE_NOTE,
  sanitizeFilenamePart,
  serializeMaterialsCsv,
  serializeMaterialsMarkdown,
  serializeMaterialsPrintableHtml,
} from "./materialsViewModel";

const rectEnvelope = ProjectExportEnvelopeSchema.parse(rectRoomSample);
const rectScenario = rectEnvelope.scenarios[0];
if (!rectScenario) throw new Error("Expected rect-room base scenario");

const poolEnvelope = ProjectExportEnvelopeSchema.parse(poolPatioSample);
const poolScenario = poolEnvelope.scenarios[0];
if (!poolScenario) throw new Error("Expected pool-patio base scenario");

describe("materialsViewModel", () => {
  it("computes wall paint net area, floor area, and perimeter for rect-room fixture", () => {
    const result = computeMaterialsQuantities(
      rectScenario.snapshot.walls,
      rectScenario.snapshot.rooms,
      DEFAULT_QUANTITY_OPTIONS,
    );

    expect(result.errors).toEqual([]);
    expect(result.paint?.grossAreaSqM).toBeCloseTo(37.8, 6);
    expect(result.paint?.openingAreaSqM).toBeCloseTo(3.69, 6);
    expect(result.paint?.netAreaSqM).toBeCloseTo(34.11, 6);
    expect(result.paint?.adjustedLiters).toBeCloseTo(6.822, 6);
    expect(result.flooring?.adjustedAreaSqM).toBeCloseTo(12.0, 6);
    expect(result.perimeter?.adjustedLengthMeters).toBeCloseTo(14.0, 6);
  });

  it("includes unverified provenance assumptions for pool-patio fixture and supports imperial formatting", () => {
    const result = computeMaterialsQuantities(
      poolScenario.snapshot.walls,
      poolScenario.snapshot.rooms,
      { ...DEFAULT_QUANTITY_OPTIONS, wastePercent: "10" },
    );

    expect(result.errors).toEqual([]);
    // Patio 6x4 = 24, pool zone 7x5 = 35 -> base 59 m² + 10% = 64.9 m²
    expect(result.flooring?.baseAreaSqM).toBeCloseTo(59, 6);
    expect(result.flooring?.adjustedAreaSqM).toBeCloseTo(64.9, 6);
    expect(formatArea(12, "metric")).toBe("12.00 m²");
    expect(formatArea(1, "imperial")).toBe("10.76 ft²");
    expect(formatLength(3.048, "imperial")).toBe("10.00 ft");
  });

  it("validates quantity inputs and returns errors without throwing", () => {
    const result = computeMaterialsQuantities(
      rectScenario.snapshot.walls,
      rectScenario.snapshot.rooms,
      { ...DEFAULT_QUANTITY_OPTIONS, coats: "0", wastePercent: "-5", coverageSqMPerLiter: "abc" },
    );

    expect(result.paint).toBeNull();
    expect(result.errors.length).toBe(3);
  });

  it("optimizes multi-stock deck cut list and flags ERR_CUT_EXCEEDS_STOCK", () => {
    const plan = computeCutListPlan({
      stockLengthsText: "2.4, 3.6, 4.8",
      kerfMeters: "0.003",
      endTrimMeters: "0.01",
      cuts: [
        { id: "1", label: "Beam", lengthMeters: "3.2", quantity: "1" },
        { id: "2", label: "Spacer", lengthMeters: "1.1", quantity: "2" },
      ],
    });

    expect(plan.errorCode).toBeNull();
    expect(plan.result?.totalBoards).toBe(2);
    expect(plan.result?.boards.map((b) => b.stockLengthMeters)).toEqual([3.6, 2.4]);

    const oversized = computeCutListPlan({
      stockLengthsText: "3.0",
      kerfMeters: "0.003",
      endTrimMeters: "0.02",
      cuts: [{ id: "1", label: "Too long", lengthMeters: "2.97", quantity: "1" }],
    });
    expect(oversized.result).toBeNull();
    expect(oversized.errorCode).toBe("ERR_CUT_EXCEEDS_STOCK");
  });

  it("builds SVG board diagram layout with left trim, cuts, kerf, offcut, and right trim", () => {
    const plan = computeCutListPlan({
      stockLengthsText: "2.4",
      kerfMeters: "0.003",
      endTrimMeters: "0.01",
      cuts: [{ id: "1", label: "Deck", lengthMeters: "1.1", quantity: "2" }],
    });
    const board = plan.result?.boards[0];
    if (!board) throw new Error("Expected board 0");

    const layout = buildBoardDiagramLayout(board);
    expect(layout.segments.map((s) => s.kind)).toEqual([
      "left_trim",
      "cut",
      "kerf",
      "cut",
      "offcut",
      "right_trim",
    ]);
    const totalLength = layout.segments.reduce((sum, seg) => sum + seg.lengthMeters, 0);
    expect(totalLength).toBeCloseTo(2.4, 6);
    expect(layout.segments[0]?.startMeters).toBeCloseTo(0, 6);
    expect(layout.segments[layout.segments.length - 1]?.startMeters).toBeCloseTo(2.39, 6);
  });

  it("returns null costs when unit prices are blank and computes partial/full totals from user input", () => {
    const quantities = computeMaterialsQuantities(
      rectScenario.snapshot.walls,
      rectScenario.snapshot.rooms,
      DEFAULT_QUANTITY_OPTIONS,
    );
    const cutList = computeCutListPlan({
      stockLengthsText: "2.4",
      kerfMeters: "0.003",
      endTrimMeters: "0",
      cuts: [{ id: "1", label: "Rail", lengthMeters: "1.1985", quantity: "2" }],
    });

    expect(calculateLineCost(10, "")).toBeNull();
    expect(calculateLineCost(10, "-3")).toBeNull();
    expect(calculateLineCost(10, "12.5")).toBeCloseTo(125, 6);
    expect(formatCost(null)).toBe("Enter unit price");
    expect(formatCost(125)).toBe("125.00");

    const blankPricing = buildPricingSummary(quantities, cutList, EMPTY_UNIT_PRICES);
    expect(blankPricing.totalCost).toBeNull();
    expect(blankPricing.enteredCount).toBe(0);
    expect(blankPricing.missingCount).toBe(4);
    expect(blankPricing.note).toBe(PRICE_ESTIMATE_NOTE);

    const partialPricing = buildPricingSummary(quantities, cutList, {
      ...EMPTY_UNIT_PRICES,
      paintPerLiter: "10",
      boardPerUnit: "25",
    });
    expect(partialPricing.isPartial).toBe(true);
    expect(partialPricing.enteredCount).toBe(2);
    expect(partialPricing.missingCount).toBe(2);
    expect(partialPricing.totalCost).toBeCloseTo(68.22 + 25, 6);
  });

  it("escapes CSV formula injections/quotes and HTML entities in exports", () => {
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeCsvCell("+1+1")).toBe('"\'+1+1"');
    expect(escapeCsvCell("-rm")).toBe('"\'-rm"');
    expect(escapeCsvCell("@SUM(A1)")).toBe('"\'@SUM(A1)"');
    expect(escapeCsvCell('Deck "A", North')).toBe('"Deck ""A"", North"');
    expect(escapeCsvCell(-2.5)).toBe("-2.5");
    expect(escapeHtml(`<img src=x onerror="alert('1')">`)).toBe(
      "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;",
    );
    expect(sanitizeFilenamePart("My Deck & Patio!")).toBe("my-deck-patio");

    const quantities = computeMaterialsQuantities(
      rectScenario.snapshot.walls,
      rectScenario.snapshot.rooms,
      DEFAULT_QUANTITY_OPTIONS,
    );
    const cutList = computeCutListPlan({
      stockLengthsText: "2.4",
      kerfMeters: "0.003",
      endTrimMeters: "0",
      cuts: [{ id: "1", label: '=Joist "A", <script>', lengthMeters: "1.1", quantity: "2" }],
    });
    const report = buildMaterialsReportData(
      `<Project "X">`,
      "metric",
      quantities,
      cutList,
      { ...EMPTY_UNIT_PRICES, boardPerUnit: "20" },
      "2026-12-30T12:00:00.000Z",
    );

    const csv = serializeMaterialsCsv(report);
    expect(csv).toContain("Section,Item,Quantity,Unit,UnitPrice,EstimatedCost,Details,Notes");
    expect(csv).toContain(PRICE_ESTIMATE_NOTE);
    expect(csv).toContain('Board #1 (2.40 m): =Joist ""A"", <script>');

    const md = serializeMaterialsMarkdown(report);
    expect(md).toContain("# Material & Cut-List Report — <Project \"X\">");
    expect(md).toContain(`> ${PRICE_ESTIMATE_NOTE}`);
    expect(md).toContain("## 1D Board Cut List");

    const html = serializeMaterialsPrintableHtml(report);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;Project &quot;X&quot;&gt;");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain(PRICE_ESTIMATE_NOTE);
  });
});
