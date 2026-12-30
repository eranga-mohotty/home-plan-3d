import {
  calculateFloorAreaQuantity,
  calculatePerimeterQuantity,
  calculateWallPaintQuantity,
  DEFAULT_PAINT_COATS,
  DEFAULT_PAINT_COVERAGE_SQ_M_PER_LITER,
  DEFAULT_WASTE_PERCENT,
  EPSILON,
  GeometryError,
  metersToFeet,
  optimizeBoardCutList,
  type CutListResult,
  type CutRequirement,
  type FloorAreaQuantityResult,
  type GeometryErrorCode,
  type OptimizedBoard,
  type PerimeterQuantityResult,
  type WallPaintQuantityResult,
} from "@hometwin/geometry-core";
import type { RoomArea, UnitSystem, Wall } from "@hometwin/shared-schemas";

export const PRICE_ESTIMATE_NOTE = "User-entered estimate — not a live supplier quote";
export const DEFAULT_STOCK_LENGTHS_TEXT = "2.4, 3.6, 4.8";
export const DEFAULT_KERF_TEXT = "0.003";
export const DEFAULT_END_TRIM_TEXT = "0.01";
export const DIAGRAM_VIEWBOX_WIDTH = 600;
export const DIAGRAM_BAR_PAD_X = 12;
export const DIAGRAM_BAR_WIDTH = DIAGRAM_VIEWBOX_WIDTH - DIAGRAM_BAR_PAD_X * 2;
export const DIAGRAM_BAR_Y = 14;
export const DIAGRAM_BAR_HEIGHT = 34;

export interface QuantityOptionsDraft {
  coats: string;
  coverageSqMPerLiter: string;
  wastePercent: string;
  paintPackSizeLiters: string;
  floorPackAreaSqM: string;
  perimeterStockLengthMeters: string;
}

export interface CutRowDraft {
  id: string;
  label: string;
  lengthMeters: string;
  quantity: string;
}

export interface CutListDraft {
  stockLengthsText: string;
  kerfMeters: string;
  endTrimMeters: string;
  cuts: CutRowDraft[];
}

export interface MaterialUnitPricesDraft {
  paintPerLiter: string;
  flooringPerSqM: string;
  perimeterPerMeter: string;
  boardPerUnit: string;
}

export interface QuantitiesComputation {
  paint: WallPaintQuantityResult | null;
  flooring: FloorAreaQuantityResult | null;
  perimeter: PerimeterQuantityResult | null;
  errors: string[];
  assumptions: string[];
}

export interface CutListComputation {
  result: CutListResult | null;
  errorCode: GeometryErrorCode | null;
  errorMessage: string | null;
}

export type DiagramSegmentKind = "left_trim" | "cut" | "kerf" | "offcut" | "right_trim";

export interface BoardDiagramSegment {
  kind: DiagramSegmentKind;
  key: string;
  label: string;
  startMeters: number;
  lengthMeters: number;
  x: number;
  width: number;
  startPct: number;
  widthPct: number;
  cutIndex: number | null;
  tooltip: string;
}

export interface BoardDiagramLayout {
  boardIndex: number;
  stockLengthMeters: number;
  barX: number;
  barY: number;
  barWidth: number;
  barHeight: number;
  segments: BoardDiagramSegment[];
}

export interface PricedLineItem {
  id: "paint" | "flooring" | "perimeter" | "boards";
  label: string;
  quantity: number;
  unit: string;
  unitPrice: number | null;
  estimatedCost: number | null;
  formula: string;
}

export interface PricingSummary {
  lines: PricedLineItem[];
  totalCost: number | null;
  enteredCount: number;
  missingCount: number;
  isPartial: boolean;
  errors: string[];
  note: string;
}

export interface MaterialsReportData {
  projectName: string;
  generatedAt: string;
  displayUnitSystem: UnitSystem;
  quantities: QuantitiesComputation;
  cutList: CutListComputation;
  pricing: PricingSummary;
  assumptions: string[];
}

