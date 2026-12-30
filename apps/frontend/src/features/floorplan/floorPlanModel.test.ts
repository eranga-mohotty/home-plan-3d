import type { FloorPlanReference, RoomArea, Wall } from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import type { PlanFloorModel } from "../editor-2d/planEditorModel";
import {
  assetPixelToWorldPoint,
  distanceInputToMeters,
  getFloorPlanDisplayScale,
  MAX_FLOOR_PLAN_BYTES,
  mergeAcceptedCandidates,
  normalizeNorthAngleDegrees,
  previewCalibration,
  validateFloorPlanFile,
  worldPointToAssetPixel,
} from "./floorPlanModel";

function makeFloor(): PlanFloorModel {
  return {
    floor: {
      id: "floor-1",
      name: "Ground Floor",
      levelIndex: 0,
      elevation: 0,
      ceilingHeight: 2.7,
    },
    rooms: [
      {
        id: "room-existing",
        floorId: "floor-1",
        name: "Living Room",
        category: "living_room",
        isOutdoor: false,
        boundary: [
          { x: 0, z: 0 },
          { x: 4, z: 0 },
          { x: 4, z: 3 },
          { x: 0, z: 3 },
        ],
        measurement: {
          sourceType: "measured",
          verifiedByUser: true,
          updatedAt: "2026-12-30T00:00:00.000Z",
        },
      },
    ],
    walls: [
      {
        id: "wall-1",
        floorId: "floor-1",
        startPoint: { x: 0, z: 0 },
        endPoint: { x: 4, z: 0 },
        thickness: 0.2,
        height: 2.7,
        isExterior: true,
        openings: [],
        measurement: {
          sourceType: "measured",
          verifiedByUser: true,
          updatedAt: "2026-12-30T00:00:00.000Z",
        },
      },
    ],
    objects: [],
  };
}

function makeAsset(calibrated: boolean): FloorPlanReference {
  return {
    id: "asset-1",
    floorId: "floor-1",
    fileName: "plan.png",
    mimeType: "image/png",
    widthPx: 1000,
    heightPx: 500,
    storageKey: "projects/p1/plan.png",
    opacity: 0.65,
    locked: false,
    calibration: calibrated
      ? {
          pixelA: { u: 100, v: 100 },
          pixelB: { u: 300, v: 100 },
          knownDistanceMeters: 5,
          metersPerPixel: 0.025,
          originPixel: { u: 100, v: 100 },
          calibratedAt: "2026-12-30T00:00:00.000Z",
        }
      : null,
  };
}

