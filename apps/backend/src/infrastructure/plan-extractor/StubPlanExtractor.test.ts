import { RoomAreaSchema, WallSchema } from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  PlanExtractorProvenanceError,
  STUB_PLAN_EXTRACTOR_NAME,
  StubPlanExtractor,
  assertInferredCandidates,
  type PlanExtractionInput,
  type PlanExtractionResult,
} from "./index.js";

const BASE_INPUT: PlanExtractionInput = {
  projectId: "proj-test-01",
  floorId: "floor-0",
  assetPath: "plans/sample-floor.png",
  mimeType: "image/png",
  calibration: null,
};

function cloneResult(result: PlanExtractionResult): PlanExtractionResult {
  return structuredClone(result);
}

describe("StubPlanExtractor", () => {
  it("returns schema-valid 4m x 3m room, 4 walls, 1 door, and 1 window", async () => {
    const extractor = new StubPlanExtractor();
    const result = await extractor.extract(BASE_INPUT);

    expect(result.extractorName).toBe(STUB_PLAN_EXTRACTOR_NAME);
    expect(result.candidates.walls).toHaveLength(4);
    expect(result.candidates.rooms).toHaveLength(1);

    for (const wall of result.candidates.walls) {
      expect(WallSchema.safeParse(wall).success).toBe(true);
    }
    for (const room of result.candidates.rooms) {
      expect(RoomAreaSchema.safeParse(room).success).toBe(true);
    }

    const openings = result.candidates.walls.flatMap((wall) => wall.openings);
    expect(openings).toHaveLength(2);
    expect(openings.map((o) => o.type).sort()).toEqual(["door", "window"]);

    const room = result.candidates.rooms[0];
    expect(room?.boundary).toEqual([
      { x: 0, z: 0 },
      { x: 4, z: 0 },
      { x: 4, z: 3 },
      { x: 0, z: 3 },
    ]);
    expect(result.candidates.warnings.length).toBeGreaterThan(0);
    expect(result.candidates.confidenceNotes.length).toBeGreaterThan(0);
  });

  it("tags every candidate wall, opening, and room strictly as unverified inferred", async () => {
    const extractor = new StubPlanExtractor();
    const result = await extractor.extract(BASE_INPUT);

    expect(() => assertInferredCandidates(result)).not.toThrow();

    for (const wall of result.candidates.walls) {
      expect(wall.measurement.sourceType).toBe("inferred");
      expect(wall.measurement.verifiedByUser).toBe(false);
      for (const opening of wall.openings) {
        expect(opening.measurement.sourceType).toBe("inferred");
        expect(opening.measurement.verifiedByUser).toBe(false);
      }
    }
    for (const room of result.candidates.rooms) {
      expect(room.measurement.sourceType).toBe("inferred");
      expect(room.measurement.verifiedByUser).toBe(false);
    }
  });

  it("produces deterministic output across repeated calls and returns independent copies", async () => {
    const extractor = new StubPlanExtractor();
    const first = await extractor.extract(BASE_INPUT);
    const second = await extractor.extract(BASE_INPUT);

    expect(second).toEqual(first);

    first.candidates.warnings.push("mutated");
    const third = await extractor.extract(BASE_INPUT);
    expect(third.candidates.warnings).not.toContain("mutated");
    expect(third).toEqual(second);
  });

  it("notes missing calibration when calibration is null and omits that warning when present", async () => {
    const extractor = new StubPlanExtractor();
    const uncalibrated = await extractor.extract(BASE_INPUT);
    const calibrated = await extractor.extract({
      ...BASE_INPUT,
      calibration: {
        pixelA: { u: 0, v: 0 },
        pixelB: { u: 400, v: 0 },
        knownDistanceMeters: 4,
        metersPerPixel: 0.01,
        originPixel: { u: 0, v: 0 },
        calibratedAt: "2026-01-01T00:00:00.000Z",
      },
    });

    expect(
      uncalibrated.candidates.warnings.some((w) => w.includes("calibration")),
    ).toBe(true);
    expect(
      calibrated.candidates.warnings.some((w) => w.includes("calibration")),
    ).toBe(false);
    expect(calibrated.candidates.walls).toEqual(uncalibrated.candidates.walls);
  });
});

describe("assertInferredCandidates", () => {
  it("rejects a candidate wall masquerading as measured", async () => {
    const result = cloneResult(await new StubPlanExtractor().extract(BASE_INPUT));
    const wall = result.candidates.walls[0];
    if (!wall) throw new Error("Expected stub wall");
    wall.measurement.sourceType = "measured";

    expect(() => assertInferredCandidates(result)).toThrow(
      PlanExtractorProvenanceError,
    );
  });

  it("rejects a candidate wall marked verifiedByUser true", async () => {
    const result = cloneResult(await new StubPlanExtractor().extract(BASE_INPUT));
    const wall = result.candidates.walls[0];
    if (!wall) throw new Error("Expected stub wall");
    wall.measurement.verifiedByUser = true;

    expect(() => assertInferredCandidates(result)).toThrow(
      PlanExtractorProvenanceError,
    );
  });

  it("rejects a candidate opening masquerading as measured", async () => {
    const result = cloneResult(await new StubPlanExtractor().extract(BASE_INPUT));
    const opening = result.candidates.walls[0]?.openings[0];
    if (!opening) throw new Error("Expected stub opening");
    opening.measurement.sourceType = "measured";

    expect(() => assertInferredCandidates(result)).toThrow(
      PlanExtractorProvenanceError,
    );
  });

  it("rejects a candidate opening marked verifiedByUser true", async () => {
    const result = cloneResult(await new StubPlanExtractor().extract(BASE_INPUT));
    const opening = result.candidates.walls[0]?.openings[0];
    if (!opening) throw new Error("Expected stub opening");
    opening.measurement.verifiedByUser = true;

    expect(() => assertInferredCandidates(result)).toThrow(
      PlanExtractorProvenanceError,
    );
  });

  it("rejects a candidate room masquerading as documented or verified", async () => {
    const docResult = cloneResult(
      await new StubPlanExtractor().extract(BASE_INPUT),
    );
    const docRoom = docResult.candidates.rooms[0];
    if (!docRoom) throw new Error("Expected stub room");
    docRoom.measurement.sourceType = "documented";

    expect(() => assertInferredCandidates(docResult)).toThrow(
      PlanExtractorProvenanceError,
    );

    const verifiedResult = cloneResult(
      await new StubPlanExtractor().extract(BASE_INPUT),
    );
    const verifiedRoom = verifiedResult.candidates.rooms[0];
    if (!verifiedRoom) throw new Error("Expected stub room");
    verifiedRoom.measurement.verifiedByUser = true;

    expect(() => assertInferredCandidates(verifiedResult)).toThrow(
      PlanExtractorProvenanceError,
    );
  });
});
