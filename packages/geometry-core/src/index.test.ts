import { describe, expect, it } from "vitest";
import { GEOMETRY_CORE_SCHEMA_VERSION } from "./index.js";

describe("@hometwin/geometry-core", () => {
  it("re-exports the workspace schema version", () => {
    expect(GEOMETRY_CORE_SCHEMA_VERSION).toBe("1.0.0");
  });
});
