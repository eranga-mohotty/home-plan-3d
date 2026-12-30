import { ScenarioOperationSchema, ScenarioSchema } from "@hometwin/shared-schemas";
import type { FastifyPluginAsync } from "fastify";
import type { Kysely } from "kysely";
import {
  ScenarioService,
  ScenarioServiceError,
} from "../application/ScenarioService.js";
import type { HomeTwinDatabase } from "../infrastructure/db/index.js";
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

const CreateScenarioBodySchema = ScenarioSchema.pick({
  name: true,
  description: true,
})
  .extend({
    baseScenarioId: ScenarioSchema.shape.id.optional(),
  })
  .strict();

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
  const service = new ScenarioService(options.db);

  server.setErrorHandler((error, request, reply) => {
    if (error instanceof ScenarioServiceError) {
      return sendError(
        reply,
        error.statusCode,
        error.code,
        error.message,
        error.details,
      );
    }
    return handleRouteError(error, request, reply);
  });

  server.get("/api/projects/:id/scenarios", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(reply, 400, "ERR_VALIDATION", "Invalid project id");
    }

    return service.listScenarios(params.data.id);
  });

  server.post("/api/projects/:id/scenarios", async (request, reply) => {
    const params = ProjectIdParamsSchema.safeParse(request.params);
    if (!params.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Invalid project id",
        formatIssues(params.error.issues),
      );
    }

    const parsed = CreateScenarioBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(
        reply,
        400,
        "ERR_VALIDATION",
        "Invalid scenario creation payload",
        formatIssues(parsed.error.issues),
      );
    }

    const draft = await service.createDraft({
      projectId: params.data.id,
      name: parsed.data.name,
      ...(parsed.data.description !== undefined
        ? { description: parsed.data.description }
        : {}),
      ...(parsed.data.baseScenarioId !== undefined
        ? { baseScenarioId: parsed.data.baseScenarioId }
        : {}),
    });

    return reply.code(201).send(draft);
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

    return service.getScenario(params.data.id, params.data.sid);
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

    return service.patchScenario(params.data.id, params.data.sid, parsed.data);
  });

  server.post(
    "/api/projects/:id/scenarios/:sid/operations",
    async (request, reply) => {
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

      const parsed = ScenarioOperationSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(
          reply,
          400,
          "ERR_VALIDATION",
          "Invalid scenario operation payload",
          formatIssues(parsed.error.issues),
        );
      }

      return service.applyOperation(
        params.data.id,
        params.data.sid,
        parsed.data,
      );
    },
  );

  server.get(
    "/api/projects/:id/scenarios/:sid/diff",
    async (request, reply) => {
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

      return service.getDiff(params.data.id, params.data.sid);
    },
  );

  server.post(
    "/api/projects/:id/scenarios/:sid/approve",
    async (request, reply) => {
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

      return service.approveDraft(params.data.id, params.data.sid);
    },
  );

  server.post(
    "/api/projects/:id/scenarios/:sid/discard",
    async (request, reply) => {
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

      return service.discardDraft(params.data.id, params.data.sid);
    },
  );
};
