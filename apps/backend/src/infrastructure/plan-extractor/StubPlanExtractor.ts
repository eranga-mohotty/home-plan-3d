import type {
  MeasurementMetadata,
  RoomArea,
  Wall,
} from "@hometwin/shared-schemas";
import {
  assertInferredCandidates,
  type IPlanExtractor,
  type PlanExtractionInput,
  type PlanExtractionResult,
} from "./IPlanExtractor.js";

export const STUB_PLAN_EXTRACTOR_NAME = "stub-plan-extractor";
export const STUB_PLAN_TIMESTAMP = "2026-01-01T00:00:00.000Z";

const STUB_ROOM_WIDTH_METERS = 4.0;
const STUB_ROOM_DEPTH_METERS = 3.0;
const STUB_WALL_HEIGHT_METERS = 2.7;
const STUB_EXTERIOR_THICKNESS_METERS = 0.2;
const STUB_INTERIOR_THICKNESS_METERS = 0.15;
const STUB_UNCERTAINTY_METERS = 0.25;

function createInferredMeasurement(notes: string): MeasurementMetadata {
  return {
    sourceType: "inferred",
    sourceReference: `${STUB_PLAN_EXTRACTOR_NAME} synthetic 4m x 3m template`,
    uncertaintyMeters: STUB_UNCERTAINTY_METERS,
    notes,
    verifiedByUser: false,
    updatedAt: STUB_PLAN_TIMESTAMP,
  };
}

function buildStubWalls(floorId: string): Wall[] {
  const prefix = `stub-${floorId}`;
  const wallNorthId = `${prefix}-wall-north`;
  const wallSouthId = `${prefix}-wall-south`;

  return [
    {
      id: wallNorthId,
      floorId,
      startPoint: { x: 0, z: 0 },
      endPoint: { x: STUB_ROOM_WIDTH_METERS, z: 0 },
      thickness: STUB_EXTERIOR_THICKNESS_METERS,
      height: STUB_WALL_HEIGHT_METERS,
      isExterior: true,
      isLoadBearing: true,
      openings: [
        {
          id: `${prefix}-window-1`,
          wallId: wallNorthId,
          type: "window",
          offsetAlongWall: 1.25,
          width: 1.5,
          height: 1.2,
          sillHeight: 0.9,
          swingDirection: "none",
          measurement: createInferredMeasurement(
            "Placeholder window candidate; confirm dimensions before accepting.",
          ),
        },
      ],
      measurement: createInferredMeasurement(
        "Placeholder exterior wall candidate (4.0m).",
      ),
    },
    {
      id: `${prefix}-wall-east`,
      floorId,
      startPoint: { x: STUB_ROOM_WIDTH_METERS, z: 0 },
      endPoint: { x: STUB_ROOM_WIDTH_METERS, z: STUB_ROOM_DEPTH_METERS },
      thickness: STUB_INTERIOR_THICKNESS_METERS,
      height: STUB_WALL_HEIGHT_METERS,
      isExterior: false,
      openings: [],
      measurement: createInferredMeasurement(
        "Placeholder interior wall candidate (3.0m).",
      ),
    },
    {
      id: wallSouthId,
      floorId,
      startPoint: { x: STUB_ROOM_WIDTH_METERS, z: STUB_ROOM_DEPTH_METERS },
      endPoint: { x: 0, z: STUB_ROOM_DEPTH_METERS },
      thickness: STUB_INTERIOR_THICKNESS_METERS,
      height: STUB_WALL_HEIGHT_METERS,
      isExterior: false,
      openings: [
        {
          id: `${prefix}-door-1`,
          wallId: wallSouthId,
          type: "door",
          offsetAlongWall: 0.5,
          width: 0.9,
          height: 2.1,
          sillHeight: 0,
          swingDirection: "inward_left",
          measurement: createInferredMeasurement(
            "Placeholder door candidate; confirm swing and width before accepting.",
          ),
        },
      ],
      measurement: createInferredMeasurement(
        "Placeholder interior wall candidate (4.0m).",
      ),
    },
    {
      id: `${prefix}-wall-west`,
      floorId,
      startPoint: { x: 0, z: STUB_ROOM_DEPTH_METERS },
      endPoint: { x: 0, z: 0 },
      thickness: STUB_EXTERIOR_THICKNESS_METERS,
      height: STUB_WALL_HEIGHT_METERS,
      isExterior: true,
      isLoadBearing: true,
      openings: [],
      measurement: createInferredMeasurement(
        "Placeholder exterior wall candidate (3.0m).",
      ),
    },
  ];
}

function buildStubRoom(floorId: string): RoomArea {
  return {
    id: `stub-${floorId}-room-1`,
    floorId,
    name: "Inferred Room (Stub)",
    category: "other",
    isOutdoor: false,
    boundary: [
      { x: 0, z: 0 },
      { x: STUB_ROOM_WIDTH_METERS, z: 0 },
      { x: STUB_ROOM_WIDTH_METERS, z: STUB_ROOM_DEPTH_METERS },
      { x: 0, z: STUB_ROOM_DEPTH_METERS },
    ],
    measurement: createInferredMeasurement(
      "Placeholder 4.0m x 3.0m room polygon candidate.",
    ),
  };
}

/**
 * Deterministic stub plan extractor for CI and UI review testing.
 * Performs zero network requests and zero filesystem reads or writes.
 */
export class StubPlanExtractor implements IPlanExtractor {
  readonly name = STUB_PLAN_EXTRACTOR_NAME;

  async extract(input: PlanExtractionInput): Promise<PlanExtractionResult> {
    const warnings: string[] = [
      "StubPlanExtractor returns a deterministic 4m x 3m template and does not inspect image pixels.",
    ];
    if (input.calibration === null) {
      warnings.push(
        "No scale calibration provided; candidate dimensions are uncalibrated estimates.",
      );
    }

    const result: PlanExtractionResult = {
      extractorName: this.name,
      candidates: {
        walls: buildStubWalls(input.floorId),
        rooms: [buildStubRoom(input.floorId)],
        warnings,
        confidenceNotes: [
          "All candidates are low-confidence synthetic placeholders tagged as inferred.",
          "Explicit user verification is required before adding candidates to the floor.",
        ],
      },
    };

    assertInferredCandidates(result);
    return result;
  }
}