describe("floorPlanModel", () => {
  it("converts m, cm, mm, ft, and in accurately to meters", () => {
    expect(distanceInputToMeters(4, "m")).toBeCloseTo(4, 9);
    expect(distanceInputToMeters(250, "cm")).toBeCloseTo(2.5, 9);
    expect(distanceInputToMeters(1500, "mm")).toBeCloseTo(1.5, 9);
    expect(distanceInputToMeters(10, "ft")).toBeCloseTo(3.048, 9);
    expect(distanceInputToMeters(24, "in")).toBeCloseTo(0.6096, 9);
    expect(distanceInputToMeters(0, "m")).toBeNull();
    expect(distanceInputToMeters(-2, "ft")).toBeNull();
    expect(distanceInputToMeters(Number.NaN, "m")).toBeNull();
  });

  it("maps uncalibrated and calibrated world <-> pixel coordinates inversely", () => {
    const uncal = makeAsset(false);
    const uncalScale = getFloorPlanDisplayScale(uncal, 0.02);
    expect(uncalScale.isCalibrated).toBe(false);
    expect(uncalScale.widthMeters).toBeCloseTo(20, 6);
    expect(uncalScale.heightMeters).toBeCloseTo(10, 6);
    const worldPt = assetPixelToWorldPoint({ u: 250, v: 125 }, uncal, 0.02);
    expect(worldPt).toEqual({ x: 5, z: 2.5 });
    expect(worldPointToAssetPixel(worldPt, uncal, 0.02)).toEqual({ u: 250, v: 125 });

    const cal = makeAsset(true);
    const calWorld = assetPixelToWorldPoint({ u: 300, v: 140 }, cal);
    expect(calWorld.x).toBeCloseTo(5, 6);
    expect(calWorld.z).toBeCloseTo(1, 6);
    const roundTrip = worldPointToAssetPixel(calWorld, cal);
    expect(roundTrip.u).toBeCloseTo(300, 6);
    expect(roundTrip.v).toBeCloseTo(140, 6);
  });

  it("computes preview calibration and surfaces geometry errors cleanly", () => {
    const ok = previewCalibration({ u: 0, v: 0 }, { u: 200, v: 0 }, "10", "ft");
    expect(ok.error).toBeNull();
    expect(ok.knownDistanceMeters).toBeCloseTo(3.048, 6);
    expect(ok.result?.metersPerPixel).toBeCloseTo(3.048 / 200, 6);

    const same = previewCalibration({ u: 10, v: 10 }, { u: 10, v: 10 }, "4", "m");
    expect(same.result).toBeNull();
    expect(same.error).toMatch(/distinct/i);

    const neg = previewCalibration({ u: 0, v: 0 }, { u: 100, v: 0 }, "-3", "m");
    expect(neg.result).toBeNull();
    expect(neg.error).toMatch(/positive/i);
  });

  it("validates PNG/JPEG files and explicitly rejects PDFs and oversized files", () => {
    expect(validateFloorPlanFile({ name: "a.png", type: "image/png", size: 1024 })).toEqual({
      mimeType: "image/png",
      error: null,
    });
    expect(validateFloorPlanFile({ name: "b.jpg", type: "image/jpeg", size: 2048 })).toEqual({
      mimeType: "image/jpeg",
      error: null,
    });
    expect(validateFloorPlanFile({ name: "sheet.pdf", type: "application/pdf", size: 1024 }).error).toMatch(
      /PDF/i,
    );
    expect(validateFloorPlanFile({ name: "notes.txt", type: "text/plain", size: 10 }).error).toMatch(
      /PNG/i,
    );
    expect(
      validateFloorPlanFile({ name: "huge.png", type: "image/png", size: MAX_FLOOR_PLAN_BYTES + 1 }).error,
    ).toMatch(/25 MB/i);
  });

  it("normalizes True North angle into [0, 360)", () => {
    expect(normalizeNorthAngleDegrees(0)).toBe(0);
    expect(normalizeNorthAngleDegrees(360)).toBe(0);
    expect(normalizeNorthAngleDegrees(-90)).toBe(270);
    expect(normalizeNorthAngleDegrees(450)).toBe(90);
  });

  it("appends accepted inferred candidates without overwriting existing walls or rooms", () => {
    const floor = makeFloor();
    const collidingWall: Wall = {
      id: "wall-1", // intentionally collides with existing measured wall!
      floorId: "other-floor",
      startPoint: { x: 0, z: 3 },
      endPoint: { x: 4, z: 3 },
      thickness: 0.15,
      height: 2.7,
      isExterior: false,
      openings: [
        {
          id: "open-1",
          wallId: "wall-1",
          type: "door",
          offsetAlongWall: 1,
          width: 0.9,
          height: 2.1,
          sillHeight: 0,
          measurement: {
            sourceType: "measured", // must be forced back to inferred + unverified
            verifiedByUser: true,
            updatedAt: "2026-12-30T00:00:00.000Z",
          },
        },
      ],
      measurement: {
        sourceType: "measured",
        verifiedByUser: true,
        updatedAt: "2026-12-30T00:00:00.000Z",
      },
    };
    const candidateRoom: RoomArea = {
      id: "room-new",
      floorId: "other-floor",
      name: "Patio",
      category: "patio",
      isOutdoor: true,
      boundary: [
        { x: 5, z: 0 },
        { x: 8, z: 0 },
        { x: 8, z: 3 },
        { x: 5, z: 3 },
      ],
      measurement: {
        sourceType: "inferred",
        verifiedByUser: false,
        updatedAt: "2026-12-30T00:00:00.000Z",
      },
    };

    const next = mergeAcceptedCandidates(
      floor,
      { walls: [collidingWall], rooms: [candidateRoom], warnings: [], confidenceNotes: [] },
      new Set(["wall-1"]),
      new Set(["room-new"]),
      new Set(["open-1"]),
    );

    expect(next.walls).toHaveLength(2);
    // Original measured wall untouched!
    expect(next.walls[0]).toBe(floor.walls[0]);
    expect(next.walls[0]?.measurement.sourceType).toBe("measured");
    expect(next.walls[0]?.measurement.verifiedByUser).toBe(true);

    // Appended wall received a unique ID, active floorId, and strict inferred tags!
    const addedWall = next.walls[1];
    expect(addedWall?.id).toBe("wall-1-inferred-1");
    expect(addedWall?.floorId).toBe("floor-1");
    expect(addedWall?.measurement.sourceType).toBe("inferred");
    expect(addedWall?.measurement.verifiedByUser).toBe(false);
    expect(addedWall?.openings[0]?.wallId).toBe("wall-1-inferred-1");
    expect(addedWall?.openings[0]?.measurement.sourceType).toBe("inferred");
    expect(addedWall?.openings[0]?.measurement.verifiedByUser).toBe(false);

    expect(next.rooms).toHaveLength(2);
    expect(next.rooms[0]).toBe(floor.rooms[0]);
    expect(next.rooms[1]?.floorId).toBe("floor-1");
    expect(next.rooms[1]?.measurement.sourceType).toBe("inferred");
    expect(next.rooms[1]?.measurement.verifiedByUser).toBe(false);
  });
});
