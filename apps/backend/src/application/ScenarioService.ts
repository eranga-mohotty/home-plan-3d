import { randomUUID } from "node:crypto";
import {
  GeometryError,
  applyOperation as applySnapshotOperation,
  computeSnapshotDiff,
} from "@hometwin/geometry-core";
import {
  ApprovalResultSchema,
  ScenarioDiffSchema,
  ScenarioOperationSchema,
  ScenarioSchema,
  type ApprovalResult,
  type ModelSnapshot,
  type Project,
  type Scenario,
  type ScenarioDiff,
  type ScenarioOperation,
} from "@hometwin/shared-schemas";
import type { Kysely } from "kysely";
import {
  ProjectRepository,
  ScenarioRepository,
  type DatabaseExecutor,
  type HomeTwinDatabase,
} from "../infrastructure/db/index.js";

export type ScenarioServiceErrorCode =
  | "ERR_NOT_FOUND"
  | "ERR_SCENARIO_READONLY"
  | "ERR_VALIDATION"
  | "ERR_INVALID_GEOMETRY"
  | "ERR_CUT_EXCEEDS_STOCK";

export interface ScenarioValidationDetail {
  path: string;
  code: string;
  message: string;
}

export class ScenarioServiceError extends Error {
  readonly code: ScenarioServiceErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: ScenarioServiceErrorCode, statusCode: number, message: string, details?: unknown) {
    super(message);
    this.name = "ScenarioServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface CreateDraftInput {
  projectId: string;
  name: string;
  description?: string;
  baseScenarioId?: string;
  assumptions?: string[];
}

export interface PatchScenarioInput {
  name?: string;
  snapshot?: ModelSnapshot;
  assumptions?: string[];
}

export interface DiscardResult {
  discardedScenarioId: string;
  status: "archived";
  activeScenarioId: string;
}

function toValidationDetails(
  issues: readonly { path: readonly (string | number)[]; code: string; message: string }[],
): ScenarioValidationDetail[] {
  return issues.map((issue) => ({ path: issue.path.join("."), code: issue.code, message: issue.message }));
}

function mapGeometryError(error: GeometryError): ScenarioServiceError {
  const rawCode: string = error.code;
  const details = error.field ? [{ path: error.field, code: rawCode, message: error.message }] : undefined;
  if (rawCode === "ERR_NOT_FOUND") return new ScenarioServiceError("ERR_NOT_FOUND", 404, error.message, details);
  if (rawCode === "ERR_INVALID_GEOMETRY") {
    return new ScenarioServiceError("ERR_INVALID_GEOMETRY", 400, error.message, details);
  }
  if (rawCode === "ERR_CUT_EXCEEDS_STOCK") {
    return new ScenarioServiceError("ERR_CUT_EXCEEDS_STOCK", 400, error.message, details);
  }
  return new ScenarioServiceError("ERR_VALIDATION", 400, error.message, details);
}

function assertDraft(scenario: Scenario, action: string): void {
  if (scenario.status !== "draft") {
    throw new ScenarioServiceError(
      "ERR_SCENARIO_READONLY",
      409,
      `Cannot ${action} scenario "${scenario.id}" with status "${scenario.status}". Only draft scenarios are mutable.`,
    );
  }
}

function validateScenario(candidate: unknown, message: string): Scenario {
  const parsed = ScenarioSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new ScenarioServiceError("ERR_VALIDATION", 400, message, toValidationDetails(parsed.error.issues));
  }
  return parsed.data;
}

async function loadProjectAndScenario(executor: DatabaseExecutor, projectId: string, scenarioId: string) {
  const projectRepo = new ProjectRepository(executor);
  const scenarioRepo = new ScenarioRepository(executor);
  const project = await projectRepo.findById(projectId);
  if (!project) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "Project not found");
  const scenario = await scenarioRepo.findById(project.id, scenarioId);
  if (!scenario) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "Scenario not found");
  return { projectRepo, scenarioRepo, project, scenario };
}

async function resolveDraftSource(
  scenarioRepo: ScenarioRepository,
  project: Project,
  baseScenarioId?: string,
): Promise<Scenario> {
  if (baseScenarioId !== undefined) {
    const explicit = await scenarioRepo.findById(project.id, baseScenarioId);
    if (!explicit) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, `Base scenario "${baseScenarioId}" not found`);
    return explicit;
  }
  const active = await scenarioRepo.findById(project.id, project.activeScenarioId);
  if (active && (active.status === "base" || active.status === "approved")) return active;
  const scenarios = await scenarioRepo.listByProjectId(project.id);
  const fallback =
    scenarios.find((s) => s.status === "base") ??
    [...scenarios].reverse().find((s) => s.status === "approved");
  if (!fallback) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "No base or approved scenario found for project");
  return fallback;
}

