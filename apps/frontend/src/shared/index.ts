export {
  ApiError,
  createApiClient,
  createProject,
  deleteProject,
  exportProject,
  getHealth,
  getProject,
  importProject,
  listProjects,
  updateProject,
} from "./api";
export type {
  ApiClient,
  ApiClientOptions,
  ApiErrorOptions,
  CreateProjectInput,
  HealthResponse,
  ImportedProjectResult,
  ProjectSummary,
  UpdateProjectInput,
} from "./api";
export { createLocalDemoApiClient } from "./localDemoApi";
export { useAutosave } from "./useAutosave";
export type {
  AutosaveStatus,
  UseAutosaveOptions,
  UseAutosaveResult,
} from "./useAutosave";
export {
  DEFAULT_CEILING_HEIGHT_METERS,
  DEFAULT_EXTERIOR_WALL_THICKNESS_METERS,
  addOpeningToWall,
  addSceneObject,
  createDefaultProjectDraft,
  createFourWallSampleWalls,
  extractPlanFloor,
  getActiveScenario,
  replacePlanFloor,
  toProjectExportEnvelope,
  updateEntityProvenance,
} from "./workspaceModel";
export type {
  EntityRef,
  ProjectWorkspace,
  ProvenanceUpdateOptions,
  SampleWallOptions,
  WorkspaceEntityKind,
} from "./workspaceModel";
