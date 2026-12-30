import {
  FloorPlanReferenceSchema,
  type FloorPlanReference,
} from "@hometwin/shared-schemas";
import type { DatabaseExecutor } from "./database.js";
import type { AssetRow } from "./schema.js";

function parseAssetRow(row: AssetRow): FloorPlanReference {
  const parsed: unknown = JSON.parse(row.data_json);
  return FloorPlanReferenceSchema.parse(parsed);
}

export class AssetRepository {
  constructor(private readonly db: DatabaseExecutor) {}

  async listByProjectId(projectId: string): Promise<FloorPlanReference[]> {
    const rows = await this.db
      .selectFrom("assets")
      .selectAll()
      .where("project_id", "=", projectId)
      .orderBy("created_at", "asc")
      .orderBy("id", "asc")
      .execute();

    return rows.map(parseAssetRow);
  }

  async findById(
    projectId: string,
    assetId: string,
  ): Promise<FloorPlanReference | null> {
    const row = await this.db
      .selectFrom("assets")
      .selectAll()
      .where("project_id", "=", projectId)
      .where("id", "=", assetId)
      .executeTakeFirst();

    return row ? parseAssetRow(row) : null;
  }

  async create(
    projectId: string,
    ref: FloorPlanReference,
    sizeBytes: number,
    nowIso: string = new Date().toISOString(),
  ): Promise<FloorPlanReference> {
    const validated = FloorPlanReferenceSchema.parse(ref);

    await this.db
      .insertInto("assets")
      .values({
        id: validated.id,
        project_id: projectId,
        floor_id: validated.floorId,
        file_name: validated.fileName,
        mime_type: validated.mimeType,
        size_bytes: sizeBytes,
        storage_key: validated.storageKey,
        data_json: JSON.stringify(validated),
        created_at: nowIso,
        updated_at: nowIso,
      })
      .execute();

    return validated;
  }

  async update(
    projectId: string,
    ref: FloorPlanReference,
    nowIso: string = new Date().toISOString(),
  ): Promise<FloorPlanReference | null> {
    const validated = FloorPlanReferenceSchema.parse(ref);

    const result = await this.db
      .updateTable("assets")
      .set({
        floor_id: validated.floorId,
        file_name: validated.fileName,
        mime_type: validated.mimeType,
        storage_key: validated.storageKey,
        data_json: JSON.stringify(validated),
        updated_at: nowIso,
      })
      .where("project_id", "=", projectId)
      .where("id", "=", validated.id)
      .executeTakeFirst();

    return result.numUpdatedRows > 0n ? validated : null;
  }

  async deleteById(projectId: string, assetId: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom("assets")
      .where("project_id", "=", projectId)
      .where("id", "=", assetId)
      .executeTakeFirst();

    return result.numDeletedRows > 0n;
  }
}
