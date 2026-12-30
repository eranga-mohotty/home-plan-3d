import { GEOMETRY_CORE_SCHEMA_VERSION } from "@hometwin/geometry-core";
import { SCHEMA_VERSION } from "@hometwin/shared-schemas";

export function getBackendMetadata(): {
  service: string;
  schemaVersion: string;
  geometrySchemaVersion: string;
} {
  return {
    service: "@hometwin/backend",
    schemaVersion: SCHEMA_VERSION,
    geometrySchemaVersion: GEOMETRY_CORE_SCHEMA_VERSION,
  };
}
