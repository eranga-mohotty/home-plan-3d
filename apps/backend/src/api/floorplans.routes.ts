import path from "node:path";
import { computeCalibration, GeometryError } from "@hometwin/geometry-core";
import {
  CalibrationLineSchema,
  FloorPlanReferenceSchema,
  NonEmptyStringSchema,
  PixelPointSchema,
  type FloorPlanMimeType,
} from "@hometwin/shared-schemas";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { Kysely } from "kysely";
import {
  AssetRepository,
  ProjectRepository,
  type HomeTwinDatabase,
} from "../infrastructure/db/index.js";
import {
  assertInferredCandidates,
  PlanExtractorProvenanceError,
  StubPlanExtractor,
  type IPlanExtractor,
} from "../infrastructure/plan-extractor/index.js";
import {
  AssetStorageError,
  type AssetStorage,
} from "../infrastructure/storage/index.js";
import {
  formatIssues,
  handleRouteError,
  ProjectIdParamsSchema,
  sendError,
} from "./project-route-helpers.js";

/** Allows base64-encoded payloads up to 25 MB plus JSON envelope overhead. */
export const FLOOR_PLAN_UPLOAD_BODY_LIMIT = 36 * 1024 * 1024;

const DEFAULT_FLOOR_PLAN_OPACITY = 0.5;
const DEFAULT_ORIGIN_PIXEL = { u: 0, v: 0 } as const;
const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const FloorPlanParamsSchema = ProjectIdParamsSchema.extend({
  assetId: NonEmptyStringSchema,
});

const UploadFloorPlanBodySchema = FloorPlanReferenceSchema.pick({
  floorId: true,
  fileName: true,
})
  .extend({
    mimeType: NonEmptyStringSchema,
    dataBase64: NonEmptyStringSchema,
  })
  .strict();

const CalibrateFloorPlanBodySchema = CalibrationLineSchema.innerType()
  .pick({
    pixelA: true,
    pixelB: true,
    knownDistanceMeters: true,
  })
  .extend({
    originPixel: PixelPointSchema.optional(),
  })
  .strict();

export interface FloorPlanRoutesOptions {
  db: Kysely<HomeTwinDatabase>;
  assetStorage: AssetStorage;
  storageRootDir: string;
  planExtractor?: IPlanExtractor;
}

function decodeStrictBase64(raw: string): Buffer | null {
  if (raw.length === 0 || raw.length % 4 !== 0) {
    return null;
  }
  if (!STRICT_BASE64_REGEX.test(raw)) {
    return null;
  }

  const padding = raw.endsWith("==") ? 2 : raw.endsWith("=") ? 1 : 0;
  if (padding === 2) {
    const idx = BASE64_ALPHABET.indexOf(raw[raw.length - 3] ?? "");
    if (idx < 0 || (idx & 0x0f) !== 0) {
      return null;
    }
  } else if (padding === 1) {
    const idx = BASE64_ALPHABET.indexOf(raw[raw.length - 2] ?? "");
    if (idx < 0 || (idx & 0x03) !== 0) {
      return null;
    }
  }

  const expectedLength = (raw.length / 4) * 3 - padding;
  const decoded = Buffer.from(raw, "base64");
  return decoded.byteLength === expectedLength ? decoded : null;
}

function sanitizeDisplayFileName(
  fileName: string,
  mimeType: FloorPlanMimeType,
): string {
  const baseName = path.posix.basename(fileName.replace(/\\/g, "/")).trim();
  if (baseName.length === 0 || baseName === "." || baseName === "..") {
    return mimeType === "image/png" ? "floor-plan.png" : "floor-plan.jpg";
  }
  return baseName;
}

function resolveSafeAssetPath(
  storageRootDir: string,
  storageKey: string,
): string {
  const resolvedRoot = path.resolve(storageRootDir);
  const resolvedTarget = path.resolve(resolvedRoot, storageKey);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (
    relative.length === 0 ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    throw new AssetStorageError(
      "ERR_INVALID_PATH",
      "Resolved asset path escapes the storage root directory",
    );
  }
  return resolvedTarget;
}

