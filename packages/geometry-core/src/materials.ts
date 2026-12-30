import type { MeasurementMetadata, RoomArea, Wall } from "@hometwin/shared-schemas";
import { GeometryError, polygonArea, polygonPerimeter } from "./polygon.js";
import { EPSILON } from "./units.js";
import { buildWallSegments } from "./wall-segments.js";

export const DEFAULT_PAINT_COATS = 2;
export const DEFAULT_PAINT_COVERAGE_SQ_M_PER_LITER = 10;
export const DEFAULT_WASTE_PERCENT = 0;

export type MaterialTargetType = "wall_area" | "floor_area" | "perimeter_linear";
export type MaterialQuantityUnit = "m2" | "m";
export type MaterialRoundingRule = "ceil" | "nearest" | "none";

export interface WallPaintBreakdownItem {
  readonly wallId: string;
  readonly grossAreaSqM: number;
  readonly openingAreaSqM: number;
  readonly netAreaSqM: number;
}
export interface WallPaintQuantityOptions {
  readonly coats?: number;
  readonly coverageSqMPerLiter?: number;
  readonly wastePercent?: number;
  readonly roundUpToPackSize?: number;
}
export interface WallPaintQuantityResult {
  readonly grossAreaSqM: number;
  readonly openingAreaSqM: number;
  readonly netAreaSqM: number;
  readonly coats: number;
  readonly totalPaintAreaSqM: number;
  readonly coverageSqMPerLiter: number;
  readonly wastePercent: number;
  readonly baseLiters: number;
  readonly wasteLiters: number;
  readonly adjustedLiters: number;
  readonly packSizeLiters?: number;
  readonly packsRequired?: number;
  readonly totalPackLiters?: number;
  readonly unit: "L";
  readonly perWall: readonly WallPaintBreakdownItem[];
  readonly formulaBreakdown: string;
  readonly assumptions: readonly string[];
}
export interface RoomAreaBreakdownItem {
  readonly roomId: string;
  readonly name: string;
  readonly areaSqM: number;
}
export interface FloorAreaQuantityOptions {
  readonly wastePercent?: number;
  readonly packAreaSqM?: number;
}
export interface FloorAreaQuantityResult {
  readonly baseAreaSqM: number;
  readonly wastePercent: number;
  readonly wasteAreaSqM: number;
  readonly adjustedAreaSqM: number;
  readonly packAreaSqM?: number;
  readonly packsRequired?: number;
  readonly totalPackAreaSqM?: number;
  readonly unit: "m2";
  readonly perRoom: readonly RoomAreaBreakdownItem[];
  readonly formulaBreakdown: string;
  readonly assumptions: readonly string[];
}
export interface RoomPerimeterBreakdownItem {
  readonly roomId: string;
  readonly name: string;
  readonly perimeterMeters: number;
}
export interface PerimeterQuantityOptions {
  readonly wastePercent?: number;
  readonly stockLengthMeters?: number;
}
export interface PerimeterQuantityResult {
  readonly baseLengthMeters: number;
  readonly wastePercent: number;
  readonly wasteLengthMeters: number;
  readonly adjustedLengthMeters: number;
  readonly stockLengthMeters?: number;
  readonly unitsRequired?: number;
  readonly totalStockLengthMeters?: number;
  readonly unit: "m";
  readonly perRoom: readonly RoomPerimeterBreakdownItem[];
  readonly formulaBreakdown: string;
  readonly assumptions: readonly string[];
}
interface MaterialEstimateBaseInput {
  readonly wastePercent: number;
  readonly coveragePerUnit?: number;
  readonly packSize?: number;
  readonly roundingRule?: MaterialRoundingRule;
}
export type MaterialEstimateInput =
  | (MaterialEstimateBaseInput & { readonly targetType: "wall_area"; readonly walls: readonly Wall[] })
  | (MaterialEstimateBaseInput & {
      readonly targetType: "floor_area" | "perimeter_linear";
      readonly rooms: readonly RoomArea[];
    });
export interface MaterialEstimateResult {
  readonly targetType: MaterialTargetType;
  readonly baseQuantity: number;
  readonly unit: MaterialQuantityUnit;
  readonly wastePercent: number;
  readonly wasteQuantity: number;
  readonly adjustedQuantity: number;
  readonly unitsRequired?: number;
  readonly formulaBreakdown: string;
  readonly assumptions: readonly string[];
}

