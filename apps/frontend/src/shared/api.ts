import {
  ApprovalResultSchema,
  FloorPlanReferenceSchema,
  ProjectExportEnvelopeSchema,
  ProjectSchema,
  RoomAreaSchema,
  ScenarioDiffSchema,
  ScenarioOperationSchema,
  ScenarioSchema,
  ToolCallLogEntrySchema,
  UnitSystemSchema,
  WallSchema,
  type ApprovalResult,
  type AssistantMessageRole,
  type FloorPlanMimeType,
  type FloorPlanReference,
  type ModelSnapshot,
  type PixelPoint,
  type Project,
  type ProjectExportEnvelope,
  type RoomArea,
  type Scenario,
  type ScenarioDiff,
  type ScenarioOperation,
  type ToolCallLogEntry,
  type UnitSystem,
  type Wall,
} from "@hometwin/shared-schemas";

export interface HealthResponse {
  status: "ok";
  service: string;
  schemaVersion: string;
  timestamp: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description: string | null;
  unitSystem: UnitSystem;
  updatedAt: string;
  createdAt: string;
}

export interface CreateProjectInput {
  id?: string;
  name: string;
  description?: string | null;
  displayUnitSystem?: UnitSystem;
  northAngleDegrees?: number;
  location?: Project["location"];
  baseScenarioId?: string;
  activeScenarioId?: string;
}

export type UpdateProjectInput = Partial<Omit<Project, "id">> & {
  description?: string | null;
};

export interface UpdateScenarioInput {
  name?: string;
  snapshot?: ModelSnapshot;
  assumptions?: string[];
}

export interface CreateScenarioDraftInput {
  name: string;
  description?: string;
  baseScenarioId?: string;
}

export interface DiscardScenarioResult {
  discardedScenarioId: string;
  status: "archived";
  activeScenarioId: string;
}

export interface ImportedProjectResult {
  project: Project;
  scenarios: Scenario[];
}

export interface UploadFloorPlanInput {
  floorId: string;
  fileName: string;
  mimeType: FloorPlanMimeType;
  dataBase64: string;
}

export interface CalibrateFloorPlanInput {
  pixelA: PixelPoint;
  pixelB: PixelPoint;
  knownDistanceMeters: number;
  originPixel?: PixelPoint;
}

export interface FloorPlanExtractionCandidates {
  walls: Wall[];
  rooms: RoomArea[];
  warnings: string[];
  confidenceNotes: string[];
}

export interface FloorPlanExtractionResult {
  extractorName: string;
  candidates: FloorPlanExtractionCandidates;
}

export type AssistantProviderId = "fake" | "openai_compatible" | "gemini" | "anthropic";

export interface AssistantChatHistoryMessage {
  role: AssistantMessageRole;
  content: string;
}

export interface AssistantChatRequest {
  message: string;
  history?: AssistantChatHistoryMessage[];
  allowRemoteAi?: boolean;
  provider?: AssistantProviderId;
}

export interface AssistantChatResponse {
  reply: string;
  toolCallLog: ToolCallLogEntry[];
  createdDraftScenarioId: string | null;
  assumptions: string[];
  turnsUsed: number;
  providerName: string;
  isRemote: boolean;
}

export interface ApiErrorOptions {
  code: string;
  message: string;
  status: number;
  details?: unknown;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;

  constructor(options: ApiErrorOptions) {
    super(options.message);
    this.name = "ApiError";
    this.code = options.code;
    this.status = options.status;
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

type SafeParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: { issues: unknown } };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function invalidResponseError(status: number, message: string, details?: unknown): ApiError {
  return new ApiError({ code: "ERR_INVALID_RESPONSE", message, status, details });
}

function parseWithSchema<T>(
  label: string,
  payload: unknown,
  status: number,
  parseFn: (input: unknown) => SafeParseResult<T>,
): T {
  const result = parseFn(payload);
  if (!result.success) {
    throw invalidResponseError(status, `Invalid ${label} response payload`, result.error.issues);
  }
  return result.data;
}

function parseHealthResponse(payload: unknown, status: number): HealthResponse {
  if (
    !isRecord(payload) ||
    payload.status !== "ok" ||
    !isNonEmptyString(payload.service) ||
    !isNonEmptyString(payload.schemaVersion) ||
    !isNonEmptyString(payload.timestamp)
  ) {
    throw invalidResponseError(status, "Invalid /api/health response payload");
  }
  return {
    status: "ok",
    service: payload.service,
    schemaVersion: payload.schemaVersion,
    timestamp: payload.timestamp,
  };
}

function parseProjectSummary(value: unknown, status: number): ProjectSummary {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.name) ||
    !(value.description === null || typeof value.description === "string") ||
    typeof value.updatedAt !== "string" ||
    typeof value.createdAt !== "string"
  ) {
    throw invalidResponseError(status, "Invalid project summary payload");
  }
  const unitSystem = parseWithSchema("project summary unitSystem", value.unitSystem, status, (v) =>
    UnitSystemSchema.safeParse(v),
  );
  return {
    id: value.id,
    name: value.name,
    description: value.description,
    unitSystem,
    updatedAt: value.updatedAt,
    createdAt: value.createdAt,
  };
}

