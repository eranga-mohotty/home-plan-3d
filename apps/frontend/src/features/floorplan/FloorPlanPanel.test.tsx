/** @vitest-environment jsdom */
import type { FloorPlanReference, PixelPoint, Point2D, RoomArea, Wall } from "@hometwin/shared-schemas";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalibrateFloorPlanInput, FloorPlanExtractionResult } from "../../shared/api";
import { PlanEditor2D } from "../editor-2d";
import type { PlanFloorModel, SelectedPlanEntity } from "../editor-2d/planEditorModel";
import { ExtractionReviewModal } from "./ExtractionReviewModal";
import { mergeAcceptedCandidates, worldPointToAssetPixel } from "./floorPlanModel";
import { FloorPlanOverlay } from "./FloorPlanOverlay";
import { FloorPlanPanel } from "./FloorPlanPanel";

function makeFloor(): PlanFloorModel {
  return {
    floor: { id: "floor-1", name: "Ground Floor", levelIndex: 0, elevation: 0, ceilingHeight: 2.7 },
    rooms: [],
    walls: [
      {
        id: "wall-existing",
        floorId: "floor-1",
        startPoint: { x: 0, z: 0 },
        endPoint: { x: 4, z: 0 },
        thickness: 0.2,
        height: 2.7,
        isExterior: true,
        openings: [],
        measurement: {
          sourceType: "measured",
          verifiedByUser: true,
          updatedAt: "2026-12-30T00:00:00.000Z",
        },
      },
    ],
    objects: [],
  };
}

function makeUncalibratedAsset(): FloorPlanReference {
  return {
    id: "asset-1",
    floorId: "floor-1",
    fileName: "ground-plan.png",
    mimeType: "image/png",
    widthPx: 800,
    heightPx: 600,
    storageKey: "projects/p1/ground-plan.png",
    opacity: 0.65,
    locked: false,
    calibration: null,
  };
}

function makeSampleExtraction(): FloorPlanExtractionResult {
  const wall: Wall = {
    id: "cand-wall-1",
    floorId: "floor-1",
    startPoint: { x: 0, z: 3 },
    endPoint: { x: 4, z: 3 },
    thickness: 0.15,
    height: 2.7,
    isExterior: false,
    openings: [
      {
        id: "cand-door-1",
        wallId: "cand-wall-1",
        type: "door",
        offsetAlongWall: 1.0,
        width: 0.9,
        height: 2.1,
        sillHeight: 0,
        measurement: {
          sourceType: "inferred",
          verifiedByUser: false,
          updatedAt: "2026-12-30T00:00:00.000Z",
        },
      },
    ],
    measurement: {
      sourceType: "inferred",
      verifiedByUser: false,
      updatedAt: "2026-12-30T00:00:00.000Z",
    },
  };
  const room: RoomArea = {
    id: "cand-room-1",
    floorId: "floor-1",
    name: "Inferred Study",
    category: "other",
    isOutdoor: false,
    boundary: [
      { x: 0, z: 0 },
      { x: 4, z: 0 },
      { x: 4, z: 3 },
      { x: 0, z: 3 },
    ],
    measurement: {
      sourceType: "inferred",
      verifiedByUser: false,
      updatedAt: "2026-12-30T00:00:00.000Z",
    },
  };
  return {
    extractorName: "StubPlanExtractor",
    candidates: {
      walls: [wall],
      rooms: [room],
      warnings: ["Verify all wall lengths on site"],
      confidenceNotes: ["Synthetic stub candidates"],
    },
  };
}

