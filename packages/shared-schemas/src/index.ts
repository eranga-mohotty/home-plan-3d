import { z } from "zod";

export const SCHEMA_VERSION = "1.0.0" as const;

export const SchemaVersionSchema = z.literal(SCHEMA_VERSION);

export type SchemaVersion = z.infer<typeof SchemaVersionSchema>;

export * from "./geometry.js";
export * from "./project.js";
export * from "./scenario.js";
export * from "./tools.js";
