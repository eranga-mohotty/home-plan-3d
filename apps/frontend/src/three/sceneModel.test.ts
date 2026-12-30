import {
  FloorSchema,
  type GeometryType,
  GeometryTypeSchema,
  RoomAreaSchema,
  type SceneObject,
  SceneObjectSchema,
  WallSchema,
} from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import rawPoolPatio from "../../../../samples/pool-patio.hometwin.json";
import {
  buildObjectRenderDescriptor,
  buildSceneWallViewModel,
  computeOrbitCameraPosition,
  computeSceneBounds,
  getRoomFloorColor,
  getWallSurfaceStyle,
  presetToOrbitState,
  type SceneFloorModel,
} from "./sceneModel.js";

const BASE_MEASUREMENT = {
  sourceType: "measured" as const,
  verifiedByUser: true,
  updatedAt: "2026-12-30T00:00:00.000Z",
};

function makeObject(
  overrides: Partial<SceneObject> & Pick<SceneObject, "id" | "geometryType">,
): SceneObject {
  const { id, geometryType, ...rest } = overrides;
  const base: SceneObject = {
    id,
    floorId: "floor-0",
    parentAreaId: null,
    name: id,
    category: "other",
    geometryType,
    position: { x: 2, y: 0, z: 3 },
    rotationDeg: 0,
    dimensions: { width: 4, height: 2, depth: 2 },
    castsShadow: true,
    status: "existing",
    measurement: BASE_MEASUREMENT,
    ...rest,
  };
  return SceneObjectSchema.parse(base);
}