export const DEFAULT_QUANTITY_OPTIONS: QuantityOptionsDraft = {
  coats: String(DEFAULT_PAINT_COATS),
  coverageSqMPerLiter: String(DEFAULT_PAINT_COVERAGE_SQ_M_PER_LITER),
  wastePercent: String(DEFAULT_WASTE_PERCENT),
  paintPackSizeLiters: "",
  floorPackAreaSqM: "",
  perimeterStockLengthMeters: "",
};

export const EMPTY_UNIT_PRICES: MaterialUnitPricesDraft = {
  paintPerLiter: "",
  flooringPerSqM: "",
  perimeterPerMeter: "",
  boardPerUnit: "",
};

export function createEmptyCutRow(id: string): CutRowDraft {
  return { id, label: "", lengthMeters: "", quantity: "1" };
}

export function createDefaultCutListDraft(): CutListDraft {
  return {
    stockLengthsText: DEFAULT_STOCK_LENGTHS_TEXT,
    kerfMeters: DEFAULT_KERF_TEXT,
    endTrimMeters: DEFAULT_END_TRIM_TEXT,
    cuts: [createEmptyCutRow("cut-1")],
  };
}

function parseOptionalNumber(raw: string, label: string, min: number, allowZero: boolean, integer = false): { value: number | undefined; error: string | null } {
  const trimmed = raw.trim();
  if (trimmed === "") return { value: undefined, error: null };
  const num = Number(trimmed);
  const outOfRange = allowZero ? num < min : num <= min;
  if (!Number.isFinite(num) || outOfRange || (integer && !Number.isInteger(num))) {
    const rule = integer ? "a positive integer" : allowZero ? `a finite number >= ${min}` : `a finite number > ${min}`;
    return { value: undefined, error: `${label} must be ${rule}.` };
  }
  return { value: num, error: null };
}

export function parseUnitPrice(raw: string): { value: number | null; error: string | null } {
  const parsed = parseOptionalNumber(raw, "Unit price", 0, true);
  return { value: parsed.value ?? null, error: parsed.error };
}

export function calculateLineCost(quantity: number | null, rawUnitPrice: string): number | null {
  if (quantity === null || !Number.isFinite(quantity) || quantity < 0) return null;
  const { value, error } = parseUnitPrice(rawUnitPrice);
  if (error !== null || value === null) return null;
  return quantity * value;
}

export function formatCost(cost: number | null): string {
  return cost === null ? "Enter unit price" : cost.toFixed(2);
}

export function formatLength(meters: number, unitSystem: UnitSystem): string {
  if (unitSystem === "imperial") return `${metersToFeet(meters).toFixed(2)} ft`;
  return `${meters.toFixed(2)} m`;
}

export function formatArea(sqMeters: number, unitSystem: UnitSystem): string {
  if (unitSystem === "imperial") {
    const factor = metersToFeet(1);
    return `${(sqMeters * factor * factor).toFixed(2)} ft²`;
  }
  return `${sqMeters.toFixed(2)} m²`;
}