const UNRELIABLE_SOURCES = new Set<MeasurementMetadata["sourceType"]>(["assumed", "inferred", "unknown"]);

function assertNonNegativeFinite(value: number, field: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new GeometryError("ERR_VALIDATION", `${field} must be a finite non-negative number`, field);
  }
}

function assertPositiveFinite(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new GeometryError("ERR_VALIDATION", `${field} must be a finite positive number`, field);
  }
}

function assertPositiveInteger(value: number, field: string): void {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    throw new GeometryError("ERR_VALIDATION", `${field} must be a positive integer`, field);
  }
}

function ceilWithTolerance(value: number): number {
  if (value <= 0) return 0;
  const ceiled = Math.ceil(value - EPSILON);
  return ceiled <= 0 ? 1 : ceiled;
}

function applyRounding(rawUnits: number, rule: MaterialRoundingRule): number {
  if (rule === "ceil") return ceilWithTolerance(rawUnits);
  if (rule === "nearest") {
    const rounded = Math.round(rawUnits);
    return rounded === 0 ? 0 : rounded;
  }
  return rawUnits === 0 ? 0 : rawUnits;
}

function fmt(value: number): string {
  const normalized = Math.abs(Number(value.toFixed(4))) === 0 ? 0 : Number(value.toFixed(4));
  const text = String(normalized);
  const dot = text.indexOf(".");
  if (dot === -1) return `${text}.00`;
  return text.length - dot - 1 < 2 ? `${text}0` : text;
}

function provenanceNote(
  items: readonly { readonly id: string; readonly measurement: MeasurementMetadata }[],
  label: string,
): string | null {
  const flagged: string[] = [];
  for (const item of items) {
    const { sourceType, verifiedByUser } = item.measurement;
    if (UNRELIABLE_SOURCES.has(sourceType)) flagged.push(`${item.id} (${sourceType})`);
    else if (!verifiedByUser) flagged.push(`${item.id} (unverified ${sourceType})`);
  }
  return flagged.length === 0
    ? null
    : `Includes unverified ${label} measurement(s): ${flagged.join(", ")}. Confirm on site before ordering.`;
}

function summarizeWalls(walls: readonly Wall[]): {
  perWall: WallPaintBreakdownItem[];
  grossAreaSqM: number;
  openingAreaSqM: number;
  netAreaSqM: number;
} {
  let grossAreaSqM = 0;
  let openingAreaSqM = 0;
  let netAreaSqM = 0;
  const perWall = walls.map((wall) => {
    const seg = buildWallSegments(wall);
    grossAreaSqM += seg.grossAreaSqM;
    openingAreaSqM += seg.openingAreaSqM;
    netAreaSqM += seg.netAreaSqM;
    return {
      wallId: seg.wallId,
      grossAreaSqM: seg.grossAreaSqM,
      openingAreaSqM: seg.openingAreaSqM,
      netAreaSqM: seg.netAreaSqM,
    };
  });
  return { perWall, grossAreaSqM, openingAreaSqM, netAreaSqM };
}

function wasteLine(base: number, wastePercent: number, unit: string): {
  waste: number;
  adjusted: number;
  text: string;
} {
  const waste = base * (wastePercent / 100);
  const adjusted = base + waste;
  return {
    waste,
    adjusted,
    text: `${fmt(base)} ${unit} + ${fmt(wastePercent)}% waste (${fmt(waste)} ${unit}) = ${fmt(adjusted)} ${unit}`,
  };
}