function CalibrationHarness({
  onSaveSpy,
}: {
  onSaveSpy: (assetId: string, input: CalibrateFloorPlanInput) => Promise<void>;
}) {
  const [floor, setFloor] = useState<PlanFloorModel>(() => makeFloor());
  const [selected, setSelected] = useState<SelectedPlanEntity | null>(null);
  const [asset, setAsset] = useState<FloorPlanReference>(() => makeUncalibratedAsset());
  const [opacity, setOpacity] = useState(0.65);
  const [locked, setLocked] = useState(false);
  const [north, setNorth] = useState(0);
  const [pickTarget, setPickTarget] = useState<"A" | "B" | null>(null);
  const [pointA, setPointA] = useState<PixelPoint | null>(null);
  const [pointB, setPointB] = useState<PixelPoint | null>(null);
  const [extraction, setExtraction] = useState<FloorPlanExtractionResult | null>(null);

  const handlePickWorldPoint = (worldPt: Point2D) => {
    const px = worldPointToAssetPixel(worldPt, asset);
    if (pickTarget === "A") {
      setPointA(px);
      setPickTarget("B");
    } else if (pickTarget === "B") {
      setPointB(px);
      setPickTarget(null);
    }
  };

  return (
    <div>
      <FloorPlanPanel
        assets={[asset]}
        activeAssetId={asset.id}
        opacity={opacity}
        locked={locked}
        northAngleDegrees={north}
        calibrationPickTarget={pickTarget}
        draftPointA={pointA}
        draftPointB={pointB}
        onSelectAsset={() => undefined}
        onUploadFile={async () => undefined}
        onChangeOpacity={setOpacity}
        onToggleLocked={setLocked}
        onChangeNorthAngle={setNorth}
        onStartPickPoint={setPickTarget}
        onResetDraftPoints={() => {
          setPointA(null);
          setPointB(null);
          setPickTarget(null);
        }}
        onSaveCalibration={async (assetId, input) => {
          await onSaveSpy(assetId, input);
          const pixelDistance = Math.hypot(
            input.pixelB.u - input.pixelA.u,
            input.pixelB.v - input.pixelA.v,
          );
          setAsset((prev) => ({
            ...prev,
            calibration: {
              pixelA: input.pixelA,
              pixelB: input.pixelB,
              knownDistanceMeters: input.knownDistanceMeters,
              metersPerPixel: input.knownDistanceMeters / pixelDistance,
              originPixel: input.originPixel ?? { u: 0, v: 0 },
              calibratedAt: "2026-12-30T00:00:00.000Z",
            },
          }));
          setPointA(null);
          setPointB(null);
        }}
        onExtractCandidates={async () => setExtraction(makeSampleExtraction())}
        onDeleteAsset={async () => undefined}
      />
      <PlanEditor2D
        floor={floor}
        unitSystem="metric"
        selectedEntity={selected}
        onSelectEntity={setSelected}
        onChangeFloor={setFloor}
        calibrationPickMode={pickTarget !== null}
        onPickWorldPoint={handlePickWorldPoint}
        northAngleDegrees={north}
        onChangeNorthAngle={setNorth}
        backgroundOverlay={
          <FloorPlanOverlay
            asset={asset}
            imageUrl="/api/projects/p1/floor-plans/asset-1/file"
            opacity={opacity}
            locked={locked}
            draftPointA={pointA}
            draftPointB={pointB}
          />
        }
      />
      <div data-testid="wall-count">{floor.walls.length}</div>
      <div data-testid="room-count">{floor.rooms.length}</div>
      {extraction && (
        <ExtractionReviewModal
          result={extraction}
          unitSystem="metric"
          onConfirmAdd={(walls, rooms, openings) => {
            setFloor((prev) => mergeAcceptedCandidates(prev, extraction.candidates, walls, rooms, openings));
            setExtraction(null);
          }}
          onRejectAll={() => setExtraction(null)}
          onClose={() => setExtraction(null)}
        />
      )}
    </div>
  );
}

