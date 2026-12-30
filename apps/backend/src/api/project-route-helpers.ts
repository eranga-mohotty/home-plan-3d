import { randomUUID } from "node:crypto";
import {
  ProjectExportEnvelopeSchema,
  ProjectSchema,
  SCHEMA_VERSION,
  ScenarioSchema,
  type Project,
  type ProjectExportEnvelope,
  type Scenario,
} from "@hometwin/shared-schemas";
import type { FastifyReply, FastifyRequest } from "fastify";

const DEFAULT_FLOOR_CEILING_HEIGHT_METERS = 2.7;

const OptionalDescriptionSchema = ScenarioSchema.shape.description
  .unwrap()
  .nullable()
  .optional();

export const ProjectIdParamsSchema = ProjectSchema.pick({ id: true });

export const CreateProjectBodySchema = ProjectSchema.partial({
  id: true,
  displayUnitSystem: true,
  northAngleDegrees: true,
  location: true,
  baseScenarioId: true,
  activeScenarioId: true,
  createdAt: true,
  updatedAt: true,
})
  .extend({
    description: OptionalDescriptionSchema,
  })
  .strict();

export const PatchProjectBodySchema = ProjectSchema.omit({ id: true })
  .partial()
  .extend({
    description: OptionalDescriptionSchema,
  })
  .strict();

export interface ValidationIssueSummary {
  path: string;
  code: string;
  message: string;
}

export function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
) {
  const error =
    details === undefined ? { code, message } : { code, message, details };
  return reply.code(statusCode).send({ error });
}

export function formatIssues(
  issues: readonly {
    path: readonly (string | number)[];
    code: string;
    message: string;
  }[],
): ValidationIssueSummary[] {
  return issues.map((issue) => ({
    path: issue.path.join("."),
    code: issue.code,
    message: issue.message,
  }));
}

function isUniqueConstraintError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const { code } = error;
  return (
    code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    code === "SQLITE_CONSTRAINT_UNIQUE"
  );
}

function getFastifyStatusCode(error: unknown): number | undefined {
  if (
    typeof error !== "object" ||
    error === null ||
    !("statusCode" in error)
  ) {
    return undefined;
  }
  return typeof error.statusCode === "number" ? error.statusCode : undefined;
}

export function handleRouteError(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (isUniqueConstraintError(error)) {
    return sendError(
      reply,
      409,
      "ERR_CONFLICT",
      "A project or scenario with the provided id already exists",
    );
  }

  const statusCode = getFastifyStatusCode(error);
  if (statusCode === 400) {
    return sendError(reply, 400, "ERR_VALIDATION", "Invalid request payload");
  }
  if (statusCode === 413) {
    return sendError(
      reply,
      413,
      "ERR_PAYLOAD_TOO_LARGE",
      "Request payload exceeds the maximum allowed size",
    );
  }

  request.log.error(
    {
      method: request.method,
      errName: error instanceof Error ? error.name : "UnknownError",
    },
    "Unhandled project route error",
  );
  return sendError(reply, 500, "ERR_INTERNAL", "Internal server error");
}

export function toFileSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug.length > 0 ? slug : "project";
}

export function buildBaseScenario(project: Project): Scenario {
  return ScenarioSchema.parse({
    id: project.baseScenarioId,
    projectId: project.id,
    name: "Base",
    baseScenarioId: null,
    status: "base",
    snapshot: {
      floors: [
        {
          id: randomUUID(),
          name: "Ground Floor",
          levelIndex: 0,
          elevation: 0,
          ceilingHeight: DEFAULT_FLOOR_CEILING_HEIGHT_METERS,
        },
      ],
      rooms: [],
      walls: [],
      objects: [],
      floorPlans: [],
    },
    operations: [],
    assumptions: [],
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  });
}

export function remapImportedEnvelope(
  envelope: ProjectExportEnvelope,
  nowIso: string,
): { project: Project; scenarios: Scenario[] } {
  const newProjectId = randomUUID();
  const scenarioIdMap = new Map<string, string>();

  for (const scenario of envelope.scenarios) {
    scenarioIdMap.set(scenario.id, randomUUID());
  }

  const mappedBaseScenarioId = scenarioIdMap.get(
    envelope.project.baseScenarioId,
  );
  const mappedActiveScenarioId = scenarioIdMap.get(
    envelope.project.activeScenarioId,
  );
  if (!mappedBaseScenarioId || !mappedActiveScenarioId) {
    throw new Error("Envelope scenario cross-reference mapping failed");
  }

  const project: Project = {
    ...envelope.project,
    id: newProjectId,
    baseScenarioId: mappedBaseScenarioId,
    activeScenarioId: mappedActiveScenarioId,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const scenarios: Scenario[] = envelope.scenarios.map((scenario) => {
    const newScenarioId = scenarioIdMap.get(scenario.id);
    if (!newScenarioId) {
      throw new Error("Envelope scenario id mapping failed");
    }
    const mappedParentId =
      scenario.baseScenarioId === null
        ? null
        : (scenarioIdMap.get(scenario.baseScenarioId) ?? null);
    if (scenario.baseScenarioId !== null && mappedParentId === null) {
      throw new Error("Envelope scenario baseScenarioId mapping failed");
    }
    return {
      ...scenario,
      id: newScenarioId,
      projectId: newProjectId,
      baseScenarioId: mappedParentId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  });

  const validated = ProjectExportEnvelopeSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    exportedAt: nowIso,
    project,
    scenarios,
  });

  return { project: validated.project, scenarios: validated.scenarios };
}