/** Deterministic wall paint takeoff using net solid wall area from `buildWallSegments`. */
export function calculateWallPaintQuantity(
  walls: readonly Wall[],
  options: WallPaintQuantityOptions = {},
): WallPaintQuantityResult {
  const coats = options.coats ?? DEFAULT_PAINT_COATS;
  const coverageSqMPerLiter = options.coverageSqMPerLiter ?? DEFAULT_PAINT_COVERAGE_SQ_M_PER_LITER;
  const wastePercent = options.wastePercent ?? DEFAULT_WASTE_PERCENT;
  const packSizeLiters = options.roundUpToPackSize;
  assertPositiveInteger(coats, "coats");
  assertPositiveFinite(coverageSqMPerLiter, "coverageSqMPerLiter");
  assertNonNegativeFinite(wastePercent, "wastePercent");
  if (packSizeLiters !== undefined) assertPositiveFinite(packSizeLiters, "roundUpToPackSize");

  const { perWall, grossAreaSqM, openingAreaSqM, netAreaSqM } = summarizeWalls(walls);
  const totalPaintAreaSqM = netAreaSqM * coats;
  const baseLiters = totalPaintAreaSqM / coverageSqMPerLiter;
  const { waste: wasteLiters, adjusted: adjustedLiters, text: wasteText } = wasteLine(baseLiters, wastePercent, "L");
  const assumptions = [
    "Computed for one face per wall using net area (gross wall area minus openings); include opposite faces separately if painting both sides.",
  ];
  if (options.coats === undefined) assumptions.push(`Defaulted to ${DEFAULT_PAINT_COATS} coats.`);
  if (options.coverageSqMPerLiter === undefined) {
    assumptions.push(`Defaulted paint coverage to ${fmt(DEFAULT_PAINT_COVERAGE_SQ_M_PER_LITER)} m2/L; verify product datasheet.`);
  }
  if (options.wastePercent === undefined) assumptions.push("Defaulted wastePercent to 0.00%.");
  const note = provenanceNote(walls, "wall");
  if (note !== null) assumptions.push(note);

  let formulaBreakdown =
    `net area = ${fmt(grossAreaSqM)} - ${fmt(openingAreaSqM)} = ${fmt(netAreaSqM)} m2; ` +
    `${fmt(netAreaSqM)} m2 x ${coats} coats = ${fmt(totalPaintAreaSqM)} m2; ` +
    `${fmt(totalPaintAreaSqM)} m2 / ${fmt(coverageSqMPerLiter)} m2/L = ${wasteText}`;
  const result: WallPaintQuantityResult = {
    grossAreaSqM, openingAreaSqM, netAreaSqM, coats, totalPaintAreaSqM, coverageSqMPerLiter,
    wastePercent, baseLiters, wasteLiters, adjustedLiters, unit: "L", perWall, formulaBreakdown, assumptions,
  };
  if (packSizeLiters === undefined) return result;
  const packsRequired = ceilWithTolerance(adjustedLiters / packSizeLiters);
  const totalPackLiters = packsRequired * packSizeLiters;
  formulaBreakdown += `; ceil(${fmt(adjustedLiters)} L / ${fmt(packSizeLiters)} L/pack) = ${packsRequired} packs (${fmt(totalPackLiters)} L total)`;
  return { ...result, packSizeLiters, packsRequired, totalPackLiters, formulaBreakdown };
}

/** Deterministic floor/surface quantity takeoff summing `polygonArea(room.boundary)`. */
export function calculateFloorAreaQuantity(
  rooms: readonly RoomArea[],
  options: FloorAreaQuantityOptions = {},
): FloorAreaQuantityResult {
  const wastePercent = options.wastePercent ?? DEFAULT_WASTE_PERCENT;
  const packAreaSqM = options.packAreaSqM;
  assertNonNegativeFinite(wastePercent, "wastePercent");
  if (packAreaSqM !== undefined) assertPositiveFinite(packAreaSqM, "packAreaSqM");

  let baseAreaSqM = 0;
  const perRoom = rooms.map((room) => {
    const areaSqM = polygonArea(room.boundary);
    baseAreaSqM += areaSqM;
    return { roomId: room.id, name: room.name, areaSqM };
  });
  const { waste: wasteAreaSqM, adjusted: adjustedAreaSqM, text } = wasteLine(baseAreaSqM, wastePercent, "m2");
  const assumptions = [
    "Computed from closed room boundary polygons without subtracting built-in fixtures or interior cutouts.",
  ];
  if (options.wastePercent === undefined) assumptions.push("Defaulted wastePercent to 0.00%.");
  const note = provenanceNote(rooms, "room");
  if (note !== null) assumptions.push(note);

  let formulaBreakdown = text;
  const result: FloorAreaQuantityResult = {
    baseAreaSqM, wastePercent, wasteAreaSqM, adjustedAreaSqM, unit: "m2", perRoom, formulaBreakdown, assumptions,
  };
  if (packAreaSqM === undefined) return result;
  const packsRequired = ceilWithTolerance(adjustedAreaSqM / packAreaSqM);
  const totalPackAreaSqM = packsRequired * packAreaSqM;
  formulaBreakdown += `; ceil(${fmt(adjustedAreaSqM)} m2 / ${fmt(packAreaSqM)} m2/pack) = ${packsRequired} packs (${fmt(totalPackAreaSqM)} m2 total)`;
  return { ...result, packAreaSqM, packsRequired, totalPackAreaSqM, formulaBreakdown };
}