describe("FloorPlanPanel, FloorPlanOverlay & ExtractionReviewModal", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows uncalibrated banner, completes 2-point calibration, and dismisses the banner", async () => {
    const onSaveSpy = vi.fn<(assetId: string, input: CalibrateFloorPlanInput) => Promise<void>>(
      async () => undefined,
    );
    render(<CalibrationHarness onSaveSpy={onSaveSpy} />);

    // Banner is visible when uncalibrated
    expect(screen.getByTestId("uncalibrated-banner")).toBeTruthy();
    expect(screen.getByTestId("floor-plan-overlay").getAttribute("data-calibrated")).toBe("false");

    const svg = screen.getByRole("group", { name: "2D floor plan editor" });
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 400,
      bottom: 400,
      width: 400,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Pick Point A and Point B by clicking SVG
    fireEvent.click(screen.getByRole("button", { name: "Pick Point A" }));
    fireEvent.click(svg, { clientX: 100, clientY: 200 });
    fireEvent.click(svg, { clientX: 300, clientY: 200 });

    expect(screen.getByTestId("calibration-marker-a")).toBeTruthy();
    expect(screen.getByTestId("calibration-marker-b")).toBeTruthy();
    expect(screen.getByTestId("calibration-line")).toBeTruthy();

    // Enter known distance in ft and verify live metersPerPixel readout
    fireEvent.change(screen.getByLabelText("Known distance"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Calibration distance unit"), { target: { value: "ft" } });
    expect(screen.getByTestId("meters-per-pixel-readout").textContent).toContain("m/px");

    // Save calibration and assert uncalibrated banner disappears
    fireEvent.click(screen.getByRole("button", { name: "Save Calibration" }));
    await waitFor(() => {
      expect(onSaveSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("uncalibrated-banner")).toBeNull();
    });
    expect(onSaveSpy.mock.calls[0]?.[0]).toBe("asset-1");
    expect(onSaveSpy.mock.calls[0]?.[1].knownDistanceMeters).toBeCloseTo(3.048, 5);
    expect(screen.getByTestId("calibrated-status")).toBeTruthy();
    expect(screen.getByTestId("floor-plan-overlay").getAttribute("data-calibrated")).toBe("true");
  });

  it("rejects non-PNG/JPEG uploads with an inline alert and toggles lock/opacity", async () => {
    const onSaveSpy = vi.fn(async () => undefined);
    render(<CalibrationHarness onSaveSpy={onSaveSpy} />);

    const fileInput = screen.getByLabelText(/upload floor plan/i);
    const pdfFile = new File(["%PDF-1.4"], "plan.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });
    expect(screen.getAllByRole("alert").some((el) => /PDF/i.test(el.textContent ?? ""))).toBe(true);

    // Lock toggle updates overlay indicator
    fireEvent.click(screen.getByLabelText("Lock floor plan"));
    expect(screen.getByTestId("floor-plan-locked-indicator")).toBeTruthy();
    expect(screen.getByTestId("floor-plan-overlay").getAttribute("data-locked")).toBe("true");

    // True North update reflects in compass handle
    fireEvent.change(screen.getByRole("spinbutton", { name: /true north/i }), {
      target: { value: "90" },
    });
    expect(screen.getByTestId("north-compass-handle").getAttribute("aria-valuenow")).toBe("90");
  });

  it("adds inferred extraction candidates ONLY after explicit confirmation without overwriting existing walls", async () => {
    const onSaveSpy = vi.fn(async () => undefined);
    render(<CalibrationHarness onSaveSpy={onSaveSpy} />);

    expect(screen.getByTestId("wall-count").textContent).toBe("1");
    expect(screen.getByTestId("room-count").textContent).toBe("0");

    fireEvent.click(screen.getByRole("button", { name: "Extract Candidates" }));
    const dialog = await screen.findByRole("dialog", { name: "Review Extracted Candidates" });

    // Every candidate is clearly labeled inferred (unverified)
    expect(within(dialog).getAllByText(/inferred/i).length).toBeGreaterThanOrEqual(4);
    expect(within(dialog).getByText("Verify all wall lengths on site")).toBeTruthy();

    // Nothing added yet and primary action is disabled until user opts in
    const addBtn = within(dialog).getByRole("button", { name: "Add Accepted to Floor" });
    expect((addBtn as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("wall-count").textContent).toBe("1");

    // Reject All leaves the floor untouched
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject All" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("wall-count").textContent).toBe("1");
    expect(screen.getByTestId("room-count").textContent).toBe("0");

    // Re-open, accept only the candidate wall (leave room unchecked), and confirm
    fireEvent.click(screen.getByRole("button", { name: "Extract Candidates" }));
    const dialog2 = await screen.findByRole("dialog", { name: "Review Extracted Candidates" });
    const wallCheckbox = within(dialog2).getByLabelText(/wall cand-wall-1/i);
    fireEvent.click(wallCheckbox);
    fireEvent.click(within(dialog2).getByRole("button", { name: "Add Accepted to Floor" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("wall-count").textContent).toBe("2");
    expect(screen.getByTestId("room-count").textContent).toBe("0");
    // Existing measured wall is still present and untouched
    expect(screen.getByRole("button", { name: /wall wall-existing/i }).getAttribute("data-source-type")).toBe(
      "measured",
    );
    // Newly appended wall carries inferred provenance styling
    expect(screen.getByRole("button", { name: /wall cand-wall-1/i }).getAttribute("data-source-type")).toBe(
      "inferred",
    );
  });
});
