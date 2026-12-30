import { z } from "zod";

export const GEOMETRY_EPSILON = 1e-6;
export const MIN_WALL_LENGTH_METERS = 0.05;
export const MIN_WALL_THICKNESS_METERS = 0.02;
export const MAX_WALL_THICKNESS_METERS = 2.0;
export const MIN_WALL_HEIGHT_METERS = 0.2;
export const MAX_WALL_HEIGHT_METERS = 20.0;
export const MIN_ROOM_AREA_SQ_METERS = 0.01;
export const MIN_DIMENSION_METERS = 0.001;

export const MeasurementSourceTypeSchema = z.enum([
  "measured",
  "documented",
  "inferred",
  "assumed",
  "unknown",
]);
export type MeasurementSourceType = z.infer<typeof MeasurementSourceTypeSchema>;

/** Alias matching task phrasing; canonical name in docs/DATA_MODEL.md is MeasurementSourceType. */
export const SourceTypeSchema = MeasurementSourceTypeSchema;
export type SourceType = MeasurementSourceType;

export const MeasurementMetadataSchema = z.object({
  sourceType: MeasurementSourceTypeSchema,
  sourceReference: z.string().optional(),
  uncertaintyMeters: z.number().finite().nonnegative().optional(),
  notes: z.string().optional(),
  verifiedByUser: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type MeasurementMetadata = z.infer<typeof MeasurementMetadataSchema>;

export const Point2DSchema = z.object({
  x: z.number().finite(),
  z: z.number().finite(),
});
export type Point2D = z.infer<typeof Point2DSchema>;

export const Point3DSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  z: z.number().finite(),
});
export type Point3D = z.infer<typeof Point3DSchema>;

export const Dimensions3DSchema = z.object({
  width: z.number().finite().gt(MIN_DIMENSION_METERS),
  height: z.number().finite().gt(MIN_DIMENSION_METERS),
  depth: z.number().finite().gt(MIN_DIMENSION_METERS),
});
export type Dimensions3D = z.infer<typeof Dimensions3DSchema>;

export const AreaCategorySchema = z.enum([
  "living_room",
  "bedroom",
  "kitchen",
  "bathroom",
  "hallway",
  "garage",
  "patio",
  "pool_area",
  "garden",
  "driveway",
  "other",
]);
export type AreaCategory = z.infer<typeof AreaCategorySchema>;

export const OpeningTypeSchema = z.enum([
  "door",
  "window",
  "archway",
  "sliding_door",
]);
export type OpeningType = z.infer<typeof OpeningTypeSchema>;

export const OpeningSwingDirectionSchema = z.enum([
  "inward_left",
  "inward_right",
  "outward_left",
  "outward_right",
  "none",
]);
export type OpeningSwingDirection = z.infer<typeof OpeningSwingDirectionSchema>;

export const OpeningSchema = z.object({
  id: z.string().min(1),
  wallId: z.string().min(1),
  type: OpeningTypeSchema,
  offsetAlongWall: z.number().finite().nonnegative(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  sillHeight: z.number().finite().nonnegative(),
  swingDirection: OpeningSwingDirectionSchema.optional(),
  measurement: MeasurementMetadataSchema,
});
export type Opening = z.infer<typeof OpeningSchema>;

function computeShoelaceArea(vertices: readonly Point2D[]): number {
  let twiceSignedArea = 0;
  for (let i = 0; i < vertices.length; i++) {
    const current = vertices[i];
    const next = vertices[(i + 1) % vertices.length];
    if (!current || !next) continue;
    twiceSignedArea += current.x * next.z - next.x * current.z;
  }
  return Math.abs(twiceSignedArea) / 2;
}

export const RoomAreaSchema = z
  .object({
    id: z.string().min(1),
    floorId: z.string().min(1),
    name: z.string().min(1),
    category: AreaCategorySchema,
    isOutdoor: z.boolean(),
    boundary: z.array(Point2DSchema).min(3),
    measurement: MeasurementMetadataSchema,
  })
  .superRefine((room, ctx) => {
    const area = computeShoelaceArea(room.boundary);
    if (area < MIN_ROOM_AREA_SQ_METERS - GEOMETRY_EPSILON) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["boundary"],
        message: `Room area (${area.toFixed(6)} m2) must be at least ${MIN_ROOM_AREA_SQ_METERS} m2`,
      });
    }
  });
export type RoomArea = z.infer<typeof RoomAreaSchema>;

function validateWallOpenings(
  wall: {
    id: string;
    height: number;
    openings: readonly Opening[];
  },
  length: number,
  ctx: z.RefinementCtx,
): void {
  const indexed = wall.openings.map((opening, index) => ({ opening, index }));

  for (const { opening, index } of indexed) {
    if (opening.wallId !== wall.id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["openings", index, "wallId"],
        message: `Opening wallId "${opening.wallId}" does not match wall id "${wall.id}"`,
      });
    }
    if (opening.offsetAlongWall + opening.width > length + GEOMETRY_EPSILON) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["openings", index, "offsetAlongWall"],
        message: `Opening exceeds wall length (${length} m)`,
      });
    }
    if (opening.sillHeight + opening.height > wall.height + GEOMETRY_EPSILON) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["openings", index, "sillHeight"],
        message: `Opening top exceeds wall height (${wall.height} m)`,
      });
    }
  }

  const sorted = [...indexed].sort(
    (a, b) => a.opening.offsetAlongWall - b.opening.offsetAlongWall,
  );
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (!prev || !curr) continue;
    const prevEnd = prev.opening.offsetAlongWall + prev.opening.width;
    if (prevEnd > curr.opening.offsetAlongWall + GEOMETRY_EPSILON) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["openings", curr.index, "offsetAlongWall"],
        message: `Opening "${curr.opening.id}" overlaps with "${prev.opening.id}"`,
      });
    }
  }
}

export const WallSchema = z
  .object({
    id: z.string().min(1),
    floorId: z.string().min(1),
    startPoint: Point2DSchema,
    endPoint: Point2DSchema,
    thickness: z
      .number()
      .finite()
      .min(MIN_WALL_THICKNESS_METERS)
      .max(MAX_WALL_THICKNESS_METERS),
    height: z
      .number()
      .finite()
      .min(MIN_WALL_HEIGHT_METERS)
      .max(MAX_WALL_HEIGHT_METERS),
    isExterior: z.boolean(),
    isLoadBearing: z.boolean().optional(),
    material: z.string().optional(),
    openings: z.array(OpeningSchema),
    measurement: MeasurementMetadataSchema,
  })
  .superRefine((wall, ctx) => {
    const length = Math.hypot(
      wall.endPoint.x - wall.startPoint.x,
      wall.endPoint.z - wall.startPoint.z,
    );
    if (length < MIN_WALL_LENGTH_METERS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endPoint"],
        message: `Wall length (${length.toFixed(6)} m) must be at least ${MIN_WALL_LENGTH_METERS} m`,
      });
    }
    validateWallOpenings(wall, length, ctx);
  });
export type Wall = z.infer<typeof WallSchema>;
