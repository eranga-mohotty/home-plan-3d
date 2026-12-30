import { describe, expect, it } from "vitest";
import { getAppMetadata } from "./appMeta.js";

describe("@hometwin/frontend", () => {
  it("aligns frontend metadata with workspace schema versions", () => {
    expect(getAppMetadata()).toEqual({
      title: "HomeTwin",
      schemaVersion: "1.0.0",
      geometrySchemaVersion: "1.0.0",
    });
  });
});
