import { ScenarioSchema } from "@hometwin/shared-schemas";
import type { FastifyPluginAsync } from "fastify";
import type { Kysely } from "kysely";
import {
  ProjectRepository,
  ScenarioRepository,
  type HomeTwinDatabase,
} from "../infrastructure/db/index.js";
import {
  ProjectIdParamsSchema,
  formatIssues,
  handleRouteError,
  sendError,
} from "./project-route-helpers.js";

interface ScenarioRoutesOptions {
  db: Kysely<HomeTwinDatabase>;
}

const ScenarioParamsSchema = ProjectIdParamsSchema.extend({
  sid: ScenarioSchema.shape.id,
});

const PatchScenarioBodySchema = ScenarioSchema.pick({
  name: true,
  snapshot: true,
  assumptions: true,
})
  .partial()
  .strict();

export const scenarioRoutes: FastifyPluginAsync<ScenarioRoutesOptions> = async (
  server,
  options,
) => {
  const { db } = options;
  const projectRepo = new ProjectRepository(db);
  const scenarioRepo = new ScenarioRepository(db);

  server.setErrorHandler((error, request, reply) =>
    handleRouteError(error, request, reply),
  );

  server.get("/api/projects/:id/scenarios", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(reply, 400, "ERR_VALIDATION", "Invalid project id");
    }

    const project = await projectRepo.findById(params.data.id);
    if (!project) {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Project not found");
    }

    return scenarioRepo.listByProjectId(project.id);
  });

  server.get("/api/projects/:id/scenarios/:sid", async (request, reply) => {
    const params = ScenarioParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Invalid project or scenario id",
        formatIssues(params.error.issues),
      );
    }

    const project = await projectRepo.findById(params.data.id);
    if (!project) {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Project not found");
    }

    const scenario = await scenarioRepo.findById(project.id, params.data.sid);
    if (!scenario) {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Scenario not found");
    }

    return scenario;
  });

  server.patch("/api/projects/:id/scenarios/:sid", async (request, reply) => {
    const params = ScenarioParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Invalid project or scenario id",
        formatIssues(params.error.issues),
      );
    }

    const parsed = PatchScenarioBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Invalid scenario patch payload",
        formatIssues(parsed.error.issues),
      );
    }

    const outcome = await db.transaction().execute(async (trx) => {
      const txProjects = new ProjectRepository(trx);
      const txScenarios = new ScenarioRepository(trx);

      const project = await txProjects.findById(params.data.id);
      if (!project) {
        return { kind: "project_not_found" as const };
      }

      const existing = await txScenarios.findById(project.id, params.data.sid);
      if (!existing) {
        return { kind: "scenario_not_found" as const };
      }

      const patch = parsed.data;
      const validated = ScenarioSchema.safeParse({
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.snapshot !== undefined ? { snapshot: patch.snapshot } : {}),
        ...(patch.assumptions !== undefined
          ? { assumptions: patch.assumptions }
          : {}),
        updatedAt: new Date().toISOString(),
      });
      if (!validated.success) {
        return {
          kind: "validation_error" as const,
          details: formatIssues(validated.error.issues),
        };
      }

      const updated = await txScenarios.update(validated.data);
      if (!updated) {
        return { kind: "scenario_not_found" as const };
      }

      return { kind: "ok" as const, scenario: updated };
    });

    if (outcome.kind === "project_not_found") {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Project not found");
    }
    if (outcome.kind === "scenario_not_found") {
      return sendError(reply, 404, "ERR_NOT_FOUND", "Scenario not found");
    }
    if (outcome.kind === "validation_error") {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Updated scenario failed schema validation",
        outcome.details,
      );
    }

    return outcome.scenario;
  });
};
