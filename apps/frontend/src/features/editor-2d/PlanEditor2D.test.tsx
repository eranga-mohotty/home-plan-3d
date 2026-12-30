/** @vitest-environment jsdom */
import { wallLength } from "@hometwin/geometry-core";
import {
  FloorSchema,
  RoomAreaSchema,
  SceneObjectSchema,
  type UnitSystem,
  WallSchema,
} from "@hometwin/shared-schemas";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import rawRectRoom from "../../../../../samples/rect-room.hometwin.json";
import { PlanEditor2D } from "./PlanEditor2D";
import type { PlanFloorModel, SelectedPlanEntity } from "./planEditorModel";

function loadRectFloor(): PlanFloorModel {
  const snapshot = rawRectRoom.scenarios[0]?.snapshot;
  const floor = snapshot?.floors[0];
  if (!snapshot || !floor) {
    throw new Error("Missing rect-room sample snapshot");
  }
  return {
    floor: FloorSchema.parse(floor),
    rooms: snapshot.rooms.map((room) => RoomAreaSchema.parse(room)),
    walls: snapshot.walls.map((wall) => WallSchema.parse(wall)),
    objects: snapshot.objects.map((obj) => SceneObjectSchema.parse(obj)),
  };
}

function Harness({
  initialFloor,
  unitSystem = "metric",
  onChangeFloorSpy,
}: {
  initialFloor: PlanFloorModel;
  unitSystem?: UnitSystem;
  onChangeFloorSpy?: (next: PlanFloorModel) => void;
}) {
  const [floor, setFloor] = useState(initialFloor);
  const [selected, setSelected] = useState<SelectedPlanEntity | null>(null);
  return (
    <PlanEditor2D
      floor={floor}
      unitSystem={unitSystem}
      selectedEntity={selected}
      onSelectEntity={setSelected}
      onChangeFloor={(next) => {
        onChangeFloorSpy?.(next);
        setFloor(next);
      }}
    />
  );
}

describe("PlanEditor2D", () => {
  afterEach(() => {
    cleanup();
  });

  it("selects a wall and updates its endPoint to the exact numeric length", () => {
    const spy = vi.fn<(next: PlanFloorModel) => void>();
    render(<Harness initialFloor={loadRectFloor()} onChangeFloorSpy={spy} />);

    const northWall = screen.getByRole("button", { name: /wall wall-north/i });
    fireEvent.click(northWall);

    const lengthInput = screen.getByLabelText(/wall length \(m\)/i);
    expect((lengthInput as HTMLInputElement).value).toBe("4");

    fireEvent.change(lengthInput, { target: { value: "5.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(spy).toHaveBeenCalledTimes(1);
    const updatedFloor = spy.mock.calls[0]?.[0];
    const updatedNorth = updatedFloor?.walls.find((w) => w.id === "wall-north");
    expect(updatedNorth).toBeDefined();
    if (!updatedNorth) return;

    expect(updatedNorth.startPoint).toEqual({ x: 0, z: 0 });
    expect(Math.abs(wallLength(updatedNorth.startPoint, updatedNorth.endPoint) - 5.5)).toBeLessThan(1e-6);
    expect(screen.getByText("5.50 m")).toBeTruthy();
  });

  it("renders imperial dimension and area labels when unitSystem is imperial", () => {
    render(<Harness initialFloor={loadRectFloor()} unitSystem="imperial" />);

    expect(screen.getAllByText(/13\.12 ft/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/129\.17 ft²/)).toBeTruthy();
    expect(screen.getByText("Units: ft")).toBeTruthy();
  });

  it("cancels an active Draw Wall preview when Escape is pressed", () => {
    const spy = vi.fn<(next: PlanFloorModel) => void>();
    render(<Harness initialFloor={loadRectFloor()} onChangeFloorSpy={spy} />);

    fireEvent.click(screen.getByRole("button", { name: "Draw Wall" }));
    const svg = screen.getByRole("group", { name: "2D floor plan editor" });

    fireEvent.click(svg, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(svg, { clientX: 200, clientY: 100 });
    expect(screen.getByTestId("draw-wall-preview")).toBeTruthy();
    expect(screen.getByText(/click end point/i)).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("draw-wall-preview")).toBeNull();
    expect(screen.getByText(/click start point/i)).toBeTruthy();
    expect(spy).not.toHaveBeenCalled();
  });

  it("shows validation alert when shrinking a wall shorter than its opening", () => {
    const spy = vi.fn<(next: PlanFloorModel) => void>();
    render(<Harness initialFloor={loadRectFloor()} onChangeFloorSpy={spy} />);

    fireEvent.click(screen.getByRole("button", { name: /wall wall-north/i }));
    const lengthInput = screen.getByLabelText(/wall length \(m\)/i);
    fireEvent.change(lengthInput, { target: { value: "2.0" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByRole("alert").textContent).toContain("2.75 m");
    expect(spy).not.toHaveBeenCalled();
  });
});