function parseProjectSummaryList(payload: unknown, status: number): ProjectSummary[] {
  if (!Array.isArray(payload)) {
    throw invalidResponseError(status, "Expected an array of project summaries");
  }
  return payload.map((item) => parseProjectSummary(item, status));
}

function parseScenarioList(payload: unknown, status: number): Scenario[] {
  if (!Array.isArray(payload)) {
    throw invalidResponseError(status, "Expected an array of scenarios");
  }
  return payload.map((item) =>
    parseWithSchema("scenario", item, status, (v) => ScenarioSchema.safeParse(v)),
  );
}

function parseDiscardScenarioResult(payload: unknown, status: number): DiscardScenarioResult {
  if (
    !isRecord(payload) ||
    !isNonEmptyString(payload.discardedScenarioId) ||
    payload.status !== "archived" ||
    !isNonEmptyString(payload.activeScenarioId)
  ) {
    throw invalidResponseError(status, "Invalid discard scenario response payload");
  }
  return {
    discardedScenarioId: payload.discardedScenarioId,
    status: "archived",
    activeScenarioId: payload.activeScenarioId,
  };
}

function parseImportedProjectResult(payload: unknown, status: number): ImportedProjectResult {
  if (!isRecord(payload) || !Array.isArray(payload.scenarios) || payload.scenarios.length === 0) {
    throw invalidResponseError(status, "Invalid imported project response payload");
  }
  const project = parseWithSchema("project", payload.project, status, (v) => ProjectSchema.safeParse(v));
  const scenarios = payload.scenarios.map((s) =>
    parseWithSchema("scenario", s, status, (v) => ScenarioSchema.safeParse(v)),
  );
  return { project, scenarios };
}

function parseFloorPlanList(payload: unknown, status: number): FloorPlanReference[] {
  if (!Array.isArray(payload)) {
    throw invalidResponseError(status, "Expected an array of floor plan references");
  }
  return payload.map((item) =>
    parseWithSchema("floor plan reference", item, status, (v) => FloorPlanReferenceSchema.safeParse(v)),
  );
}

function parseStringArray(value: unknown, status: number, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw invalidResponseError(status, `Expected string array for ${label}`);
  }
  return value as string[];
}

function parseFloorPlanExtractionResult(payload: unknown, status: number): FloorPlanExtractionResult {
  if (!isRecord(payload) || !isNonEmptyString(payload.extractorName) || !isRecord(payload.candidates)) {
    throw invalidResponseError(status, "Invalid floor plan extraction response payload");
  }
  const { walls, rooms, warnings, confidenceNotes } = payload.candidates;
  if (!Array.isArray(walls) || !Array.isArray(rooms)) {
    throw invalidResponseError(status, "Expected walls and rooms arrays in extraction candidates");
  }
  return {
    extractorName: payload.extractorName,
    candidates: {
      walls: walls.map((item) =>
        parseWithSchema("extracted wall", item, status, (v) => WallSchema.safeParse(v)),
      ),
      rooms: rooms.map((item) =>
        parseWithSchema("extracted room", item, status, (v) => RoomAreaSchema.safeParse(v)),
      ),
      warnings: parseStringArray(warnings, status, "extraction warnings"),
      confidenceNotes: parseStringArray(confidenceNotes, status, "extraction confidenceNotes"),
    },
  };
}

