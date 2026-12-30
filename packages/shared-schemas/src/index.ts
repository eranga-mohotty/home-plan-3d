import { z } from "zod";

export const SCHEMA_VERSION = "1.0.0" as const;

export const SchemaVersionSchema = z.literal(SCHEMA_VERSION);

export type SchemaVersion = z.infer<typeof SchemaVersionSchema>;

export * from "./geometry.js";