export function computeMaterialsQuantities(
  walls: readonly Wall[],
  rooms: readonly RoomArea[],
  draft: QuantityOptionsDraft,
): QuantitiesComputation {
  const errors: string[] = [];
  const coats = parseOptionalNumber(draft.coats, "Coats", 0, false, true);
  const coverage = parseOptionalNumber(draft.coverageSqMPerLiter, "Coverage (m²/L)", 0, false);
  const waste = parseOptionalNumber(draft.wastePercent, "Waste (%)", 0, true);
  const paintPack = parseOptionalNumber(draft.paintPackSizeLiters, "Paint pack size (L)", 0, false);
  const floorPack = parseOptionalNumber(draft.floorPackAreaSqM, "Floor pack area (m²)", 0, false);
  const perimeterStock = parseOptionalNumber(draft.perimeterStockLengthMeters, "Trim stock length (m)", 0, false);

  for (const field of [coats, coverage, waste, paintPack, floorPack, perimeterStock]) {
    if (field.error) errors.push(field.error);
  }
  if (errors.length > 0) {
    return { paint: null, flooring: null, perimeter: null, errors, assumptions: [] };
  }

  try {
    const paint = calculateWallPaintQuantity(walls, {
      coats: coats.value,
      coverageSqMPerLiter: coverage.value,
      wastePercent: waste.value,
      roundUpToPackSize: paintPack.value,
    });
    const flooring = calculateFloorAreaQuantity(rooms, {
      wastePercent: waste.value,
      packAreaSqM: floorPack.value,
    });
    const perimeter = calculatePerimeterQuantity(rooms, {
      wastePercent: waste.value,
      stockLengthMeters: perimeterStock.value,
    });
    const assumptions = Array.from(new Set([...paint.assumptions, ...flooring.assumptions, ...perimeter.assumptions]));
    return { paint, flooring, perimeter, errors: [], assumptions };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unable to calculate material quantities.";
    return { paint: null, flooring: null, perimeter: null, errors: [message], assumptions: [] };
  }
}

export function parseStockLengths(raw: string): { lengths: number[]; error: string | null } {
  const tokens = raw.split(/[\s,;]+/).map((t) => t.trim()).filter((t) => t.length > 0);
  if (tokens.length === 0) return { lengths: [], error: "Enter at least one positive stock length (m)." };
  const lengths: number[] = [];
  for (const token of tokens) {
    const value = Number(token);
    if (!Number.isFinite(value) || value <= 0) {
      return { lengths: [], error: `Invalid stock length "${token}". Use positive numbers in meters.` };
    }
    lengths.push(value);
  }
  return { lengths, error: null };
}

export function parseCutRows(rows: readonly CutRowDraft[]): { cuts: CutRequirement[]; error: string | null } {
  const cuts: CutRequirement[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const label = row.label.trim();
    const lenRaw = row.lengthMeters.trim();
    const qtyRaw = row.quantity.trim();
    if (lenRaw === "" && label === "") continue;
    if (lenRaw === "") return { cuts: [], error: `Enter a positive length (m) for "${label || `Cut ${i + 1}`}".` };
    const len = parseOptionalNumber(lenRaw, `Cut "${label || i + 1}" length`, 0, false);
    if (len.error || len.value === undefined) return { cuts: [], error: len.error };
    const qty = parseOptionalNumber(qtyRaw === "" ? "1" : qtyRaw, `Cut "${label || i + 1}" quantity`, 0, false, true);
    if (qty.error || qty.value === undefined) return { cuts: [], error: qty.error };
    cuts.push({ label: label || `Cut ${i + 1}`, lengthMeters: len.value, quantity: qty.value });
  }
  return { cuts, error: null };
}

export function computeCutListPlan(draft: CutListDraft): CutListComputation {
  const stocks = parseStockLengths(draft.stockLengthsText);
  if (stocks.error) return { result: null, errorCode: "ERR_VALIDATION", errorMessage: stocks.error };
  const kerf = parseOptionalNumber(draft.kerfMeters, "Kerf (m)", 0, true);
  if (kerf.error) return { result: null, errorCode: "ERR_VALIDATION", errorMessage: kerf.error };
  const trim = parseOptionalNumber(draft.endTrimMeters, "End trim (m)", 0, true);
  if (trim.error) return { result: null, errorCode: "ERR_VALIDATION", errorMessage: trim.error };
  const parsedCuts = parseCutRows(draft.cuts);
  if (parsedCuts.error) return { result: null, errorCode: "ERR_VALIDATION", errorMessage: parsedCuts.error };

  try {
    const result = optimizeBoardCutList({
      stockLengthsMeters: stocks.lengths,
      cuts: parsedCuts.cuts,
      kerfMeters: kerf.value ?? 0,
      endTrimMeters: trim.value ?? 0,
    });
    return { result, errorCode: null, errorMessage: null };
  } catch (err) {
    if (err instanceof GeometryError) {
      return { result: null, errorCode: err.code, errorMessage: err.message };
    }
    return { result: null, errorCode: "ERR_VALIDATION", errorMessage: err instanceof Error ? err.message : "Cut-list error." };
  }
}