function selectDiffBaseline(project: Project, target: Scenario, scenarios: readonly Scenario[]): Scenario {
  if (target.id === project.baseScenarioId && target.baseScenarioId === null) {
    return target;
  }
  return (
    scenarios.find((s) => s.id === project.baseScenarioId && s.status === "base") ??
    scenarios.find((s) => s.status === "base") ??
    scenarios.find((s) => s.id === project.baseScenarioId && s.status === "approved") ??
    [...scenarios].reverse().find((s) => s.status === "approved") ??
    scenarios.find((s) => s.id === project.activeScenarioId) ??
    target
  );
}

function selectScenarioToArchive(
  project: Project,
  target: Scenario,
  scenarios: readonly Scenario[],
): Scenario | undefined {
  return (
    scenarios.find((s) => s.id !== target.id && s.id === project.baseScenarioId && s.status === "base") ??
    scenarios.find((s) => s.id !== target.id && s.status === "base") ??
    (project.activeScenarioId !== target.id
      ? scenarios.find((s) => s.id === project.activeScenarioId && (s.status === "base" || s.status === "approved"))
      : undefined) ??
    scenarios.find((s) => s.id !== target.id && s.id === project.baseScenarioId && s.status === "approved") ??
    [...scenarios].reverse().find((s) => s.id !== target.id && s.status === "approved")
  );
}

function selectDiscardFallbackActive(target: Scenario, scenarios: readonly Scenario[]): Scenario | undefined {
  return (
    (target.baseScenarioId !== null
      ? scenarios.find(
          (s) =>
            s.id !== target.id &&
            s.id === target.baseScenarioId &&
            (s.status === "base" || s.status === "approved"),
        )
      : undefined) ??
    scenarios.find((s) => s.id !== target.id && s.status === "base") ??
    [...scenarios].reverse().find((s) => s.id !== target.id && s.status === "approved") ??
    (target.baseScenarioId !== null
      ? scenarios.find((s) => s.id !== target.id && s.id === target.baseScenarioId && s.status !== "archived")
      : undefined)
  );
}

export class ScenarioService {
  constructor(private readonly db: Kysely<HomeTwinDatabase>) {}

