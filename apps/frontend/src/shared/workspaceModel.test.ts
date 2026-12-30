import {
  ProjectExportEnvelopeSchema,
  ProjectSchema,
  type Opening,
  type SceneObject,
  type Wall,
} from "@hometwin/shared-schemas";
import { describe, expect, it } from "vitest";
import rawPoolPatio from "../../../../samples/pool-patio.hometwin.json";
import rawRectRoom from "../../../../samples/rect-room.hometwin.json";
import {
  addOpeningToWall,
  addSceneObject,
  createDefaultProjectDraft,
  createFourWallSampleWalls,
  extractPlanFloor,
  getActiveScenario,
  replacePlanFloor,
  toProjectExportEnvelope,
  updateEntityProvenance,
  type ProjectWorkspace,
} from "./workspaceModel";

const NOW_ISO = "2026-12-30T12:00:00.000Z";

function loadWorkspace(raw: unknown): ProjectWorkspace {
  const envelope = ProjectExportEnvelopeSchema.parse(raw);
  return { project: envelope.project, scenarios: envelope.scenarios };
}

function makeDoorOpening(id: string, wallId: string, offsetAlongWall: number, width = 0.9): Opening {
  return {
    id,
    wallId,
    type: "door",
    offsetAlongWall,
    width,
    height: 2.1,
    sillHeight: 0,
    swingDirection: "inward_right",
    measurement: {
      sourceType: "assumed",
      verifiedByUser: false,
      updatedAt: NOW_ISO,
    },
  };
}

function makeSampleObject(floorId: string, parentAreaId: string | null): SceneObject {
  return {
    id: "obj-lounge-chair",
    floorId,
    parentAreaId,
    name: "Lounge Chair",
    category: "furniture",
    geometryType: "box",
    position: { x: 2.5, y: 0, z: 2.0 },
    rotationDeg: 45,
    dimensions: { width: 0.8, height: 0.9, depth: 0.85 },
    castsShadow: true,
    colorHex: "#6B7280",
    status: "proposed",
    measurement: {
      sourceType: "assumed",
      verifiedByUser: false,
      updatedAt: NOW_ISO,
    },
  };
}

