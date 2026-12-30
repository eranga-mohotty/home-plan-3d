import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ProjectExportEnvelopeSchema,
  type FloorPlanReference,
  type ProjectExportEnvelope,
  type SceneObject,
  type Wall,
} from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CONTEXT_BYTES,
  serializeProjectContext,
} from "./ContextSerializer.js";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SAMPLES_DIR = resolve(TEST_DIR, "../../../../samples");
const NOW = "2026-12-30T00:00:00.000Z";

function loadSample(fileName: string): ProjectExportEnvelope {
  const raw = readFileSync(resolve(SAMPLES_DIR, fileName), "utf8");
  return ProjectExportEnvelopeSchema.parse(JSON.parse(raw));
}

function getBaseScenario(envelope: ProjectExportEnvelope) {
  const scenario = envelope.scenarios.find(
    (item) => item.id === envelope.project.baseScenarioId,
  );
  if (!scenario) throw new Error(`Missing base scenario for ${envelope.project.id}`);
  return scenario;
}

function makeFloorPlan(overrides: Partial<FloorPlanReference> = {}): FloorPlanReference {
  return {
    id: "fp-ground-1",
    floorId: "floor-0",
    fileName: "/private/uploads/ground-floor.png",
    mimeType: "image/png",
    widthPx: 2400,
    heightPx: 1800,
    storageKey: "projects/proj-rect-01/plans/secret-disk-key.png",
    opacity: 0.5,
    locked: false,
    calibration: null,
    ...overrides,
  };
}

function makeSyntheticObject(index: number): SceneObject {
  const id = `obj-synth-${String(index).padStart(3, "0")}`;
  return {
    id,
    floorId: "floor-0",
    parentAreaId: "room-study",
    name: `Outdoor Chair ${index}`,
    category: index % 2 === 0 ? "furniture" : "fixture",
    geometryType: "box",
    position: { x: (index % 20) * 0.6, y: 0, z: Math.floor(index / 20) * 0.6 },
    rotationDeg: (index * 15) % 360,
    dimensions: { width: 0.55, height: 0.85, depth: 0.55 },
    castsShadow: true,
    status: "existing",
    measurement: {
      sourceType: index % 5 === 0 ? "assumed" : "measured",
      verifiedByUser: index % 5 !== 0,
      updatedAt: NOW,
    },
  };
}

function makeSyntheticWall(index: number): Wall {
  return {
    id: `wall-synth-${String(index).padStart(3, "0")}`,
    floorId: "floor-0",
    startPoint: { x: index * 1.5, z: 0 },
    endPoint: { x: index * 1.5 + 1.2, z: 0 },
    thickness: 0.15,
    height: 2.7,
    isExterior: false,
    openings: [],
    measurement: { sourceType: "inferred", verifiedByUser: false, updatedAt: NOW },
  };
}