function mapStorageErrorStatus(code: AssetStorageError["code"]): number {
  switch (code) {
    case "ERR_PAYLOAD_TOO_LARGE":
      return 413;
    case "ERR_UNSUPPORTED_FORMAT":
      return 415;
    case "ERR_INVALID_PATH":
      return 400;
    case "ERR_NOT_FOUND":
      return 404;
  }
}

function handleFloorPlanError(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (error instanceof AssetStorageError) {
    return sendError(
      reply,
      mapStorageErrorStatus(error.code),
      error.code,
      error.message,
    );
  }

  if (error instanceof GeometryError) {
    return sendError(reply, 400, error.code, error.message);
  }

  if (error instanceof PlanExtractorProvenanceError) {
    request.log.error(
      { method: request.method, errName: error.name },
      "Plan extractor violated provenance invariant",
    );
    return sendError(
      reply,
      500,
      "ERR_PROVENANCE_VIOLATION",
      error.message,
    );
  }

  return handleRouteError(error, request, reply);
}

async function cleanupSavedAsset(
  assetStorage: AssetStorage,
  storageKey: string,
): Promise<void> {
  try {
    await assetStorage.deleteFloorPlanAsset(storageKey);
  } catch {
    // Best-effort cleanup; preserve original failure response.
  }
}

export const floorplanRoutes: FastifyPluginAsync<
  FloorPlanRoutesOptions
