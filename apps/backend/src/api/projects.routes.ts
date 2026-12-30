import { randomUUID } from "node:crypto";
import {
  ProjectExportEnvelopeSchema,
  ProjectSchema,
  SCHEMA_VERSION,
} from "@hometwin/shared-schemas";
import type { FastifyPluginAsync } from "fastify";
import type { Kysely } from "kysely";
import {
  ProjectRepository,
  ScenarioRepository,
  type HomeTwinDatabase,
} from "../infrastructure/db/index.js";
import {
  AssetStorageError,
  type AssetStorage,
} from "../infrastructure/storage/index.js";
import {
  CreateProjectBodySchema,
  PatchProjectBodySchema,
  ProjectIdParamsSchema,
  buildBaseScenario,
  formatIssues,
  handleRouteError,
  remapImportedEnvelope,
  sendError,
  toFileSlug,
} from "./project-route-helpers.js";

interface ProjectRoutesOptions {
  db: Kysely<HomeTwinDatabase>;
  assetStorage?: AssetStorage;
}

export const projectRoutes: FastifyPluginAsync<ProjectRoutesOptions> = async (
  server,
  options,
) => {
  const { db, assetStorage } = options;
  const projectRepo = new ProjectRepository(db);
  const scenarioRepo = new ScenarioRepository(db);

  server.setErrorHandler((error, request, reply) =>
    handleRouteError(error, request, reply),
  );

  server.get("/api/projects", async () => projectRepo.listSummaries());

  server.post("/api/projects/import", async (request, reply) => {
    const parsed = ProjectExportEnvelopeSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Invalid project export envelope",
        formatIssues(parsed.error.issues),
      );
    }

    const remapped = remapImportedEnvelope(
      parsed.data,
      new Date().toISOString(),
    );
    await db.transaction().execute(async (trx) => {
      const txProjects = new ProjectRepository(trx);
      const txScenarios = new ScenarioRepository(trx);
      await txProjects.create(remapped.project, null);
      for (const scenario of remapped.scenarios) {
        await txScenarios.create(scenario);
      }
    });

    return reply.code(201).send(remapped);
  });

  server.post("/api/projects", async (request, reply) => {
    const parsed = CreateProjectBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Invalid project creation payload",
        formatIssues(parsed.error.issues),
      );
    }

    const input = parsed.data;
    if (
      input.baseScenarioId !== undefined &&
      input.activeScenarioId !== undefined &&
      input.baseScenarioId !== input.activeScenarioId
    ) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "activeScenarioId must match baseScenarioId when creating a project without scenarios",
      );
    }

    const nowIso = new Date().toISOString();
    const baseScenarioId =
      input.baseScenarioId ?? input.activeScenarioId ?? randomUUID();
    const validatedProject = ProjectSchema.safeParse({
      id: input.id ?? randomUUID(),
      name: input.name,
      displayUnitSystem: input.displayUnitSystem ?? "metric",
      northAngleDegrees: input.northAngleDegrees ?? 0,
      location: input.location ?? null,
      baseScenarioId,
      activeScenarioId: input.activeScenarioId ?? baseScenarioId,
      createdAt: input.createdAt ?? nowIso,
      updatedAt: input.updatedAt ?? nowIso,
    });
    if (!validatedProject.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Project failed schema validation",
        formatIssues(validatedProject.error.issues),
      );
    }

    const project = validatedProject.data;
    const baseScenario = buildBaseScenario(project);
    await db.transaction().execute(async (trx) => {
      const txProjects = new ProjectRepository(trx);
      const txScenarios = new ScenarioRepository(trx);
      await txProjects.create(project, input.description ?? null);
      await txScenarios.create(baseScenario);
    });

    return reply.code(201).send(project);
  });

  server.get("/api/projects/:id", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(reply, 400, "ERR_VALIDATION", "Invalid project id");
    }

    const project = await projectRepo.findById(params.data.id);
    if (!project) {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Project not found");
    }
    return project;
  });

  server.patch("/api/projects/:id", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(reply, 400, "ERR_VALIDATION", "Invalid project id");
    }

    const parsed = PatchProjectBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Invalid project patch payload",
        formatIssues(parsed.error.issues),
      );
    }

    const { description, ...projectPatch } = parsed.data;
    const outcome = await db.transaction().execute(async (trx) => {
      const txProjects = new ProjectRepository(trx);
      const txScenarios = new ScenarioRepository(trx);
      const existing = await txProjects.findRecordById(params.data.id);
      if (!existing) {
        return { kind: "not_found" as const };
      }

      for (const field of ["baseScenarioId", "activeScenarioId"] as const) {
        const scenarioId = projectPatch[field];
        if (
          scenarioId !== undefined &&
          !(await txScenarios.existsForProject(existing.project.id, scenarioId))
        ) {
          return {
            kind: "validation_error" as const,
            message: `${field} does not exist for this project`,
          };
        }
      }

      const validated = ProjectSchema.safeParse({
        ...existing.project,
        ...projectPatch,
        id: existing.project.id,
        updatedAt: new Date().toISOString(),
      });
      if (!validated.success) {
        return {
          kind: "validation_error" as const,
          message: "Updated project failed schema validation",
          details: formatIssues(validated.error.issues),
        };
      }

      await txProjects.update(validated.data, description);
      return { kind: "ok" as const, project: validated.data };
    });

    if (outcome.kind === "not_found") {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Project not found");
    }
    if (outcome.kind === "validation_error") {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        outcome.message,
        outcome.details,
      );
    }
    return outcome.project;
  });

  server.delete("/api/projects/:id", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(reply, 400, "ERR_VALIDATION", "Invalid project id");
    }

    const deleted = await db.transaction().execute(async (trx) => {
      const txProjects = new ProjectRepository(trx);
      return txProjects.deleteById(params.data.id);
    });
    if (!deleted) {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Project not found");
    }
    if (assetStorage) {
      try {
        await assetStorage.deleteProjectAssets(params.data.id);
      } catch (error) {
        if (error instanceof AssetStorageError && error.code === "ERR_INVALID_PATH") {
          request.log.warn(
            { projectId: params.data.id, errCode: error.code },
            "Skipped asset cleanup for project id outside storage naming rules",
          );
        } else {
          throw error;
        }
      }
    }
    return reply.code(204).send();
  });

  server.get("/api/projects/:id/export", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(reply, 400, "ERR_VALIDATION", "Invalid project id");
    }

    const project = await projectRepo.findById(params.data.id);
    if (!project) {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Project not found");
    }

    const scenarios = await scenarioRepo.listByProjectId(project.id);
    const validated = ProjectExportEnvelopeSchema.safeParse({
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      project,
      scenarios,
    });
    if (!validated.success) {
      return sendError(
        reply,
        500,
        "ERR_INTERNAL",
        "Stored project could not be serialized into a valid export envelope",
      );
    }

    const fileSlug = toFileSlug(project.name);
    return reply
      .header(
        "Content-Disposition",
        `attachment; filename="${fileSlug}.hometwin.json"`,
      )
      .header("Content-Type", "application/json; charset=utf-8")
      .code(200)
      .send(validated.data);
  });
};
