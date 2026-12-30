import { GEOMETRY_CORE_SCHEMA_VERSION } from "@hometwin/geometry-core";
import { SCHEMA_VERSION } from "@hometwin/shared-schemas";

export interface AppMetadata {
  title: string;
  schemaVersion: string;
  geometrySchemaVersion: string;
}

export function getAppMetadata(): AppMetadata {
  return {
    title: "HomeTwin",
    schemaVersion: SCHEMA_VERSION,
    geometrySchemaVersion: GEOMETRY_CORE_SCHEMA_VERSION,
  };
}
