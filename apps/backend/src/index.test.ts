import { describe, expect, it } from "vitest";
import { getBackendMetadata } from "./index.js";

describe("@hometwin/backend", () => {
  it("reports aligned workspace schema versions", () => {
    expect(getBackendMetadata()).toEqual({
      service: "@hometwin/backend",
      schemaVersion: "1.0.0",
      geometrySchemaVersion: "1.0.0",
    });
  });
});