describe("sceneModel", () => {
  it("builds segmented wall view-models with real door/window cutouts and exact Three.js Y-rotation", () => {
    const wall = WallSchema.parse({
      id: "wall-test",
      floorId: "floor-0",
      startPoint: { x: 1, z: 2 },
      endPoint: { x: 1, z: 7 }, // 5m along +Z => atan2(5, 0) = +PI/2 => rotation.y = -PI/2
      thickness: 0.2,
      height: 2.8,
      isExterior: true,
      openings: [
        {
          id: "win-1",
          wallId: "wall-test",
          type: "window",
          offsetAlongWall: 1.0,
          width: 1.5,
          height: 1.2,
          sillHeight: 0.9,
          measurement: BASE_MEASUREMENT,
        },
        {
          id: "door-1",
          wallId: "wall-test",
          type: "door",
          offsetAlongWall: 3.2,
          width: 0.9,
          height: 2.1,
          sillHeight: 0.0,
          measurement: BASE_MEASUREMENT,
        },
      ],
      measurement: BASE_MEASUREMENT,
    });

    const vm = buildSceneWallViewModel(wall, 0.25);

    expect(vm.length).toBeCloseTo(5.0, 6);
    expect(vm.angleRad).toBeCloseTo(Math.PI / 2, 6);
    expect(vm.rotationY).toBeCloseTo(-Math.PI / 2, 6);
    expect(vm.origin).toEqual({ x: 1, y: 0.25, z: 2 });
    // Segments: full [0..1], win sill, win header, full [2.5..3.2], door header, full [4.1..5]
    expect(vm.segments).toHaveLength(6);
    expect(vm.segments.map((seg) => seg.kind)).toEqual([
      "full",
      "sill",
      "header",
      "full",
      "header",
      "full",
    ]);
    expect(vm.openingFrames).toHaveLength(2);
    expect(vm.grossAreaSqM).toBeCloseTo(14.0, 6);
    expect(vm.openingAreaSqM).toBeCloseTo(1.5 * 1.2 + 0.9 * 2.1, 6);
    expect(vm.netAreaSqM).toBeCloseTo(vm.grossAreaSqM - vm.openingAreaSqM, 6);

    const inferredStyle = getWallSurfaceStyle(
      { ...wall, measurement: { ...BASE_MEASUREMENT, sourceType: "inferred" } },
      false,
      true,
    );
    const plainStyle = getWallSurfaceStyle(
      { ...wall, measurement: { ...BASE_MEASUREMENT, sourceType: "inferred" } },
      false,
      false,
    );
    expect(inferredStyle.color).not.toBe(plainStyle.color);
    expect(getWallSurfaceStyle(wall, true, true).emissiveIntensity).toBeGreaterThan(0);
  });

  it("handles every GeometryType in GeometryTypeSchema with bottom-center bounds and clockwise rotation", () => {
    const allTypes: GeometryType[] = GeometryTypeSchema.options;
    expect(allTypes).toContain("composite_counter");
    expect(allTypes).toContain("pool_basin");
    expect(allTypes).toContain("pergola_frame");
    expect(allTypes).toContain("roof_plane");
    expect(allTypes).toContain("fence_run");
    expect(allTypes).toContain("screen_plane");

    for (const geometryType of allTypes) {
      const obj = makeObject({
        id: `obj-${geometryType}`,
        geometryType,
        rotationDeg: 90,
        dimensions: { width: 4, height: 2.4, depth: 1.8 },
        ...(geometryType === "extruded_polygon"
          ? {
              polygon2D: [
                { x: -1, z: -1 },
                { x: 1, z: -1 },
                { x: 1, z: 1 },
                { x: -1, z: 1 },
              ],
            }
          : {}),
      });

      const desc = buildObjectRenderDescriptor(obj);
      expect(desc.geometryType).toBe(geometryType);
      expect(desc.position).toEqual([2, 0, 3]);
      expect(desc.rotationY).toBeCloseTo(-Math.PI / 2, 6);
      expect(desc.bounds).toEqual({ width: 4, height: 2.4, depth: 1.8, centerY: 1.2 });

      if (geometryType === "extruded_polygon") {
        expect(desc.extrudePolygon?.pointsXZ).toHaveLength(4);
        expect(desc.extrudePolygon?.height).toBeCloseTo(2.4, 6);
      } else {
        expect(desc.parts.length).toBeGreaterThan(0);
        // Every solid primitive stays within local Y [0, height].
        for (const part of desc.parts) {
          const halfH = part.args[part.kind === "cylinder" ? 2 : 1] / 2;
          expect(part.position[1] - halfH).toBeGreaterThanOrEqual(-1e-6);
          expect(part.position[1] + halfH).toBeLessThanOrEqual(2.4 + 1e-6);
        }

        const tinyDesc = buildObjectRenderDescriptor(
          makeObject({
            id: `tiny-${geometryType}`,
            geometryType,
            dimensions: { width: 0.05, height: 0.01, depth: 0.05 },
          }),
        );
        for (const part of tinyDesc.parts) {
          const halfH = part.args[part.kind === "cylinder" ? 2 : 1] / 2;
          expect(part.position[1] - halfH).toBeGreaterThanOrEqual(-1e-6);
          expect(part.position[1] + halfH).toBeLessThanOrEqual(0.01 + 1e-6);
          expect(part.args[0]).toBeGreaterThan(0);
          expect(part.args[1]).toBeGreaterThan(0);
          expect(part.args[2]).toBeGreaterThan(0);
        }
      }
    }
  });

  it("builds distinct structural parts for pool_basin, pergola_frame, roof_plane, fence_run, and screen_plane", () => {
    const pool = buildObjectRenderDescriptor(
      makeObject({
        id: "pool",
        geometryType: "pool_basin",
        dimensions: { width: 6, height: 0.1, depth: 3 },
        castsShadow: false,
      }),
    );
    expect(pool.parts.some((part) => part.key === "water-surface" && !part.castShadow)).toBe(true);
    expect(pool.parts.filter((part) => part.key.startsWith("coping-"))).toHaveLength(4);

    const pergola = buildObjectRenderDescriptor(
      makeObject({
        id: "pergola",
        geometryType: "pergola_frame",
        dimensions: { width: 4.8, height: 2.6, depth: 3.4 },
      }),
    );
    expect(pergola.parts.filter((part) => part.key.startsWith("post-"))).toHaveLength(4);
    expect(pergola.parts.filter((part) => part.key.startsWith("beam-"))).toHaveLength(2);
    expect(pergola.parts.filter((part) => part.key.startsWith("rafter-")).length).toBeGreaterThanOrEqual(3);

    const roof = buildObjectRenderDescriptor(
      makeObject({
        id: "roof",
        geometryType: "roof_plane",
        dimensions: { width: 10.2, height: 0.18, depth: 0.7 },
      }),
    );
    expect(roof.parts.map((part) => part.key)).toEqual(["soffit", "roof-deck"]);

    const fence = buildObjectRenderDescriptor(
      makeObject({
        id: "fence",
        geometryType: "fence_run",
        dimensions: { width: 5, height: 2, depth: 0.12 },
      }),
    );
    expect(fence.parts.some((part) => part.key === "top-cap")).toBe(true);
    expect(fence.parts.filter((part) => part.key.startsWith("post-")).length).toBeGreaterThanOrEqual(3);
    expect(fence.parts.filter((part) => part.key.startsWith("panel-")).length).toBeGreaterThanOrEqual(2);

    const screen = buildObjectRenderDescriptor(
      makeObject({
        id: "screen",
        geometryType: "screen_plane",
        dimensions: { width: 2.8, height: 1.6, depth: 0.08 },
      }),
    );
    expect(screen.parts.some((part) => part.key === "screen-canvas")).toBe(true);
    expect(screen.parts.filter((part) => part.key.startsWith("frame-"))).toHaveLength(4);
  });

  it("applies ghostMode styling for existing and proposed scenario overlays", () => {
    const obj = makeObject({ id: "counter", geometryType: "composite_counter" });
    const existing = buildObjectRenderDescriptor(obj, "existing");
    const proposed = buildObjectRenderDescriptor(obj, "proposed");

    expect(existing.parts.every((part) => part.transparent && part.opacity <= 0.35 && !part.castShadow)).toBe(
      true,
    );
    expect(proposed.parts.every((part) => part.colorHex === "#10b981" && part.transparent)).toBe(true);
  });

  it("loads and computes wall segments, object descriptors, and bounds from samples/pool-patio.hometwin.json", () => {
    const scenario = rawPoolPatio.scenarios[0];
    const parsedFloor = FloorSchema.parse(scenario?.snapshot.floors[0]);
    const rooms = (scenario?.snapshot.rooms ?? []).map((room) => RoomAreaSchema.parse(room));
    const walls = (scenario?.snapshot.walls ?? []).map((wall) => WallSchema.parse(wall));
    const objects = (scenario?.snapshot.objects ?? []).map((obj) => SceneObjectSchema.parse(obj));

    const floorModel: SceneFloorModel = {
      floor: parsedFloor,
      rooms,
      walls,
      objects,
    };

    const rearWall = walls[0];
    expect(rearWall).toBeDefined();
    if (!rearWall) return;
    const wallVm = buildSceneWallViewModel(rearWall, parsedFloor.elevation);
    expect(wallVm.length).toBeCloseTo(10.0, 6);
    expect(wallVm.rotationY).toBeCloseTo(0, 6);
    // Sliding door [1.5, 3.9] height 2.2m inside 3.0m wall => full, header, full.
    expect(wallVm.segments.map((seg) => seg.kind)).toEqual(["full", "header", "full"]);
    expect(wallVm.netAreaSqM).toBeCloseTo(30.0 - 2.4 * 2.2, 6);

    const fenceObj = floorModel.objects.find((item) => item.id === "obj-fence-west");
    expect(fenceObj).toBeDefined();
    if (!fenceObj) return;
    const fenceDesc = buildObjectRenderDescriptor(fenceObj);
    expect(fenceDesc.rotationY).toBeCloseTo(-Math.PI / 2, 6);
    expect(fenceDesc.position).toEqual([0, 0, 2.5]);

    const bounds = computeSceneBounds(floorModel);
    expect(bounds.sizeX).toBeGreaterThanOrEqual(13.0 - 1e-6);
    expect(bounds.sizeZ).toBeGreaterThanOrEqual(5.0 - 1e-6);
    expect(bounds.shadowHalfExtent).toBeGreaterThanOrEqual(14);
    expect(getRoomFloorColor("patio", true)).toBe("#cdc5b7");

    const topOrbit = presetToOrbitState("top", bounds.suggestedDistance);
    const camPos = computeOrbitCameraPosition([bounds.centerXZ.x, 1, bounds.centerXZ.z], topOrbit);
    expect(camPos[1]).toBeGreaterThan(10);
  });
});
