import { ScenarioSchema, type Scenario } from "@hometwin/shared-schemas";
import type { DatabaseExecutor } from "./database.js";
import type { ScenarioRow } from "./schema.js";

function parseScenarioRow(row: ScenarioRow): Scenario {
  const parsed: unknown = JSON.parse(row.data_json);
  return ScenarioSchema.parse(parsed);
}

export class ScenarioRepository {
  constructor(private readonly db: DatabaseExecutor) {}

  async listByProjectId(projectId: string): Promise<Scenario[]> {
    const rows = await this.db
      .selectFrom("scenarios")
      .selectAll()
      .where("project_id", "=", projectId)
      .orderBy("created_at", "asc")
      .orderBy("id", "asc")
      .execute();

    return rows.map(parseScenarioRow);
  }

  async findById(
    projectId: string,
    scenarioId: string,
  ): Promise<Scenario | null> {
    const row = await this.db
      .selectFrom("scenarios")
      .selectAll()
      .where("project_id", "=", projectId)
      .where("id", "=", scenarioId)
      .executeTakeFirst();

    return row ? parseScenarioRow(row) : null;
  }

  async existsForProject(
    projectId: string,
    scenarioId: string,
  ): Promise<boolean> {
    const row = await this.db
      .selectFrom("scenarios")
      .select("id")
      .where("project_id", "=", projectId)
      .where("id", "=", scenarioId)
      .executeTakeFirst();

    return row !== undefined;
  }

  async create(scenario: Scenario): Promise<Scenario> {
    const validated = ScenarioSchema.parse(scenario);

    await this.db
      .insertInto("scenarios")
      .values({
        id: validated.id,
        project_id: validated.projectId,
        name: validated.name,
        status: validated.status,
        base_scenario_id: validated.baseScenarioId,
        data_json: JSON.stringify(validated),
        created_at: validated.createdAt,
        updated_at: validated.updatedAt,
      })
      .execute();

    return validated;
  }

  async update(scenario: Scenario): Promise<Scenario | null> {
    const validated = ScenarioSchema.parse(scenario);

    const result = await this.db
      .updateTable("scenarios")
      .set({
        name: validated.name,
        status: validated.status,
        base_scenario_id: validated.baseScenarioId,
        data_json: JSON.stringify(validated),
        updated_at: validated.updatedAt,
      })
      .where("project_id", "=", validated.projectId)
      .where("id", "=", validated.id)
      .executeTakeFirst();

    return result.numUpdatedRows > 0n ? validated : null;
  }

  async deleteById(projectId: string, scenarioId: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom("scenarios")
      .where("project_id", "=", projectId)
      .where("id", "=", scenarioId)
      .executeTakeFirst();

    return result.numDeletedRows > 0n;
  }
}
