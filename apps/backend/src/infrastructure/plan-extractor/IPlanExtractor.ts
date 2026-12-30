import type {
  CalibrationLine,
  FloorPlanMimeType,
  MeasurementMetadata,
  RoomArea,
  Wall,
} from "@hometwin/shared-schemas";

export interface PlanExtractionInput {
  projectId: string;
  floorId: string;
  assetPath: string;
  mimeType: FloorPlanMimeType;
  calibration: CalibrationLine | null;
}

/**
 * Candidate geometry proposed by an automated floor-plan extractor.
 *
 * Invariant: every wall, opening, and room candidate MUST carry
 * `measurement.sourceType === "inferred"` and `measurement.verifiedByUser === false`.
 * Callers must require explicit user confirmation before adding candidates to a model.
 */
export interface PlanExtractionCandidates {
  walls: Wall[];
  rooms: RoomArea[];
  warnings: string[];
  confidenceNotes: string[];
}

/**
 * Normalized output returned by any `IPlanExtractor` implementation.
 *
 * Invariant: every wall, opening, and room inside `candidates` MUST satisfy
 * `measurement.sourceType === "inferred"` and `measurement.verifiedByUser === false`.
 */
export interface PlanExtractionResult {
  extractorName: string;
  candidates: PlanExtractionCandidates;
}

/**
 * Provider-agnostic interface for assisted floor-plan geometry extraction.
 *
 * Invariant: implementations NEVER mutate project state directly and MUST tag
 * every returned wall, opening, and room candidate strictly with
 * `measurement.sourceType = "inferred"` and `measurement.verifiedByUser = false`.
 */
export interface IPlanExtractor {
  readonly name: string;
  extract(input: PlanExtractionInput): Promise<PlanExtractionResult>;
}

/**
 * Error raised when a plan extractor violates provenance trust invariants.
 */
export class PlanExtractorProvenanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanExtractorProvenanceError";
  }
}

function assertInferredMeasurement(
  entityKind: "wall" | "opening" | "room",
  entityId: string,
  measurement: MeasurementMetadata,
): void {
  if (measurement.sourceType !== "inferred") {
    throw new PlanExtractorProvenanceError(
      `Extracted ${entityKind} "${entityId}" must have sourceType "inferred", received "${measurement.sourceType}"`,
    );
  }
  if (measurement.verifiedByUser !== false) {
    throw new PlanExtractorProvenanceError(
      `Extracted ${entityKind} "${entityId}" must have verifiedByUser false`,
    );
  }
}

/**
 * Enforces that every candidate wall, opening, and room returned by a plan
 * extractor is tagged strictly as unverified inferred geometry.
 */
export function assertInferredCandidates(result: PlanExtractionResult): void {
  for (const wall of result.candidates.walls) {
    assertInferredMeasurement("wall", wall.id, wall.measurement);
    for (const opening of wall.openings) {
      assertInferredMeasurement("opening", opening.id, opening.measurement);
    }
  }
  for (const room of result.candidates.rooms) {
    assertInferredMeasurement("room", room.id, room.measurement);
  }
}