function makeSegment(
  board: OptimizedBoard,
  kind: DiagramSegmentKind,
  key: string,
  label: string,
  startMeters: number,
  lengthMeters: number,
  cutIndex: number | null,
  tooltip: string,
): BoardDiagramSegment {
  const scale = board.stockLengthMeters > 0 ? DIAGRAM_BAR_WIDTH / board.stockLengthMeters : 0;
  const pctScale = board.stockLengthMeters > 0 ? 100 / board.stockLengthMeters : 0;
  return {
    kind, key, label, startMeters, lengthMeters, cutIndex, tooltip,
    x: DIAGRAM_BAR_PAD_X + startMeters * scale,
    width: Math.max(0, lengthMeters * scale),
    startPct: startMeters * pctScale,
    widthPct: lengthMeters * pctScale,
  };
}

/** Converts an `OptimizedBoard` into scaled SVG segment geometry (`[leftTrim][cuts/kerfs][offcut][rightTrim]`). */
export function buildBoardDiagramLayout(board: OptimizedBoard): BoardDiagramLayout {
  const segments: BoardDiagramSegment[] = [];
  const perEndTrim = board.endTrimMeters / 2;
  if (perEndTrim > EPSILON) {
    segments.push(makeSegment(board, "left_trim", `lt-${board.boardIndex}`, "Trim", 0, perEndTrim, null, `Left end trim: ${perEndTrim.toFixed(3)} m`));
  }

  let cursor = perEndTrim;
  for (let i = 0; i < board.cuts.length; i++) {
    const cut = board.cuts[i];
    if (!cut) continue;
    const kerfGap = cut.startOffsetMeters - cursor;
    if (kerfGap > EPSILON) {
      segments.push(makeSegment(board, "kerf", `k-${board.boardIndex}-${i}`, "Kerf", cursor, kerfGap, null, `Saw kerf: ${(kerfGap * 1000).toFixed(1)} mm (${kerfGap.toFixed(4)} m)`));
    }
    segments.push(makeSegment(board, "cut", `c-${board.boardIndex}-${i}`, cut.label, cut.startOffsetMeters, cut.lengthMeters, i, `${cut.label}: ${cut.lengthMeters.toFixed(3)} m @ ${cut.startOffsetMeters.toFixed(3)} m`));
    cursor = cut.startOffsetMeters + cut.lengthMeters;
  }

  if (board.offcutMeters > EPSILON) {
    segments.push(makeSegment(board, "offcut", `off-${board.boardIndex}`, "Offcut", cursor, board.offcutMeters, null, `Offcut: ${board.offcutMeters.toFixed(3)} m`));
    cursor += board.offcutMeters;
  }
  if (perEndTrim > EPSILON) {
    segments.push(makeSegment(board, "right_trim", `rt-${board.boardIndex}`, "Trim", board.stockLengthMeters - perEndTrim, perEndTrim, null, `Right end trim: ${perEndTrim.toFixed(3)} m`));
  }
  return {
    boardIndex: board.boardIndex,
    stockLengthMeters: board.stockLengthMeters,
    barX: DIAGRAM_BAR_PAD_X,
    barY: DIAGRAM_BAR_Y,
    barWidth: DIAGRAM_BAR_WIDTH,
    barHeight: DIAGRAM_BAR_HEIGHT,
    segments,
  };
}