  async listScenarios(projectId: string): Promise<Scenario[]> {
    const project = await new ProjectRepository(this.db).findById(projectId);
    if (!project) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "Project not found");
    return new ScenarioRepository(this.db).listByProjectId(project.id);
  }

  async getScenario(projectId: string, scenarioId: string): Promise<Scenario> {
    return (await loadProjectAndScenario(this.db, projectId, scenarioId)).scenario;
  }

  async patchScenario(projectId: string, scenarioId: string, patch: PatchScenarioInput): Promise<Scenario> {
    return this.db.transaction().execute(async (trx) => {
      const { scenarioRepo, scenario } = await loadProjectAndScenario(trx, projectId, scenarioId);
      if (scenario.status === "approved" || scenario.status === "archived") {
        throw new ScenarioServiceError(
          "ERR_SCENARIO_READONLY",
          409,
          `Cannot modify scenario "${scenario.id}" with status "${scenario.status}".`,
        );
      }
      const next = validateScenario(
        {
          ...scenario,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.snapshot !== undefined ? { snapshot: patch.snapshot } : {}),
          ...(patch.assumptions !== undefined ? { assumptions: patch.assumptions } : {}),
          updatedAt: new Date().toISOString(),
        },
        "Updated scenario failed schema validation",
      );
      const updated = await scenarioRepo.update(next);
      if (!updated) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "Scenario not found");
      return updated;
    });
  }

  async createDraft(input: CreateDraftInput): Promise<Scenario> {
    return this.db.transaction().execute(async (trx) => {
      const project = await new ProjectRepository(trx).findById(input.projectId);
      if (!project) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "Project not found");
      const scenarioRepo = new ScenarioRepository(trx);
      const source = await resolveDraftSource(scenarioRepo, project, input.baseScenarioId);
      const nowIso = new Date().toISOString();
      const draft = validateScenario(
        {
          id: randomUUID(),
          projectId: project.id,
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          baseScenarioId: source.id,
          status: "draft",
          snapshot: structuredClone(source.snapshot),
          operations: [],
          assumptions: input.assumptions ? [...input.assumptions] : [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        "Draft scenario payload failed schema validation",
      );
      return scenarioRepo.create(draft);
    });
  }

  async applyOperation(projectId: string, scenarioId: string, operation: ScenarioOperation): Promise<Scenario> {
    return this.applyOperationsBatch(projectId, scenarioId, [operation]);
  }

  async applyOperationsBatch(
    projectId: string,
    scenarioId: string,
    operations: readonly ScenarioOperation[],
  ): Promise<Scenario> {
    const parsedOps = operations.map((op) => {
      const parsed = ScenarioOperationSchema.safeParse(op);
      if (!parsed.success) {
        throw new ScenarioServiceError(
          "ERR_VALIDATION",
          400,
          "Invalid scenario operation payload",
          toValidationDetails(parsed.error.issues),
        );
      }
      return parsed.data;
    });

    return this.db.transaction().execute(async (trx) => {
      const { scenarioRepo, scenario } = await loadProjectAndScenario(trx, projectId, scenarioId);
      assertDraft(scenario, "apply operations to");
      if (parsedOps.length === 0) return scenario;

      let nextSnapshot = structuredClone(scenario.snapshot);
      try {
        for (const op of parsedOps) nextSnapshot = applySnapshotOperation(nextSnapshot, op);
      } catch (error) {
        if (error instanceof GeometryError) throw mapGeometryError(error);
        throw error;
      }

      const next = validateScenario(
        {
          ...scenario,
          snapshot: nextSnapshot,
          operations: [...scenario.operations, ...parsedOps],
          updatedAt: new Date().toISOString(),
        },
        "Updated scenario failed schema validation",
      );
      const updated = await scenarioRepo.update(next);
      if (!updated) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "Scenario not found");
      return updated;
    });
  }

  async getDiff(projectId: string, scenarioId: string): Promise<ScenarioDiff> {
    const { scenarioRepo, project, scenario } = await loadProjectAndScenario(this.db, projectId, scenarioId);
    let baseline = scenario.baseScenarioId !== null ? await scenarioRepo.findById(project.id, scenario.baseScenarioId) : null;
    if (!baseline) {
      const scenarios = await scenarioRepo.listByProjectId(project.id);
      baseline = selectDiffBaseline(project, scenario, scenarios);
    }
    return ScenarioDiffSchema.parse(computeSnapshotDiff(baseline.snapshot, scenario.snapshot));
  }

  async approveDraft(projectId: string, scenarioId: string): Promise<ApprovalResult> {
    return this.db.transaction().execute(async (trx) => {
      const { projectRepo, scenarioRepo, project, scenario } = await loadProjectAndScenario(trx, projectId, scenarioId);
      assertDraft(scenario, "approve");
      const prior = selectScenarioToArchive(project, scenario, await scenarioRepo.listByProjectId(project.id));
      if (!prior) {
        throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "No prior base or approved scenario found to archive");
      }

      const approvedAt = new Date().toISOString();
      const archivedUpdated = await scenarioRepo.update({ ...prior, status: "archived", updatedAt: approvedAt });
      const approvedUpdated = await scenarioRepo.update({ ...scenario, status: "approved", updatedAt: approvedAt });
      const projectUpdated = await projectRepo.update({ ...project, activeScenarioId: scenario.id, updatedAt: approvedAt });
      if (!archivedUpdated || !approvedUpdated || !projectUpdated) {
        throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "Project or scenario disappeared during approval");
      }
      return ApprovalResultSchema.parse({
        approvedScenarioId: scenario.id,
        archivedScenarioId: prior.id,
        status: "approved",
        approvedAt,
      });
    });
  }

  async discardDraft(projectId: string, scenarioId: string): Promise<DiscardResult> {
    return this.db.transaction().execute(async (trx) => {
      const { projectRepo, scenarioRepo, project, scenario } = await loadProjectAndScenario(trx, projectId, scenarioId);
      assertDraft(scenario, "discard");

      const discardedAt = new Date().toISOString();
      const archived = await scenarioRepo.update({ ...scenario, status: "archived", updatedAt: discardedAt });
      if (!archived) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "Scenario not found");

      let activeScenarioId = project.activeScenarioId;
      if (project.activeScenarioId === scenario.id) {
        const fallback = selectDiscardFallbackActive(scenario, await scenarioRepo.listByProjectId(project.id));
        if (fallback) {
          activeScenarioId = fallback.id;
          const updatedProject = await projectRepo.update({ ...project, activeScenarioId, updatedAt: discardedAt });
          if (!updatedProject) throw new ScenarioServiceError("ERR_NOT_FOUND", 404, "Project not found");
        }
      }
      return { discardedScenarioId: scenario.id, status: "archived", activeScenarioId };
    });
  }
}