/** Deterministic linear perimeter takeoff summing `polygonPerimeter(room.boundary)`. */
export function calculatePerimeterQuantity(
  rooms: readonly RoomArea[],
  options: PerimeterQuantityOptions = {},
): PerimeterQuantityResult {
  const wastePercent = options.wastePercent ?? DEFAULT_WASTE_PERCENT;
  const stockLengthMeters = options.stockLengthMeters;
  assertNonNegativeFinite(wastePercent, "wastePercent");
  if (stockLengthMeters !== undefined) assertPositiveFinite(stockLengthMeters, "stockLengthMeters");

  let baseLengthMeters = 0;
  const perRoom = rooms.map((room) => {
    const perimeterMeters = polygonPerimeter(room.boundary);
    baseLengthMeters += perimeterMeters;
    return { roomId: room.id, name: room.name, perimeterMeters };
  });
  const { waste: wasteLengthMeters, adjusted: adjustedLengthMeters, text } = wasteLine(baseLengthMeters, wastePercent, "m");
  const assumptions = [
    "Perimeter sums full closed room boundaries without subtracting door or opening widths.",
  ];
  if (options.wastePercent === undefined) assumptions.push("Defaulted wastePercent to 0.00%.");
  const note = provenanceNote(rooms, "room");
  if (note !== null) assumptions.push(note);

  let formulaBreakdown = text;
  const result: PerimeterQuantityResult = {
    baseLengthMeters, wastePercent, wasteLengthMeters, adjustedLengthMeters, unit: "m", perRoom, formulaBreakdown, assumptions,
  };
  if (stockLengthMeters === undefined) return result;
  const unitsRequired = ceilWithTolerance(adjustedLengthMeters / stockLengthMeters);
  const totalStockLengthMeters = unitsRequired * stockLengthMeters;
  formulaBreakdown += `; ceil(${fmt(adjustedLengthMeters)} m / ${fmt(stockLengthMeters)} m/unit) = ${unitsRequired} units (${fmt(totalStockLengthMeters)} m total)`;
  return { ...result, stockLengthMeters, unitsRequired, totalStockLengthMeters, formulaBreakdown };
}

function resolveEstimateTarget(input: MaterialEstimateInput): {
  baseQuantity: number;
  unit: MaterialQuantityUnit;
  baseFormula: string;
  assumptions: string[];
} {
  if (input.targetType === "wall_area") {
    if (!Array.isArray(input.walls)) throw new GeometryError("ERR_VALIDATION", 'walls array is required for targetType "wall_area"', "walls");
    const { grossAreaSqM, openingAreaSqM, netAreaSqM } = summarizeWalls(input.walls);
    const assumptions = ["Computed for one face per wall using net area (gross wall area minus openings)."];
    const note = provenanceNote(input.walls, "wall");
    if (note !== null) assumptions.push(note);
    return { baseQuantity: netAreaSqM, unit: "m2", baseFormula: `net wall area (${fmt(grossAreaSqM)} - ${fmt(openingAreaSqM)} openings) = ${fmt(netAreaSqM)} m2`, assumptions };
  }
  if (input.targetType !== "floor_area" && input.targetType !== "perimeter_linear") {
    throw new GeometryError("ERR_VALIDATION", 'targetType must be "wall_area", "floor_area", or "perimeter_linear"', "targetType");
  }
  if (!Array.isArray(input.rooms)) throw new GeometryError("ERR_VALIDATION", `rooms array is required for targetType "${input.targetType}"`, "rooms");
  const note = provenanceNote(input.rooms, "room");
  if (input.targetType === "floor_area") {
    const total = input.rooms.reduce((sum, room) => sum + polygonArea(room.boundary), 0);
    const assumptions = ["Computed from closed room boundary polygons without subtracting built-in fixtures or interior cutouts."];
    if (note !== null) assumptions.push(note);
    return { baseQuantity: total, unit: "m2", baseFormula: `floor area = ${fmt(total)} m2`, assumptions };
  }
  const total = input.rooms.reduce((sum, room) => sum + polygonPerimeter(room.boundary), 0);
  const assumptions = ["Perimeter sums full closed room boundaries without subtracting door or opening widths."];
  if (note !== null) assumptions.push(note);
  return { baseQuantity: total, unit: "m", baseFormula: `linear perimeter = ${fmt(total)} m`, assumptions };
}