describe("serializeProjectContext", () => {
  it("serializes rect-room golden fixture with exact areas, bounds, and provenance", () => {
    const sample = loadSample("rect-room.hometwin.json");
    const scenario = getBaseScenario(sample);
    const ctx = serializeProjectContext({ project: sample.project, scenario });

    expect(ctx.truncated).toBe(false);
    expect(ctx.omitted).toEqual({
      floors: 0, rooms: 0, walls: 0, objects: 0, floorPlans: 0, assumptions: 0,
    });
    expect(ctx.project).toEqual({
      id: "proj-rect-01",
      name: "Simple 4x3 Study Room (Golden Fixture)",
      unitSystem: "metric",
      northAngleDegrees: 0,
      location: { hasLocation: false },
    });
    expect(ctx.scenario).toMatchObject({
      id: "scen-rect-base", name: "Existing Study", status: "base", operationCount: 0,
    });
    expect(ctx.floors[0]).toMatchObject({
      id: "floor-0", netAreaSqMeters: 12, roomCount: 1, wallCount: 4, objectCount: 2,
    });
    expect(ctx.rooms).toEqual([
      expect.objectContaining({
        id: "room-study", areaSqMeters: 12, perimeterMeters: 14,
        sourceType: "measured", verifiedByUser: true,
      }),
    ]);
    expect(ctx.walls).toMatchObject({
      count: 4, openingCount: 2, totalLengthMeters: 14,
      bounds: { minX: 0, maxX: 4, minZ: 0, maxZ: 3, spanX: 4, spanZ: 3 },
    });
    expect(ctx.objects.map((o) => o.id)).toEqual(["obj-bookshelf-1", "obj-desk-1"]);
    expect(ctx.objects[1]).toMatchObject({
      name: "Work Desk",
      category: "furniture",
      geometryType: "box",
      dimensions: { width: 1.6, height: 0.75, depth: 0.8 },
      position: { x: 2, y: 0, z: 0.5 },
      rotationDeg: 0,
      status: "existing",
      sourceType: "documented",
      verifiedByUser: true,
    });
    expect(ctx.provenanceCounts).toEqual({
      measured: 8, documented: 1, inferred: 0, assumed: 0, unknown: 0,
    });
    expect(ctx.unverifiedMeasurementCount).toBe(0);
    expect(ctx.missingCriticalFields).toEqual(["location"]);
  });

  it("serializes pool-patio fixture and redacts exact location by default", () => {
    const sample = loadSample("pool-patio.hometwin.json");
    const scenario = getBaseScenario(sample);
    const ctx = serializeProjectContext({ project: sample.project, scenario });
    const serialized = JSON.stringify(ctx);

    expect(ctx.truncated).toBe(false);
    expect(ctx.missingCriticalFields).toEqual([]);
    expect(ctx.rooms.map((r) => ({ id: r.id, area: r.areaSqMeters }))).toEqual([
      { id: "area-patio", area: 24 },
      { id: "area-pool-deck", area: 35 },
    ]);
    expect(ctx.floors[0]?.netAreaSqMeters).toBe(59);
    expect(ctx.provenanceCounts).toEqual({
      measured: 4, documented: 2, inferred: 1, assumed: 1, unknown: 0,
    });
    expect(ctx.unverifiedMeasurementCount).toBe(2);
    expect(ctx.project.location).toEqual({
      hasLocation: true,
      timezone: "Asia/Colombo",
      hemisphere: "N",
      longitudeHemisphere: "E",
    });
    expect(serialized).not.toContain("6.848");
    expect(serialized).not.toContain("79.9265");
    expect(serialized).not.toContain("Sample Tropical Backyard");

    const withLocation = serializeProjectContext({
      project: sample.project, scenario, includeExactLocation: true,
    });
    expect(withLocation.project.location).toMatchObject({
      hasLocation: true, timezone: "Asia/Colombo",
      latitude: 6.848, longitude: 79.9265, label: "Sample Tropical Backyard",
    });
  });

  it("detects missing location, uncalibrated floor plans, and empty floors/rooms/walls", () => {
    const sample = loadSample("rect-room.hometwin.json");
    const base = getBaseScenario(sample);
    const emptyScenario = {
      ...base,
      snapshot: { floors: [], rooms: [], walls: [], objects: [], floorPlans: [] },
    };
    const ctx = serializeProjectContext({
      project: sample.project,
      scenario: emptyScenario,
      floorPlans: [makeFloorPlan()],
    });

    expect(ctx.missingCriticalFields).toEqual([
      "location",
      "floor_plan_calibration",
      "floors",
      "rooms",
      "walls",
    ]);
    expect(ctx.walls.bounds).toBeNull();
    expect(ctx.floorPlans[0]?.calibrated).toBe(false);
    expect(ctx.floorPlans[0]?.fileName).toBe("ground-floor.png");

    const calibratedCtx = serializeProjectContext({
      project: sample.project,
      scenario: emptyScenario,
      floorPlans: [
        makeFloorPlan({
          calibration: {
            pixelA: { u: 0, v: 0 }, pixelB: { u: 100, v: 0 },
            knownDistanceMeters: 5, metersPerPixel: 0.05,
            originPixel: { u: 0, v: 0 }, calibratedAt: NOW,
          },
        }),
      ],
    });
    expect(calibratedCtx.missingCriticalFields).not.toContain("floor_plan_calibration");
    expect(calibratedCtx.floorPlans[0]).toMatchObject({
      calibrated: true, metersPerPixel: 0.05,
    });
  });

  it("redacts storageKey, extra assetPath, raw base64 data URIs, and token-like secrets", () => {
    const sample = loadSample("rect-room.hometwin.json");
    const base = getBaseScenario(sample);
    const leakyPlan = Object.assign(makeFloorPlan(), {
      assetPath: "/var/lib/hometwin/secret.png",
      rawBytes: "AAAA",
    }) as FloorPlanReference;
    const scenario = {
      ...base,
      assumptions: [
        "Inline image data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA should be stripped",
        "Key sk-test1234567890abcdef1234 and AIzaSyD1234567890abcdefghij should be masked",
      ],
    };
    const ctx = serializeProjectContext({
      project: sample.project, scenario, floorPlans: [leakyPlan],
    });
    const json = JSON.stringify(ctx);

    expect(json).not.toContain("storageKey");
    expect(json).not.toContain("secret-disk-key");
    expect(json).not.toContain("assetPath");
    expect(json).not.toContain("rawBytes");
    expect(json).not.toContain("/private/uploads/");
    expect(json).not.toContain("iVBORw0KGgoAAAANSUhEUgAA");
    expect(json).not.toContain("sk-test1234567890abcdef1234");
    expect(json).not.toContain("AIzaSyD1234567890abcdefghij");
    expect(json).toContain("[redacted-data-uri]");
    expect(json).toContain("[redacted-secret]");
  });

  it("deterministically bounds 200 synthetic SceneObjects within default maxBytes", () => {
    const sample = loadSample("rect-room.hometwin.json");
    const base = getBaseScenario(sample);
    const objects = Array.from({ length: 200 }, (_, i) => makeSyntheticObject(i));
    const scenario = { ...base, snapshot: { ...base.snapshot, objects } };

    const ctxA = serializeProjectContext({ project: sample.project, scenario });
    const ctxB = serializeProjectContext({ project: sample.project, scenario });
    const rawJson = JSON.stringify(ctxA);
    const bytes = Buffer.byteLength(rawJson, "utf8");

    expect(rawJson).toBe(JSON.stringify(ctxB));
    expect(bytes).toBeLessThanOrEqual(DEFAULT_MAX_CONTEXT_BYTES);
    expect(ctxA.truncated).toBe(true);
    expect(ctxA.counts.objects).toBe(200);
    expect(ctxA.objects.length).toBeGreaterThan(0);
    expect(ctxA.omitted.objects).toBe(200 - ctxA.objects.length);
    expect(ctxA.objectCountsByCategory).toEqual({ fixture: 100, furniture: 100 });
    expect(ctxA.provenanceCounts.assumed).toBe(40);
    expect(ctxA.provenanceCounts.measured).toBe(167); // 160 objects + 1 room + 4 walls + 2 openings
  });

  it("enforces tight maxBytes budgets with many walls, objects, and multi-byte UTF-8 text", () => {
    const sample = loadSample("rect-room.hometwin.json");
    const base = getBaseScenario(sample);
    const scenario = {
      ...base,
      assumptions: Array.from({ length: 30 }, (_, i) => `仮定 ${i} 🏠 measurement pending`),
      snapshot: {
        ...base.snapshot,
        walls: Array.from({ length: 50 }, (_, i) => makeSyntheticWall(i)),
        objects: Array.from({ length: 200 }, (_, i) => makeSyntheticObject(i)),
      },
    };
    const maxBytes = 1200;
    const ctx = serializeProjectContext({ project: sample.project, scenario, maxBytes });

    expect(Buffer.byteLength(JSON.stringify(ctx), "utf8")).toBeLessThanOrEqual(maxBytes);
    expect(ctx.truncated).toBe(true);
    expect(ctx.walls.count).toBe(50);
    expect(ctx.walls.bounds).not.toBeNull();
    expect(ctx.omitted.walls).toBe(50 - ctx.walls.items.length);
    expect(ctx.omitted.objects).toBe(200 - ctx.objects.length);
  });

  it("rejects invalid or impossibly small maxBytes values", () => {
    const sample = loadSample("rect-room.hometwin.json");
    const scenario = getBaseScenario(sample);

    expect(() =>
      serializeProjectContext({ project: sample.project, scenario, maxBytes: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      serializeProjectContext({ project: sample.project, scenario, maxBytes: Number.NaN }),
    ).toThrow(RangeError);
    expect(() =>
      serializeProjectContext({ project: sample.project, scenario, maxBytes: 20 }),
    ).toThrow(RangeError);
  });
});
