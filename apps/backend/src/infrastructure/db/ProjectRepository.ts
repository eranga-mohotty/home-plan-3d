import {
  ProjectSchema,
  type Project,
  type UnitSystem,
} from "@hometwin/shared-schemas";
import type { DatabaseExecutor } from "./database.js";
import type { ProjectRow } from "./schema.js";

export interface ProjectSummary {
  id: string;
  name: string;
  description: string | null;
  unitSystem: UnitSystem;
  updatedAt: string;
  createdAt: string;
}

export interface ProjectRecord {
  project: Project;
  description: string | null;
}

function parseProjectRow(row: ProjectRow): Project {
  const parsed: unknown = JSON.parse(row.data_json);
  return ProjectSchema.parse(parsed);
}

export class ProjectRepository {
  constructor(private readonly db: DatabaseExecutor) {}

  async listSummaries(): Promise<ProjectSummary[]> {
    const rows = await this.db
      .selectFrom("projects")
      .select([
        "id",
        "name",
        "description",
        "unit_system",
        "updated_at",
        "created_at",
      ])
      .orderBy("updated_at", "desc")
      .orderBy("id", "asc")
      .execute();

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      unitSystem: row.unit_system,
      updatedAt: row.updated_at,
      createdAt: row.created_at,
    }));
  }

  async findById(id: string): Promise<Project | null> {
    const row = await this.db
      .selectFrom("projects")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();

    return row ? parseProjectRow(row) : null;
  }

  async findRecordById(id: string): Promise<ProjectRecord | null> {
    const row = await this.db
      .selectFrom("projects")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();

    if (!row) {
      return null;
    }

    return {
      project: parseProjectRow(row),
      description: row.description,
    };
  }

  async create(
    project: Project,
    description: string | null = null,
  ): Promise<Project> {
    const validated = ProjectSchema.parse(project);

    await this.db
      .insertInto("projects")
      .values({
        id: validated.id,
        name: validated.name,
        description,
        unit_system: validated.displayUnitSystem,
        active_scenario_id: validated.activeScenarioId,
        data_json: JSON.stringify(validated),
        created_at: validated.createdAt,
        updated_at: validated.updatedAt,
      })
      .execute();

    return validated;
  }

  async update(
    project: Project,
    description?: string | null,
  ): Promise<Project | null> {
    const validated = ProjectSchema.parse(project);

    const updateValues = {
      name: validated.name,
      unit_system: validated.displayUnitSystem,
      active_scenario_id: validated.activeScenarioId,
      data_json: JSON.stringify(validated),
      updated_at: validated.updatedAt,
      ...(description !== undefined ? { description } : {}),
    };

    const result = await this.db
      .updateTable("projects")
      .set(updateValues)
      .where("id", "=", validated.id)
      .executeTakeFirst();

    return result.numUpdatedRows > 0n ? validated : null;
  }

  async deleteById(id: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom("projects")
      .where("id", "=", id)
      .executeTakeFirst();

    return result.numDeletedRows > 0n;
  }
}