describe("workspaceModel", () => {
  it("extracts active floor from golden fixtures and preserves other floors on replace", () => {
    const rectWorkspace = loadWorkspace(rawRectRoom);
    const rectFloor = extractPlanFloor(rectWorkspace, "floor-0");
    expect(rectFloor.walls).toHaveLength(4);
    expect(rectFloor.rooms).toHaveLength(1);
    expect(rectFloor.objects).toHaveLength(2);

    const poolWorkspace = loadWorkspace(rawPoolPatio);
    const poolFloor = extractPlanFloor(poolWorkspace);
    expect(poolFloor.floor.id).toBe("floor-ground");
    expect(poolFloor.objects).toHaveLength(4);

    const baseScenario = getActiveScenario(rectWorkspace);
    const upperFloorWorkspace: ProjectWorkspace = {
      project: rectWorkspace.project,
      scenarios: [
        {
          ...baseScenario,
          snapshot: {
            ...baseScenario.snapshot,
            floors: [
              ...baseScenario.snapshot.floors,
              { id: "floor-1", name: "Upper Floor", levelIndex: 1, elevation: 2.7, ceilingHeight: 2.6 },
            ],
            walls: [
              ...baseScenario.snapshot.walls,
              {
                id: "wall-upper-1",
                floorId: "floor-1",
                startPoint: { x: 0, z: 0 },
                endPoint: { x: 3, z: 0 },
                thickness: 0.15,
                height: 2.6,
                isExterior: true,
                openings: [],
                measurement: { sourceType: "assumed", verifiedByUser: false, updatedAt: NOW_ISO },
              },
            ],
          },
        },
      ],
    };

    const editedFloor0 = extractPlanFloor(upperFloorWorkspace, "floor-0");
    const firstWall = editedFloor0.walls[0];
    if (!firstWall) {
      throw new Error("Expected first wall on floor-0");
    }
    const updatedWall: Wall = {
      ...firstWall,
      height: 2.8,
    };
    const nextFloor0 = {
      ...editedFloor0,
      walls: [updatedWall, ...editedFloor0.walls.slice(1)],
    };

    const merged = replacePlanFloor(upperFloorWorkspace, nextFloor0, NOW_ISO);
    expect(extractPlanFloor(merged, "floor-0").walls[0]?.height).toBe(2.8);
    expect(extractPlanFloor(merged, "floor-1").walls).toHaveLength(1);
    expect(ProjectSchema.parse(merged.project).updatedAt).toBe(NOW_ISO);
  });

  it("supports updating wall, room, and object and adding a wall via replacePlanFloor", () => {
    const workspace = loadWorkspace(rawRectRoom);
    const floorModel = extractPlanFloor(workspace);

    const newWall: Wall = {
      id: "wall-partition-1",
      floorId: floorModel.floor.id,
      startPoint: { x: 2.0, z: 0.0 },
      endPoint: { x: 2.0, z: 1.5 },
      thickness: 0.12,
      height: 2.7,
      isExterior: false,
      openings: [],
      measurement: { sourceType: "assumed", verifiedByUser: false, updatedAt: NOW_ISO },
    };

    const nextFloor = {
      ...floorModel,
      walls: [
        ...floorModel.walls.map((w) => (w.id === "wall-east" ? { ...w, thickness: 0.2 } : w)),
        newWall,
      ],
      rooms: floorModel.rooms.map((r) =>
        r.id === "room-study" ? { ...r, name: "Studio Office" } : r,
      ),
      objects: floorModel.objects.map((o) =>
        o.id === "obj-desk-1" ? { ...o, position: { ...o.position, x: 2.2 } } : o,
      ),
    };

    const updated = replacePlanFloor(workspace, nextFloor, NOW_ISO);
    const resultFloor = extractPlanFloor(updated);
    expect(resultFloor.walls).toHaveLength(5);
    expect(resultFloor.walls.find((w) => w.id === "wall-east")?.thickness).toBe(0.2);
    expect(resultFloor.rooms[0]?.name).toBe("Studio Office");
    expect(resultFloor.objects.find((o) => o.id === "obj-desk-1")?.position.x).toBe(2.2);

    const roundTripped = ProjectExportEnvelopeSchema.parse(toProjectExportEnvelope(updated, NOW_ISO));
    expect(ProjectSchema.parse(roundTripped.project)).toEqual(updated.project);
  });

  it("adds valid openings and rejects out-of-bounds or overlapping openings", () => {
    const workspace = loadWorkspace(rawRectRoom);
    const validDoor = makeDoorOpening("door-east-1", "wall-east", 0.5, 0.9);
    const withDoor = addOpeningToWall(workspace, "wall-east", validDoor, NOW_ISO);

    const eastWall = extractPlanFloor(withDoor).walls.find((w) => w.id === "wall-east");
    expect(eastWall?.openings).toHaveLength(1);
    expect(eastWall?.openings[0]?.id).toBe("door-east-1");

    expect(() =>
      addOpeningToWall(withDoor, "wall-east", makeDoorOpening("door-overlap", "wall-east", 1.0, 0.9)),
    ).toThrow();
    expect(() =>
      addOpeningToWall(withDoor, "wall-east", makeDoorOpening("door-too-wide", "wall-east", 2.5, 0.9)),
    ).toThrow();
    expect(() =>
      addOpeningToWall(withDoor, "wall-east", makeDoorOpening("door-wrong-wall", "wall-west", 0.2, 0.8)),
    ).toThrow();
  });

  it("adds a SceneObject and rejects invalid parentAreaId references", () => {
    const workspace = loadWorkspace(rawRectRoom);
    const updated = addSceneObject(workspace, makeSampleObject("floor-0", "room-study"), NOW_ISO);
    expect(extractPlanFloor(updated).objects).toHaveLength(3);
    expect(ProjectSchema.parse(updated.project).id).toBe("proj-rect-01");

    expect(() =>
      addSceneObject(workspace, { ...makeSampleObject("floor-0", "room-missing"), id: "obj-bad" }),
    ).toThrow();
  });

  it("updates provenance metadata for walls, rooms, objects, and openings", () => {
    const workspace = loadWorkspace(rawRectRoom);
    const w1 = updateEntityProvenance(
      workspace,
      { kind: "wall", id: "wall-north" },
      "documented",
      { verifiedByUser: false, sourceReference: "Plan A1", nowIso: NOW_ISO },
    );
    const wall = extractPlanFloor(w1).walls.find((w) => w.id === "wall-north");
    expect(wall?.measurement.sourceType).toBe("documented");
    expect(wall?.measurement.verifiedByUser).toBe(false);
    expect(wall?.measurement.sourceReference).toBe("Plan A1");

    const w2 = updateEntityProvenance(w1, { kind: "room", id: "room-study" }, "inferred", { nowIso: NOW_ISO });
    expect(extractPlanFloor(w2).rooms[0]?.measurement.sourceType).toBe("inferred");

    const w3 = updateEntityProvenance(w2, { kind: "object", id: "obj-desk-1" }, "assumed", { nowIso: NOW_ISO });
    expect(extractPlanFloor(w3).objects.find((o) => o.id === "obj-desk-1")?.measurement.sourceType).toBe("assumed");

    const w4 = updateEntityProvenance(w3, { kind: "opening", id: "win-north-1" }, "unknown", { nowIso: NOW_ISO });
    const updatedOpening = extractPlanFloor(w4)
      .walls.find((w) => w.id === "wall-north")
      ?.openings.find((o) => o.id === "win-north-1");
    expect(updatedOpening?.measurement.sourceType).toBe("unknown");

    expect(() =>
      updateEntityProvenance(workspace, { kind: "wall", id: "missing" }, "measured"),
    ).toThrow();
  });

  it("creates a valid default project draft and four-wall sample shell", () => {
    const draft = createDefaultProjectDraft("Garden Studio", "imperial", NOW_ISO);
    const parsedProject = ProjectSchema.parse(draft.project);
    expect(parsedProject.displayUnitSystem).toBe("imperial");
    expect(parsedProject.activeScenarioId).toBe(parsedProject.baseScenarioId);

    const floor = extractPlanFloor(draft);
    expect(floor.walls).toHaveLength(0);

    const walls = createFourWallSampleWalls(floor.floor.id, 5.0, 4.0, 2.7, { nowIso: NOW_ISO });
    expect(walls).toHaveLength(4);
    expect(walls[0]?.startPoint).toEqual({ x: 0, z: 0 });
    expect(walls[0]?.endPoint).toEqual({ x: 5, z: 0 });
    expect(walls[1]?.endPoint).toEqual({ x: 5, z: 4 });
    expect(walls[2]?.endPoint).toEqual({ x: 0, z: 4 });
    expect(walls[3]?.endPoint).toEqual({ x: 0, z: 0 });

    const populated = replacePlanFloor(draft, { ...floor, walls }, NOW_ISO);
    const envelope = ProjectExportEnvelopeSchema.parse(toProjectExportEnvelope(populated, NOW_ISO));
    expect(envelope.scenarios[0]?.snapshot.walls).toHaveLength(4);
    expect(ProjectSchema.parse(envelope.project).name).toBe("Garden Studio");
  });
});