function computeUnitsBreakdown(
  adjusted: number,
  unit: MaterialQuantityUnit,
  coveragePerUnit: number | undefined,
  packSize: number | undefined,
): { rawUnits: number; label: string; prefix: string; expr: string } | null {
  if (coveragePerUnit !== undefined && packSize !== undefined) {
    const materialUnits = adjusted / coveragePerUnit;
    return {
      rawUnits: materialUnits / packSize,
      label: "packs",
      prefix: `; ${fmt(adjusted)} ${unit} / ${fmt(coveragePerUnit)} ${unit}/unit = ${fmt(materialUnits)} units`,
      expr: `${fmt(materialUnits)} / ${fmt(packSize)} units/pack`,
    };
  }
  if (coveragePerUnit !== undefined) {
    return {
      rawUnits: adjusted / coveragePerUnit,
      label: "units",
      prefix: "",
      expr: `${fmt(adjusted)} ${unit} / ${fmt(coveragePerUnit)} ${unit}/unit`,
    };
  }
  if (packSize !== undefined) {
    return {
      rawUnits: adjusted / packSize,
      label: "packs",
      prefix: "",
      expr: `${fmt(adjusted)} ${unit} / ${fmt(packSize)} ${unit}/pack`,
    };
  }
  return null;
}

/** Generic deterministic estimator backing `estimate_material_quantity` (no fabricated prices). */
export function estimateMaterialQuantity(input: MaterialEstimateInput): MaterialEstimateResult {
  assertNonNegativeFinite(input.wastePercent, "wastePercent");
  if (input.coveragePerUnit !== undefined) assertPositiveFinite(input.coveragePerUnit, "coveragePerUnit");
  if (input.packSize !== undefined) assertPositiveFinite(input.packSize, "packSize");
  const roundingRule = input.roundingRule ?? "ceil";
  if (roundingRule !== "ceil" && roundingRule !== "nearest" && roundingRule !== "none") {
    throw new GeometryError("ERR_VALIDATION", 'roundingRule must be "ceil", "nearest", or "none"', "roundingRule");
  }
  const { baseQuantity, unit, baseFormula, assumptions } = resolveEstimateTarget(input);
  const { waste: wasteQuantity, adjusted: adjustedQuantity, text } = wasteLine(baseQuantity, input.wastePercent, unit);
  let formulaBreakdown = `${baseFormula}; ${text}`;
  const result: MaterialEstimateResult = {
    targetType: input.targetType, baseQuantity, unit, wastePercent: input.wastePercent,
    wasteQuantity, adjustedQuantity, formulaBreakdown, assumptions,
  };
  const unitInfo = computeUnitsBreakdown(adjustedQuantity, unit, input.coveragePerUnit, input.packSize);
  if (unitInfo === null) return result;
  const unitsRequired = applyRounding(unitInfo.rawUnits, roundingRule);
  const fn =
    roundingRule === "ceil"
      ? `ceil(${unitInfo.expr}) = ${unitsRequired}`
      : roundingRule === "nearest"
        ? `round(${unitInfo.expr}) = ${unitsRequired}`
        : `${unitInfo.expr} = ${fmt(unitInfo.rawUnits)}`;
  formulaBreakdown += `${unitInfo.prefix}; ${fn} ${unitInfo.label}`;
  if (roundingRule === "nearest") {
    assumptions.push('Rounding rule "nearest" can round down and cause a material shortfall; prefer "ceil" for purchasing.');
  }
  return { ...result, unitsRequired, formulaBreakdown, assumptions };
}