function parseAssistantChatResponse(payload: unknown, status: number): AssistantChatResponse {
  if (
    !isRecord(payload) ||
    typeof payload.reply !== "string" ||
    !Array.isArray(payload.toolCallLog) ||
    !(payload.createdDraftScenarioId === null || isNonEmptyString(payload.createdDraftScenarioId)) ||
    typeof payload.turnsUsed !== "number" ||
    !Number.isInteger(payload.turnsUsed) ||
    payload.turnsUsed < 0 ||
    !isNonEmptyString(payload.providerName) ||
    typeof payload.isRemote !== "boolean"
  ) {
    throw invalidResponseError(status, "Invalid assistant chat response payload");
  }
  const toolCallLog = payload.toolCallLog.map((entry) =>
    parseWithSchema("tool call log entry", entry, status, (v) => ToolCallLogEntrySchema.safeParse(v)),
  );
  const assumptions = parseStringArray(payload.assumptions, status, "assistant assumptions");
  return {
    reply: payload.reply,
    toolCallLog,
    createdDraftScenarioId: payload.createdDraftScenarioId,
    assumptions,
    turnsUsed: payload.turnsUsed,
    providerName: payload.providerName,
    isRemote: payload.isRemote,
  };
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const rawText = await response.text().catch(() => "");
  if (rawText.length > 0) {
    try {
      const body: unknown = JSON.parse(rawText);
      if (isRecord(body) && isRecord(body.error)) {
        const { code, message, details } = body.error;
        if (typeof code === "string" && typeof message === "string") {
          return new ApiError({ code, message, status: response.status, details });
        }
      }
    } catch {
      // Fall through to generic HTTP error when body is not JSON.
    }
  }
  return new ApiError({
    code: `ERR_HTTP_${response.status}`,
    message: rawText || response.statusText || `Request failed with status ${response.status}`,
    status: response.status,
  });
}

async function readJsonPayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    throw invalidResponseError(
      response.status,
      "Expected valid JSON response from server",
      error instanceof Error ? error.message : undefined,
    );
  }
}

