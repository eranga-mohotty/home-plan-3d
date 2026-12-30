import { z } from "zod";
import {
  Dimensions3DSchema,
  GEOMETRY_EPSILON,
  MAX_WALL_HEIGHT_METERS,
  MIN_WALL_HEIGHT_METERS,
  MeasurementMetadataSchema,
  Point2DSchema,
  Point3DSchema,
  RoomAreaSchema,
  WallSchema,
} from "./geometry.js";

export const NonEmptyStringSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, {
    message: "Value must not be blank",
  });

export const AngleDegSchema = z.number().finite().min(0).lt(360);

export const HexColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, {
    message: "Expected a valid hex color (e.g. #C8A97E)",
  });

export const UnitSystemSchema = z.enum(["metric", "imperial"]);
export type UnitSystem = z.infer<typeof UnitSystemSchema>;

function isValidIanaTimezone(timeZone: string): boolean {
  if (timeZone.trim().length === 0) {
    return false;
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const GeoLocationSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  ianaTimezone: NonEmptyStringSchema.refine(isValidIanaTimezone, {
    message: "Invalid IANA timezone identifier",
  }),
  label: NonEmptyStringSchema.optional(),
});
export type GeoLocation = z.infer<typeof GeoLocationSchema>;

/** Alias matching task phrasing; canonical name in docs/DATA_MODEL.md is GeoLocation. */
export const ProjectLocationSchema = GeoLocationSchema;
export type ProjectLocation = GeoLocation;

export const PixelPointSchema = z.object({
  u: z.number().finite(),
  v: z.number().finite(),
});
export type PixelPoint = z.infer<typeof PixelPointSchema>;

export const CalibrationLineSchema = z
  .object({
    pixelA: PixelPointSchema,
    pixelB: PixelPointSchema,
    knownDistanceMeters: z.number().finite().positive(),
    metersPerPixel: z.number().finite().positive(),
    originPixel: PixelPointSchema,
    calibratedAt: z.string().datetime(),
  })
  .superRefine((cal, ctx) => {
    const pixelDistance = Math.hypot(
      cal.pixelB.u - cal.pixelA.u,
      cal.pixelB.v - cal.pixelA.v,
    );
    if (pixelDistance <= GEOMETRY_EPSILON) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pixelB"],
        message: "Calibration points pixelA and pixelB must be distinct",
      });
      return;
    }
    const expected = cal.knownDistanceMeters / pixelDistance;
    const tolerance = Math.max(GEOMETRY_EPSILON, expected * 1e-3);
    if (Math.abs(cal.metersPerPixel - expected) > tolerance) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["metersPerPixel"],
        message: `metersPerPixel (${cal.metersPerPixel}) does not match knownDistanceMeters / pixelDistance (${expected.toFixed(6)})`,
      });
    }
  });
export type CalibrationLine = z.infer<typeof CalibrationLineSchema>;

/** Alias matching task phrasing; canonical name in docs/DATA_MODEL.md is CalibrationLine. */
export const PlanCalibrationSchema = CalibrationLineSchema;
export type PlanCalibration = CalibrationLine;

function isSafeRelativeStorageKey(key: string): boolean {
  if (key.trim().length === 0) return false;
  if (key.startsWith("/") || key.startsWith("\\")) return false;
  if (/^[A-Za-z]:/.test(key)) return false;
  if (key.includes("\0")) return false;
  return !key.split(/[/\\]/).includes("..");
}

export const FloorPlanMimeTypeSchema = z.enum(["image/png", "image/jpeg"]);
export type FloorPlanMimeType = z.infer<typeof FloorPlanMimeTypeSchema>;

export const FloorPlanReferenceSchema = z.object({
  id: NonEmptyStringSchema,
  floorId: NonEmptyStringSchema,
  fileName: NonEmptyStringSchema,
  mimeType: FloorPlanMimeTypeSchema,
  widthPx: z.number().int().finite().positive(),
  heightPx: z.number().int().finite().positive(),
  storageKey: NonEmptyStringSchema.refine(isSafeRelativeStorageKey, {
    message: "storageKey must be a relative path without traversal segments",
  }),
  opacity: z.number().finite().min(0).max(1),
  locked: z.boolean(),
  calibration: CalibrationLineSchema.nullable(),
});
export type FloorPlanReference = z.infer<typeof FloorPlanReferenceSchema>;

export const FloorSchema = z.object({
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  levelIndex: z.number().int().finite(),
  elevation: z.number().finite(),
  ceilingHeight: z
    .number()
    .finite()
    .min(MIN_WALL_HEIGHT_METERS)
    .max(MAX_WALL_HEIGHT_METERS),
});
export type Floor = z.infer<typeof FloorSchema>;

export const ObjectCategorySchema = z.enum([
  "furniture",
  "appliance",
  "outdoor_kitchen",
  "cinema_screen",
  "pool",
  "patio_surface",
  "pergola",
  "roof",
  "fence",
  "plant_tree",
  "fixture",
  "walkway",
  "other",
]);
export type ObjectCategory = z.infer<typeof ObjectCategorySchema>;