export function buildPricingSummary(
  quantities: QuantitiesComputation,
  cutList: CutListComputation,
  prices: MaterialUnitPricesDraft,
): PricingSummary {
  const errors: string[] = [];
  const candidates: Array<{ id: PricedLineItem["id"]; label: string; quantity: number | null; unit: string; rawPrice: string; formula: string }> = [
    { id: "paint", label: "Wall paint", quantity: quantities.paint ? quantities.paint.adjustedLiters : null, unit: "L", rawPrice: prices.paintPerLiter, formula: quantities.paint?.formulaBreakdown ?? "" },
    { id: "flooring", label: "Flooring area", quantity: quantities.flooring ? quantities.flooring.adjustedAreaSqM : null, unit: "m²", rawPrice: prices.flooringPerSqM, formula: quantities.flooring?.formulaBreakdown ?? "" },
    { id: "perimeter", label: "Perimeter trim", quantity: quantities.perimeter ? quantities.perimeter.adjustedLengthMeters : null, unit: "m", rawPrice: prices.perimeterPerMeter, formula: quantities.perimeter?.formulaBreakdown ?? "" },
    { id: "boards", label: "Stock boards", quantity: cutList.result && cutList.result.totalBoards > 0 ? cutList.result.totalBoards : null, unit: "board", rawPrice: prices.boardPerUnit, formula: cutList.result ? `${cutList.result.algorithm}: ${cutList.result.totalBoards} boards (${cutList.result.totalStockMeters.toFixed(2)} m stock)` : "" },
  ];

  const lines: PricedLineItem[] = [];
  let sum = 0;
  let enteredCount = 0;
  let missingCount = 0;
  for (const item of candidates) {
    if (item.quantity === null) continue;
    const parsed = parseUnitPrice(item.rawPrice);
    if (parsed.error) errors.push(`${item.label}: ${parsed.error}`);
    const estimatedCost = parsed.error === null && parsed.value !== null ? item.quantity * parsed.value : null;
    if (estimatedCost !== null) { sum += estimatedCost; enteredCount++; } else missingCount++;
    lines.push({ id: item.id, label: item.label, quantity: item.quantity, unit: item.unit, unitPrice: parsed.value, estimatedCost, formula: item.formula });
  }
  return {
    lines,
    totalCost: enteredCount > 0 ? sum : null,
    enteredCount,
    missingCount,
    isPartial: enteredCount > 0 && missingCount > 0,
    errors,
    note: PRICE_ESTIMATE_NOTE,
  };
}

export function buildMaterialsReportData(
  projectName: string,
  displayUnitSystem: UnitSystem,
  quantities: QuantitiesComputation,
  cutList: CutListComputation,
  prices: MaterialUnitPricesDraft,
  generatedAt = new Date().toISOString(),
): MaterialsReportData {
  const pricing = buildPricingSummary(quantities, cutList, prices);
  const assumptions = [...quantities.assumptions, PRICE_ESTIMATE_NOTE];
  if (cutList.result) {
    assumptions.push("1D cut list uses Best-Fit Decreasing (BFD_heuristic); verify blade kerf and grain/defect allowance before cutting.");
  }
  return { projectName, generatedAt, displayUnitSystem, quantities, cutList, pricing, assumptions: Array.from(new Set(assumptions)) };
}

/** RFC 4180 CSV escaping with formula-injection neutralization for spreadsheet apps. */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const neutralized = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(neutralized) || neutralized !== value ? `"${neutralized.replaceAll('"', '""')}"` : neutralized;
}

