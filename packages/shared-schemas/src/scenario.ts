import { z } from "zod";
import {
  AreaCategorySchema,
  Dimensions3DSchema,
  MAX_WALL_HEIGHT_METERS,
  MAX_WALL_THICKNESS_METERS,
  MIN_WALL_HEIGHT_METERS,
  MIN_WALL_THICKNESS_METERS,
  MeasurementMetadataSchema,
  OpeningSchema,
  Point2DSchema,
  Point3DSchema,
  RoomAreaSchema,
  WallSchema,
} from "./geometry.js";
import {
  AngleDegSchema,
  ClearanceEnvelopeSchema,
  EntityStatusSchema,
  GeometryTypeSchema,
  HexColorSchema,
  MaterialSpecSchema,
  ModelSnapshotSchema,
  NonEmptyStringSchema,
  ObjectCategorySchema,
  ProjectSchema,
  SceneObjectSchema,
} from "./project.js";

export const ScenarioStatusSchema = z.enum([
  "base",
  "draft",
  "approved",
  "archived",
]);
export type ScenarioStatus = z.infer<typeof ScenarioStatusSchema>;

export const WallPatchSchema = z
  .object({
    floorId: NonEmptyStringSchema.optional(),
    startPoint: Point2DSchema.optional(),
    endPoint: Point2DSchema.optional(),
    thickness: z
      .number()
      .finite()
      .min(MIN_WALL_THICKNESS_METERS)
      .max(MAX_WALL_THICKNESS_METERS)
      .optional(),
    height: z
      .number()
      .finite()
      .min(MIN_WALL_HEIGHT_METERS)
      .max(MAX_WALL_HEIGHT_METERS)
      .optional(),
    isExterior: z.boolean().optional(),
    isLoadBearing: z.boolean().optional(),
    material: z.string().optional(),
    openings: z.array(OpeningSchema).optional(),
    measurement: MeasurementMetadataSchema.optional(),
  })
  .strict();
export type WallPatch = z.infer<typeof WallPatchSchema>;

export const RoomAreaPatchSchema = z
  .object({
    floorId: NonEmptyStringSchema.optional(),
    name: NonEmptyStringSchema.optional(),
    category: AreaCategorySchema.optional(),
    isOutdoor: z.boolean().optional(),
    boundary: z.array(Point2DSchema).min(3).optional(),
    measurement: MeasurementMetadataSchema.optional(),
  })
  .strict();
export type RoomAreaPatch = z.infer<typeof RoomAreaPatchSchema>;

export const SceneObjectPatchSchema = z
  .object({
    floorId: NonEmptyStringSchema.optional(),
    parentAreaId: NonEmptyStringSchema.nullable().optional(),
    name: NonEmptyStringSchema.optional(),
    category: ObjectCategorySchema.optional(),
    geometryType: GeometryTypeSchema.optional(),
    position: Point3DSchema.optional(),
    rotationDeg: AngleDegSchema.optional(),
    dimensions: Dimensions3DSchema.optional(),
    polygon2D: z.array(Point2DSchema).min(3).optional(),
    castsShadow: z.boolean().optional(),
    material: MaterialSpecSchema.optional(),
    colorHex: HexColorSchema.optional(),
    status: EntityStatusSchema.optional(),
    clearance: ClearanceEnvelopeSchema.optional(),
    measurement: MeasurementMetadataSchema.optional(),
  })
  .strict();
export type SceneObjectPatch = z.infer<typeof SceneObjectPatchSchema>;