> = async (server, options) => {
  const { db, assetStorage, storageRootDir } = options;
  const planExtractor = options.planExtractor ?? new StubPlanExtractor();
  const projectRepo = new ProjectRepository(db);
  const assetRepo = new AssetRepository(db);

  server.setErrorHandler((error, request, reply) =>
    handleFloorPlanError(error, request, reply),
  );

  server.get("/api/projects/:id/floor-plans", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(reply, 400, "ERR_VALIDATION", "Invalid project id");
    }

    const project = await projectRepo.findById(params.data.id);
    if (!project) {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Project not found");
    }

    return assetRepo.listByProjectId(project.id);
  });

  server.post(
    "/api/projects/:id/floor-plans",
    { bodyLimit: FLOOR_PLAN_UPLOAD_BODY_LIMIT },
    async (request, reply) => {
      const params = ProjectIdParamsSchema.safeParse(request.params);
      if (!params.success) {
        return sendError(reply, 400, "ERR_VALIDATION", "Invalid project id");
      }

      const parsed = UploadFloorPlanBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Invalid floor-plan upload payload",
          formatIssues(parsed.error.issues),
        );
      }

      const project = await projectRepo.findById(params.data.id);
      if (!project) {
        return sendError(reply, 404, "ERR_NOT_FOUND", "Project not found");
      }

      const buffer = decodeStrictBase64(parsed.data.dataBase64);
      if (!buffer) {
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Invalid base64 encoding in dataBase64",
        );
      }

      const saved = await assetStorage.saveFloorPlanAsset({
        projectId: project.id,
        buffer,
        declaredMimeType: parsed.data.mimeType,
        originalFileName: parsed.data.fileName,
      });

      if (
        saved.widthPx === null ||
        saved.heightPx === null ||
        saved.widthPx <= 0 ||
        saved.heightPx <= 0
      ) {
        await cleanupSavedAsset(assetStorage, saved.storageKey);
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Could not determine positive image dimensions from floor-plan asset",
        );
      }

      const validatedRef = FloorPlanReferenceSchema.safeParse({
        id: saved.assetId,
        floorId: parsed.data.floorId,
        fileName: sanitizeDisplayFileName(parsed.data.fileName, saved.mimeType),
        mimeType: saved.mimeType,
        widthPx: saved.widthPx,
        heightPx: saved.heightPx,
        storageKey: saved.storageKey,
        opacity: DEFAULT_FLOOR_PLAN_OPACITY,
        locked: false,
        calibration: null,
      });
      if (!validatedRef.success) {
        await cleanupSavedAsset(assetStorage, saved.storageKey);
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Floor-plan reference failed schema validation",
          formatIssues(validatedRef.error.issues),
        );
      }

      const nowIso = new Date().toISOString();
      try {
        const persisted = await assetRepo.create(
          project.id,
          validatedRef.data,
          saved.byteLength,
          nowIso,
        );
        return reply.code(201).send(persisted);
      } catch (error) {
        await cleanupSavedAsset(assetStorage, saved.storageKey);
        throw error;
      }
    },
  );

  server.get(
    "/api/projects/:id/floor-plans/:assetId/file",
    async (request, reply) => {
      const params = FloorPlanParamsSchema.safeParse(request.params);
      if (!params.success) {
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Invalid project or asset id",
          formatIssues(params.error.issues),
        );
      }

      const ref = await assetRepo.findById(params.data.id, params.data.assetId);
      if (!ref) {
        return sendError(reply, 404, "ERR_NOT_FOUND", "Floor-plan not found");
      }

      const asset = await assetStorage.readFloorPlanAsset(ref.storageKey);
      return reply
        .header("Content-Type", ref.mimeType)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "private, max-age=3600")
        .code(200)
        .send(asset.buffer);
    },
  );

  server.patch(
    "/api/projects/:id/floor-plans/:assetId/calibration",
    async (request, reply) => {
      const params = FloorPlanParamsSchema.safeParse(request.params);
      if (!params.success) {
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Invalid project or asset id",
          formatIssues(params.error.issues),
        );
      }

      const parsed = CalibrateFloorPlanBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Invalid floor-plan calibration payload",
          formatIssues(parsed.error.issues),
        );
      }

      const existing = await assetRepo.findById(
        params.data.id,
        params.data.assetId,
      );
      if (!existing) {
        return sendError(reply, 404, "ERR_NOT_FOUND", "Floor-plan not found");
      }

      const computed = computeCalibration(
        parsed.data.pixelA,
        parsed.data.pixelB,
        parsed.data.knownDistanceMeters,
      );
      const nowIso = new Date().toISOString();
      const validatedRef = FloorPlanReferenceSchema.safeParse({
        ...existing,
        calibration: {
          pixelA: computed.pixelA,
          pixelB: computed.pixelB,
          knownDistanceMeters: computed.knownDistanceMeters,
          metersPerPixel: computed.metersPerPixel,
          originPixel: parsed.data.originPixel ?? DEFAULT_ORIGIN_PIXEL,
          calibratedAt: nowIso,
        },
      });
      if (!validatedRef.success) {
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Calibrated floor-plan failed schema validation",
          formatIssues(validatedRef.error.issues),
        );
      }

      const updated = await assetRepo.update(
        params.data.id,
        validatedRef.data,
        nowIso,
      );
      if (!updated) {
        return sendError(reply, 404, "ERR_NOT_FOUND", "Floor-plan not found");
      }

      return updated;
    },
  );

  server.post(
    "/api/projects/:id/floor-plans/:assetId/extract",
    async (request, reply) => {
      const params = FloorPlanParamsSchema.safeParse(request.params);
      if (!params.success) {
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Invalid project or asset id",
          formatIssues(params.error.issues),
        );
      }

      const ref = await assetRepo.findById(params.data.id, params.data.assetId);
      if (!ref) {
        return sendError(reply, 404, "ERR_NOT_FOUND", "Floor-plan not found");
      }

      await assetStorage.readFloorPlanAsset(ref.storageKey);
      const assetPath = resolveSafeAssetPath(storageRootDir, ref.storageKey);

      const result = await planExtractor.extract({
        projectId: params.data.id,
        floorId: ref.floorId,
        assetPath,
        mimeType: ref.mimeType,
        calibration: ref.calibration,
      });

      assertInferredCandidates(result);

      return reply.code(200).send({
        extractorName: result.extractorName,
        candidates: result.candidates,
      });
    },
  );

  server.delete(
    "/api/projects/:id/floor-plans/:assetId",
    async (request, reply) => {
      const params = FloorPlanParamsSchema.safeParse(request.params);
      if (!params.success) {
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Invalid project or asset id",
          formatIssues(params.error.issues),
        );
      }

      const existing = await assetRepo.findById(
        params.data.id,
        params.data.assetId,
      );
      if (!existing) {
        return sendError(reply, 404, "ERR_NOT_FOUND", "Floor-plan not found");
      }

      await assetStorage.deleteFloorPlanAsset(existing.storageKey);
      const deleted = await assetRepo.deleteById(
        params.data.id,
        params.data.assetId,
      );
      if (!deleted) {
        return sendError(reply, 404, "ERR_NOT_FOUND", "Floor-plan not found");
      }

      return reply.code(204).send();
    },
  );
};