export function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function serializeMaterialsCsv(report: MaterialsReportData): string {
  const rows: Array<Array<string | number | null>> = [
    ["Section", "Item", "Quantity", "Unit", "UnitPrice", "EstimatedCost", "Details", "Notes"],
  ];
  for (const line of report.pricing.lines) {
    rows.push(["Summary", line.label, Number(line.quantity.toFixed(4)), line.unit, line.unitPrice, line.estimatedCost !== null ? Number(line.estimatedCost.toFixed(2)) : null, line.formula, report.pricing.note]);
  }
  for (const wall of report.quantities.paint?.perWall ?? []) {
    rows.push(["WallPaint", wall.wallId, Number(wall.netAreaSqM.toFixed(4)), "m²", null, null, `gross=${wall.grossAreaSqM.toFixed(3)} m²; openings=${wall.openingAreaSqM.toFixed(3)} m²`, "One face net area"]);
  }
  for (const room of report.quantities.flooring?.perRoom ?? []) {
    rows.push(["FloorArea", room.name, Number(room.areaSqM.toFixed(4)), "m²", null, null, room.roomId, "Closed boundary"]);
  }
  for (const room of report.quantities.perimeter?.perRoom ?? []) {
    rows.push(["Perimeter", room.name, Number(room.perimeterMeters.toFixed(4)), "m", null, null, room.roomId, "Full perimeter"]);
  }
  if (report.cutList.result) {
    const cl = report.cutList.result;
    rows.push(["CutListSummary", "Total stock", Number(cl.totalStockMeters.toFixed(4)), "m", null, null, `boards=${cl.totalBoards}; used=${cl.totalUsedMeters.toFixed(3)}; kerf=${cl.totalKerfMeters.toFixed(4)}; trim=${cl.totalEndTrimMeters.toFixed(3)}; offcut=${cl.totalOffcutMeters.toFixed(3)}; waste=${cl.wastePercent.toFixed(2)}%`, cl.algorithm]);
    for (const board of cl.boards) {
      for (const cut of board.cuts) {
        rows.push(["CutListBoard", `Board #${board.boardIndex + 1} (${board.stockLengthMeters.toFixed(2)} m): ${cut.label}`, Number(cut.lengthMeters.toFixed(4)), "m", null, null, `offset=${cut.startOffsetMeters.toFixed(4)} m`, `offcut=${board.offcutMeters.toFixed(4)} m`]);
      }
    }
  }
  for (const note of report.assumptions) rows.push(["Assumption", "Note", null, "", null, null, note, ""]);
  return rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(",")).join("\n");
}

export function serializeMaterialsMarkdown(report: MaterialsReportData): string {
  const lines = [
    `# Material & Cut-List Report — ${report.projectName}`,
    "",
    `Generated: ${report.generatedAt}`,
    `> ${report.pricing.note}`,
    "",
    "## Quantities & User-Entered Cost Estimate",
    "",
    "| Item | Quantity | Unit | Unit Price | Estimated Cost |",
    "| --- | ---: | --- | ---: | ---: |",
  ];
  for (const line of report.pricing.lines) {
    const unitPrice = line.unitPrice === null ? "—" : line.unitPrice.toFixed(2);
    lines.push(`| ${line.label} | ${line.quantity.toFixed(2)} | ${line.unit} | ${unitPrice} | ${formatCost(line.estimatedCost)} |`);
  }
  lines.push("", `**Total Estimated Cost:** ${formatCost(report.pricing.totalCost)}${report.pricing.isPartial ? " (partial — missing unit prices omitted)" : ""}`);
  if (report.cutList.result) {
    const cl = report.cutList.result;
    lines.push("", "## 1D Board Cut List", "", `Boards: **${cl.totalBoards}** | Stock: **${cl.totalStockMeters.toFixed(2)} m** | Used: **${cl.totalUsedMeters.toFixed(2)} m** | Waste: **${cl.wastePercent.toFixed(2)}%**`, "");
    for (const board of cl.boards) {
      const cutsText = board.cuts.map((c) => `${c.label} (${c.lengthMeters.toFixed(3)} m @ ${c.startOffsetMeters.toFixed(3)} m)`).join(", ");
      lines.push(`- **Board #${board.boardIndex + 1} (${board.stockLengthMeters.toFixed(2)} m):** ${cutsText}; offcut ${board.offcutMeters.toFixed(3)} m; kerf ${board.kerfLossMeters.toFixed(4)} m; trim ${board.endTrimMeters.toFixed(3)} m`);
    }
  }
  lines.push("", "## Assumptions & Notes", "", ...report.assumptions.map((a) => `- ${a}`));
  return lines.join("\n");
}