export function createApiClient(options: ApiClientOptions = {}) {
  const rawBase = options.baseUrl ?? "";
  const baseUrl = rawBase.endsWith("/") ? rawBase.slice(0, -1) : rawBase;
  const getFetch = (): typeof fetch => options.fetchImpl ?? globalThis.fetch;

  async function request(path: string, init?: RequestInit): Promise<Response> {
    const response = await getFetch()(`${baseUrl}${path}`, init);
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return response;
  }

  async function requestJson(path: string, init?: RequestInit) {
    const response = await request(path, init);
    return { status: response.status, data: await readJsonPayload(response) };
  }

  const jsonInit = (method: string, body: unknown, signal?: AbortSignal): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

  const signalInit = (signal?: AbortSignal): RequestInit | undefined => (signal ? { signal } : undefined);

  return {
    async getHealth(signal?: AbortSignal): Promise<HealthResponse> {
      const { status, data } = await requestJson("/api/health", signalInit(signal));
      return parseHealthResponse(data, status);
    },
    async listProjects(signal?: AbortSignal): Promise<ProjectSummary[]> {
      const { status, data } = await requestJson("/api/projects", signalInit(signal));
      return parseProjectSummaryList(data, status);
    },
    async getProject(id: string, signal?: AbortSignal): Promise<Project> {
      const { status, data } = await requestJson(`/api/projects/${encodeURIComponent(id)}`, signalInit(signal));
      return parseWithSchema("project", data, status, (v) => ProjectSchema.safeParse(v));
    },
    async createProject(input: CreateProjectInput, signal?: AbortSignal): Promise<Project> {
      const { status, data } = await requestJson("/api/projects", jsonInit("POST", input, signal));
      return parseWithSchema("project", data, status, (v) => ProjectSchema.safeParse(v));
    },
    async updateProject(id: string, patch: UpdateProjectInput, signal?: AbortSignal): Promise<Project> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(id)}`,
        jsonInit("PATCH", patch, signal),
      );
      return parseWithSchema("project", data, status, (v) => ProjectSchema.safeParse(v));
    },
    async deleteProject(id: string, signal?: AbortSignal): Promise<void> {
      await request(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE", ...signalInit(signal) });
    },
    async exportProject(id: string, signal?: AbortSignal): Promise<ProjectExportEnvelope> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(id)}/export`,
        signalInit(signal),
      );
      return parseWithSchema("project export envelope", data, status, (v) =>
        ProjectExportEnvelopeSchema.safeParse(v),
      );
    },
    async importProject(envelope: ProjectExportEnvelope, signal?: AbortSignal): Promise<ImportedProjectResult> {
      const validated = ProjectExportEnvelopeSchema.parse(envelope);
      const { status, data } = await requestJson("/api/projects/import", jsonInit("POST", validated, signal));
      return parseImportedProjectResult(data, status);
    },
    async listScenarios(projectId: string, signal?: AbortSignal): Promise<Scenario[]> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/scenarios`,
        signalInit(signal),
      );
      return parseScenarioList(data, status);
    },
    async getScenario(projectId: string, scenarioId: string, signal?: AbortSignal): Promise<Scenario> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/scenarios/${encodeURIComponent(scenarioId)}`,
        signalInit(signal),
      );
      return parseWithSchema("scenario", data, status, (v) => ScenarioSchema.safeParse(v));
    },
    async updateScenario(
      projectId: string,
      scenarioId: string,
      patch: UpdateScenarioInput,
      signal?: AbortSignal,
    ): Promise<Scenario> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/scenarios/${encodeURIComponent(scenarioId)}`,
        jsonInit("PATCH", patch, signal),
      );
      return parseWithSchema("scenario", data, status, (v) => ScenarioSchema.safeParse(v));
    },
    async createScenarioDraft(
      projectId: string,
      input: CreateScenarioDraftInput,
      signal?: AbortSignal,
    ): Promise<Scenario> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/scenarios`,
        jsonInit("POST", input, signal),
      );
      return parseWithSchema("scenario", data, status, (v) => ScenarioSchema.safeParse(v));
    },
    async applyScenarioOperation(
      projectId: string,
      scenarioId: string,
      operation: ScenarioOperation,
      signal?: AbortSignal,
    ): Promise<Scenario> {
      const validated = ScenarioOperationSchema.parse(operation);
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/scenarios/${encodeURIComponent(scenarioId)}/operations`,
        jsonInit("POST", validated, signal),
      );
      return parseWithSchema("scenario", data, status, (v) => ScenarioSchema.safeParse(v));
    },
    async getScenarioDiff(
      projectId: string,
      scenarioId: string,
      signal?: AbortSignal,
    ): Promise<ScenarioDiff> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/scenarios/${encodeURIComponent(scenarioId)}/diff`,
        signalInit(signal),
      );
      return parseWithSchema("scenario diff", data, status, (v) => ScenarioDiffSchema.safeParse(v));
    },
    async approveScenario(
      projectId: string,
      scenarioId: string,
      signal?: AbortSignal,
    ): Promise<ApprovalResult> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/scenarios/${encodeURIComponent(scenarioId)}/approve`,
        jsonInit("POST", {}, signal),
      );
      return parseWithSchema("approval result", data, status, (v) =>
        ApprovalResultSchema.safeParse(v),
      );
    },
    async discardScenario(
      projectId: string,
      scenarioId: string,
      signal?: AbortSignal,
    ): Promise<DiscardScenarioResult> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/scenarios/${encodeURIComponent(scenarioId)}/discard`,
        jsonInit("POST", {}, signal),
      );
      return parseDiscardScenarioResult(data, status);
    },
    getFloorPlanFileUrl(projectId: string, assetId: string): string {
      return `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/floor-plans/${encodeURIComponent(assetId)}/file`;
    },
    async listFloorPlans(projectId: string, signal?: AbortSignal): Promise<FloorPlanReference[]> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/floor-plans`,
        signalInit(signal),
      );
      return parseFloorPlanList(data, status);
    },
    async uploadFloorPlan(
      projectId: string,
      input: UploadFloorPlanInput,
      signal?: AbortSignal,
    ): Promise<FloorPlanReference> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/floor-plans`,
        jsonInit("POST", input, signal),
      );
      return parseWithSchema("floor plan reference", data, status, (v) =>
        FloorPlanReferenceSchema.safeParse(v),
      );
    },
    async calibrateFloorPlan(
      projectId: string,
      assetId: string,
      input: CalibrateFloorPlanInput,
      signal?: AbortSignal,
    ): Promise<FloorPlanReference> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/floor-plans/${encodeURIComponent(assetId)}/calibration`,
        jsonInit("PATCH", input, signal),
      );
      return parseWithSchema("floor plan reference", data, status, (v) =>
        FloorPlanReferenceSchema.safeParse(v),
      );
    },
    async extractFloorPlanCandidates(
      projectId: string,
      assetId: string,
      signal?: AbortSignal,
    ): Promise<FloorPlanExtractionResult> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/floor-plans/${encodeURIComponent(assetId)}/extract`,
        jsonInit("POST", {}, signal),
      );
      return parseFloorPlanExtractionResult(data, status);
    },
    async deleteFloorPlan(projectId: string, assetId: string, signal?: AbortSignal): Promise<void> {
      await request(
        `/api/projects/${encodeURIComponent(projectId)}/floor-plans/${encodeURIComponent(assetId)}`,
        { method: "DELETE", ...signalInit(signal) },
      );
    },
    async sendAssistantChat(
      projectId: string,
      input: AssistantChatRequest,
      signal?: AbortSignal,
    ): Promise<AssistantChatResponse> {
      const { status, data } = await requestJson(
        `/api/projects/${encodeURIComponent(projectId)}/assistant/chat`,
        jsonInit("POST", input, signal),
      );
      return parseAssistantChatResponse(data, status);
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

const defaultClient = createApiClient();
export const getHealth = (signal?: AbortSignal) => defaultClient.getHealth(signal);
export const listProjects = (signal?: AbortSignal) => defaultClient.listProjects(signal);
export const getProject = (id: string, signal?: AbortSignal) => defaultClient.getProject(id, signal);
export const createProject = (input: CreateProjectInput, signal?: AbortSignal) => defaultClient.createProject(input, signal);
export const updateProject = (id: string, patch: UpdateProjectInput, signal?: AbortSignal) => defaultClient.updateProject(id, patch, signal);
export const deleteProject = (id: string, signal?: AbortSignal) => defaultClient.deleteProject(id, signal);
export const exportProject = (id: string, signal?: AbortSignal) => defaultClient.exportProject(id, signal);
export const importProject = (envelope: ProjectExportEnvelope, signal?: AbortSignal) => defaultClient.importProject(envelope, signal);
export const listScenarios = (projectId: string, signal?: AbortSignal) => defaultClient.listScenarios(projectId, signal);
export const getScenario = (projectId: string, scenarioId: string, signal?: AbortSignal) => defaultClient.getScenario(projectId, scenarioId, signal);
export const updateScenario = (projectId: string, scenarioId: string, patch: UpdateScenarioInput, signal?: AbortSignal) => defaultClient.updateScenario(projectId, scenarioId, patch, signal);
export const createScenarioDraft = (projectId: string, input: CreateScenarioDraftInput, signal?: AbortSignal) => defaultClient.createScenarioDraft(projectId, input, signal);
export const applyScenarioOperation = (projectId: string, scenarioId: string, operation: ScenarioOperation, signal?: AbortSignal) => defaultClient.applyScenarioOperation(projectId, scenarioId, operation, signal);
export const getScenarioDiff = (projectId: string, scenarioId: string, signal?: AbortSignal) => defaultClient.getScenarioDiff(projectId, scenarioId, signal);
export const approveScenario = (projectId: string, scenarioId: string, signal?: AbortSignal) => defaultClient.approveScenario(projectId, scenarioId, signal);
export const discardScenario = (projectId: string, scenarioId: string, signal?: AbortSignal) => defaultClient.discardScenario(projectId, scenarioId, signal);
export const getFloorPlanFileUrl = (projectId: string, assetId: string) => defaultClient.getFloorPlanFileUrl(projectId, assetId);
export const listFloorPlans = (projectId: string, signal?: AbortSignal) => defaultClient.listFloorPlans(projectId, signal);
export const uploadFloorPlan = (projectId: string, input: UploadFloorPlanInput, signal?: AbortSignal) => defaultClient.uploadFloorPlan(projectId, input, signal);
export const calibrateFloorPlan = (projectId: string, assetId: string, input: CalibrateFloorPlanInput, signal?: AbortSignal) => defaultClient.calibrateFloorPlan(projectId, assetId, input, signal);
export const extractFloorPlanCandidates = (projectId: string, assetId: string, signal?: AbortSignal) => defaultClient.extractFloorPlanCandidates(projectId, assetId, signal);
export const deleteFloorPlan = (projectId: string, assetId: string, signal?: AbortSignal) => defaultClient.deleteFloorPlan(projectId, assetId, signal);
export const sendAssistantChat = (projectId: string, input: AssistantChatRequest, signal?: AbortSignal) => defaultClient.sendAssistantChat(projectId, input, signal);
