import type { ScenarioStatus, UnitSystem } from "@hometwin/shared-schemas";
import type { Insertable, Selectable, Updateable } from "kysely";

export interface ProjectsTable {
  id: string;
  name: string;
  description: string | null;
  unit_system: UnitSystem;
  active_scenario_id: string | null;
  data_json: string;
  created_at: string;
  updated_at: string;
}

export interface ScenariosTable {
  id: string;
  project_id: string;
  name: string;
  status: ScenarioStatus;
  base_scenario_id: string | null;
  data_json: string;
  created_at: string;
  updated_at: string;
}

export interface HomeTwinDatabase {
  projects: ProjectsTable;
  scenarios: ScenariosTable;
}

export type ProjectRow = Selectable<ProjectsTable>;
export type NewProjectRow = Insertable<ProjectsTable>;
export type ProjectUpdateRow = Updateable<ProjectsTable>;

export type ScenarioRow = Selectable<ScenariosTable>;
export type NewScenarioRow = Insertable<ScenariosTable>;
export type ScenarioUpdateRow = Updateable<ScenariosTable>;