export function serializeMaterialsPrintableHtml(report: MaterialsReportData): string {
  const summaryRows = report.pricing.lines.map((line) =>
    `<tr><td>${escapeHtml(line.label)}</td><td>${line.quantity.toFixed(2)} ${escapeHtml(line.unit)}</td><td>${line.unitPrice === null ? "—" : line.unitPrice.toFixed(2)}</td><td>${escapeHtml(formatCost(line.estimatedCost))}</td><td>${escapeHtml(line.formula)}</td></tr>`,
  ).join("");
  const boardBlocks = (report.cutList.result?.boards ?? []).map((board) => {
    const layout = buildBoardDiagramLayout(board);
    const barDivs = layout.segments.map((seg) =>
      `<span class="seg seg-${escapeHtml(seg.kind)}" style="left:${seg.startPct.toFixed(3)}%;width:${Math.max(seg.widthPct, seg.kind === "kerf" ? 0.4 : 0).toFixed(3)}%" title="${escapeHtml(seg.tooltip)}"></span>`,
    ).join("");
    const cuts = board.cuts.map((c) => `${escapeHtml(c.label)} (${c.lengthMeters.toFixed(3)} m)`).join(", ");
    return `<div class="board"><strong>Board #${board.boardIndex + 1} — ${board.stockLengthMeters.toFixed(2)} m</strong> (offcut ${board.offcutMeters.toFixed(3)} m)<div class="bar">${barDivs}</div><div class="cuts">${cuts}</div></div>`;
  }).join("");
  const assumptionsHtml = report.assumptions.map((a) => `<li>${escapeHtml(a)}</li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>${escapeHtml(report.projectName)} — Material Report</title><style>body{font-family:system-ui,sans-serif;color:#0f172a;margin:24px;line-height:1.45}h1,h2{margin:0 0 8px}p.note{background:#fff7ed;border:1px solid #fdba74;padding:8px 12px;border-radius:6px;font-size:13px}table{width:100%;border-collapse:collapse;margin:12px 0;font-size:13px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;vertical-align:top}.board{margin:12px 0;page-break-inside:avoid}.bar{position:relative;height:22px;background:#f1f5f9;border:1px solid #94a3b8;margin:4px 0}.seg{position:absolute;top:0;bottom:0}.seg-cut{background:#0284c7;border-right:1px solid #fff}.seg-kerf{background:#0f172a}.seg-left_trim,.seg-right_trim{background:#94a3b8}.seg-offcut{background:#e2e8f0}.cuts{font-size:12px;color:#334155}@media print{body{margin:10mm}}</style></head><body><h1>Material &amp; Cut-List Report — ${escapeHtml(report.projectName)}</h1><p>Generated: ${escapeHtml(report.generatedAt)}</p><p class="note">${escapeHtml(report.pricing.note)}</p><h2>Quantities &amp; Cost Estimate</h2><table><thead><tr><th>Item</th><th>Quantity</th><th>Unit Price</th><th>Estimated Cost</th><th>Formula</th></tr></thead><tbody>${summaryRows}</tbody></table><p><strong>Total Estimated Cost:</strong> ${escapeHtml(formatCost(report.pricing.totalCost))}${report.pricing.isPartial ? " (partial)" : ""}</p>${boardBlocks ? `<h2>1D Board Cut List</h2>${boardBlocks}` : ""}<h2>Assumptions &amp; Notes</h2><ul>${assumptionsHtml}</ul></body></html>`;
}

export function sanitizeFilenamePart(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "hometwin-materials";
}

export function triggerFileDownload(content: string, filename: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
}