export const GeometryTypeSchema = z.enum([
  "box",
  "cylinder",
  "extruded_polygon",
  "composite_counter",
  "pool_basin",
  "screen_plane",
  "pergola_frame",
  "roof_plane",
  "fence_run",
]);
export type GeometryType = z.infer<typeof GeometryTypeSchema>;

export const EntityStatusSchema = z.enum(["existing", "proposed"]);
export type EntityStatus = z.infer<typeof EntityStatusSchema>;

/** docs/DATA_MODEL.md stores material specifications as string identifiers. */
export const MaterialSpecSchema = NonEmptyStringSchema;
export type MaterialSpec = z.infer<typeof MaterialSpecSchema>;

export const ClearanceEnvelopeSchema = z.object({
  frontMeters: z.number().finite().nonnegative(),
  backMeters: z.number().finite().nonnegative(),
  leftMeters: z.number().finite().nonnegative(),
  rightMeters: z.number().finite().nonnegative(),
  topMeters: z.number().finite().nonnegative(),
  reason: NonEmptyStringSchema,
});
export type ClearanceEnvelope = z.infer<typeof ClearanceEnvelopeSchema>;

export const SceneObjectSchema = z
  .object({
    id: NonEmptyStringSchema,
    floorId: NonEmptyStringSchema,
    parentAreaId: NonEmptyStringSchema.nullable(),
    name: NonEmptyStringSchema,
    category: ObjectCategorySchema,
    geometryType: GeometryTypeSchema,
    position: Point3DSchema,
    rotationDeg: AngleDegSchema,
    dimensions: Dimensions3DSchema,
    polygon2D: z.array(Point2DSchema).min(3).optional(),
    castsShadow: z.boolean(),
    material: MaterialSpecSchema.optional(),
    colorHex: HexColorSchema.optional(),
    status: EntityStatusSchema,
    clearance: ClearanceEnvelopeSchema.optional(),
    measurement: MeasurementMetadataSchema,
  })
  .superRefine((obj, ctx) => {
    if (
      obj.geometryType === "extruded_polygon" &&
      (!obj.polygon2D || obj.polygon2D.length < 3)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["polygon2D"],
        message:
          'polygon2D with at least 3 vertices is required when geometryType is "extruded_polygon"',
      });
    }
  });
export type SceneObject = z.infer<typeof SceneObjectSchema>;

function checkUniqueIds(
  items: readonly { id: string }[],
  collectionPath: string,
  label: string,
  ctx: z.RefinementCtx,
): Set<string> {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [collectionPath, index, "id"],
        message: `Duplicate ${label} id "${item.id}"`,
      });
    }
    seen.add(item.id);
  });
  return seen;
}

function checkFloorRefs(
  items: readonly { floorId: string }[],
  validFloorIds: ReadonlySet<string>,
  collectionPath: string,
  ctx: z.RefinementCtx,
): void {
  items.forEach((item, index) => {
    if (!validFloorIds.has(item.floorId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [collectionPath, index, "floorId"],
        message: `Unknown floorId "${item.floorId}"`,
      });
    }
  });
}

export const ModelSnapshotSchema = z
  .object({
    floors: z.array(FloorSchema),
    rooms: z.array(RoomAreaSchema),
    walls: z.array(WallSchema),
    objects: z.array(SceneObjectSchema),
    floorPlans: z.array(FloorPlanReferenceSchema),
  })
  .superRefine((snapshot, ctx) => {
    const floorIds = checkUniqueIds(snapshot.floors, "floors", "floor", ctx);
    const roomIds = checkUniqueIds(snapshot.rooms, "rooms", "room", ctx);
    checkUniqueIds(snapshot.walls, "walls", "wall", ctx);
    checkUniqueIds(snapshot.objects, "objects", "object", ctx);
    checkUniqueIds(snapshot.floorPlans, "floorPlans", "floor plan", ctx);

    const openingIds = new Set<string>();
    snapshot.walls.forEach((wall, wallIndex) => {
      wall.openings.forEach((opening, openingIndex) => {
        if (openingIds.has(opening.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["walls", wallIndex, "openings", openingIndex, "id"],
            message: `Duplicate opening id "${opening.id}"`,
          });
        }
        openingIds.add(opening.id);
      });
    });

    checkFloorRefs(snapshot.rooms, floorIds, "rooms", ctx);
    checkFloorRefs(snapshot.walls, floorIds, "walls", ctx);
    checkFloorRefs(snapshot.objects, floorIds, "objects", ctx);
    checkFloorRefs(snapshot.floorPlans, floorIds, "floorPlans", ctx);

    snapshot.objects.forEach((obj, index) => {
      if (obj.parentAreaId !== null && !roomIds.has(obj.parentAreaId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["objects", index, "parentAreaId"],
          message: `Unknown parentAreaId "${obj.parentAreaId}"`,
        });
      }
    });
  });
export type ModelSnapshot = z.infer<typeof ModelSnapshotSchema>;

export const ProjectSchema = z.object({
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  displayUnitSystem: UnitSystemSchema,
  northAngleDegrees: AngleDegSchema,
  location: GeoLocationSchema.nullable(),
  baseScenarioId: NonEmptyStringSchema,
  activeScenarioId: NonEmptyStringSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Project = z.infer<typeof ProjectSchema>;
