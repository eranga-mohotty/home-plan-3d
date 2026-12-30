import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, SchemaVersionSchema } from "./index.js";

describe("@hometwin/shared-schemas", () => {
  it("validates the current schema version literal", () => {
    expect(SchemaVersionSchema.parse(SCHEMA_VERSION)).toBe("1.0.0");
    expect(SchemaVersionSchema.safeParse("0.0.0").success).toBe(false);
  });
});