export const ScenarioOperationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ADD_WALL"), wall: WallSchema }),
  z.object({
    type: z.literal("UPDATE_WALL"),
    wallId: NonEmptyStringSchema,
    patch: WallPatchSchema,
  }),
  z.object({ type: z.literal("DELETE_WALL"), wallId: NonEmptyStringSchema }),
  z.object({ type: z.literal("ADD_ROOM"), room: RoomAreaSchema }),
  z.object({
    type: z.literal("UPDATE_ROOM"),
    roomId: NonEmptyStringSchema,
    patch: RoomAreaPatchSchema,
  }),
  z.object({ type: z.literal("DELETE_ROOM"), roomId: NonEmptyStringSchema }),
  z.object({ type: z.literal("ADD_OBJECT"), object: SceneObjectSchema }),
  z.object({
    type: z.literal("UPDATE_OBJECT"),
    objectId: NonEmptyStringSchema,
    patch: SceneObjectPatchSchema,
  }),
  z.object({
    type: z.literal("MOVE_OBJECT"),
    objectId: NonEmptyStringSchema,
    position: Point3DSchema,
  }),
  z.object({
    type: z.literal("ROTATE_OBJECT"),
    objectId: NonEmptyStringSchema,
    rotationDeg: AngleDegSchema,
  }),
  z.object({ type: z.literal("DELETE_OBJECT"), objectId: NonEmptyStringSchema }),
]);
export type ScenarioOperation = z.infer<typeof ScenarioOperationSchema>;

export const ScenarioSchema = z.object({
  id: NonEmptyStringSchema,
  projectId: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  description: z.string().optional(),
  baseScenarioId: NonEmptyStringSchema.nullable(),
  status: ScenarioStatusSchema,
  snapshot: ModelSnapshotSchema,
  operations: z.array(ScenarioOperationSchema),
  assumptions: z.array(z.string()),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

export const ScenarioModifiedEntitySchema = z.object({
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  changedFields: z.array(NonEmptyStringSchema),
});
export type ScenarioModifiedEntity = z.infer<
  typeof ScenarioModifiedEntitySchema
>;

export const ScenarioDiffSchema = z.object({
  added: z.array(SceneObjectSchema),
  removed: z.array(SceneObjectSchema),
  modified: z.array(ScenarioModifiedEntitySchema),
});
export type ScenarioDiff = z.infer<typeof ScenarioDiffSchema>;

export const ApprovalResultSchema = z.object({
  approvedScenarioId: NonEmptyStringSchema,
  archivedScenarioId: NonEmptyStringSchema,
  status: z.literal("approved"),
  approvedAt: z.string().datetime(),
});
export type ApprovalResult = z.infer<typeof ApprovalResultSchema>;

export const ProjectExportEnvelopeSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    exportedAt: z.string().datetime(),
    project: ProjectSchema,
    scenarios: z.array(ScenarioSchema).min(1),
  })
  .superRefine((envelope, ctx) => {
    const scenarioIds = new Set<string>();
    envelope.scenarios.forEach((scenario, index) => {
      if (scenarioIds.has(scenario.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scenarios", index, "id"],
          message: `Duplicate scenario id "${scenario.id}"`,
        });
      }
      scenarioIds.add(scenario.id);

      if (scenario.projectId !== envelope.project.id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scenarios", index, "projectId"],
          message: `Scenario projectId "${scenario.projectId}" does not match project id "${envelope.project.id}"`,
        });
      }
    });

    envelope.scenarios.forEach((scenario, index) => {
      if (
        scenario.baseScenarioId !== null &&
        !scenarioIds.has(scenario.baseScenarioId)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scenarios", index, "baseScenarioId"],
          message: `Scenario baseScenarioId "${scenario.baseScenarioId}" does not exist in envelope`,
        });
      }
    });

    if (!scenarioIds.has(envelope.project.baseScenarioId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["project", "baseScenarioId"],
        message: `Project baseScenarioId "${envelope.project.baseScenarioId}" does not exist in scenarios`,
      });
    }

    if (!scenarioIds.has(envelope.project.activeScenarioId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["project", "activeScenarioId"],
        message: `Project activeScenarioId "${envelope.project.activeScenarioId}" does not exist in scenarios`,
      });
    }
  });
export type ProjectExportEnvelope = z.infer<typeof ProjectExportEnvelopeSchema>;
