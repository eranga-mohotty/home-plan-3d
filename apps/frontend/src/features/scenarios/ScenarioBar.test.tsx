/** @vitest-environment jsdom */
import { ProjectExportEnvelopeSchema, type Scenario } from "@hometwin/shared-schemas";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import rawRectRoom from "../../../../../samples/rect-room.hometwin.json";
import { ScenarioBar } from "./ScenarioBar";
import type { CollisionSummary } from "./scenarioViewModel";

const sampleEnvelope = ProjectExportEnvelopeSchema.parse(rawRectRoom);
const baseScenario = sampleEnvelope.scenarios[0] as Scenario;
const draftScenario: Scenario = {
  ...baseScenario,
  id: "scen-draft-1",
  name: "Pergola Option",
  baseScenarioId: baseScenario.id,
  status: "draft",
};
const archivedScenario: Scenario = {
  ...baseScenario,
  id: "scen-archived-1",
  name: "Old Draft",
  baseScenarioId: baseScenario.id,
  status: "archived",
};

const emptyCollisions: CollisionSummary = {
  solidCollisions: [],
  clearanceViolations: [],
  totalIssues: 0,
  hasError: false,
  checkError: null,
};

function makeHandlers() {
  return {
    onSelectScenario: vi.fn(),
    onCreateDraft: vi.fn(async () => undefined),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onToggleDiff: vi.fn(),
    onApproveDraft: vi.fn(async () => undefined),
    onDiscardDraft: vi.fn(async () => undefined),
    onClearError: vi.fn(),
  };
}

describe("ScenarioBar", () => {
  afterEach(() => {
    cleanup();
  });

  it("exposes New Draft, Undo, and Redo on base scenario and validates draft creation", async () => {
    const handlers = makeHandlers();
    render(
      <ScenarioBar
        scenarios={[baseScenario, draftScenario, archivedScenario]}
        activeScenario={baseScenario}
        collisionSummary={emptyCollisions}
        canUndo={true}
        canRedo={false}
        undoLabel="Add object"
        {...handlers}
      />,
    );

    expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Base");
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Redo" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(handlers.onUndo).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "New Draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Create Draft" }));
    expect(screen.getByRole("alert").textContent).toContain("Enter a name");
    expect(handlers.onCreateDraft).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Draft name"), { target: { value: "  Shade Option  " } });
    fireEvent.click(screen.getByRole("button", { name: "Create Draft" }));
    await waitFor(() => {
      expect(handlers.onCreateDraft).toHaveBeenCalledWith("Shade Option");
    });

    fireEvent.change(screen.getByLabelText("Active scenario"), { target: { value: draftScenario.id } });
    expect(handlers.onSelectScenario).toHaveBeenCalledWith(draftScenario.id);
  });

  it("shows Compare / Diff, Approve, and Discard controls on a draft scenario", () => {
    const handlers = makeHandlers();
    render(
      <ScenarioBar
        scenarios={[baseScenario, draftScenario]}
        activeScenario={draftScenario}
        collisionSummary={{
          solidCollisions: [
            {
              entityAId: "a",
              entityBId: "b",
              entityAKind: "object",
              entityBKind: "object",
              kind: "solid_overlap",
              penetrationMeters: 0.25,
              verticalOverlapMeters: 0.75,
              detail: "a overlaps b",
            },
          ],
          clearanceViolations: [],
          totalIssues: 1,
          hasError: true,
          checkError: null,
        }}
        canUndo={true}
        canRedo={true}
        diffOpen={true}
        {...handlers}
      />,
    );

    expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Draft");
    expect(screen.getByTestId("collision-summary-badge").textContent).toBe("1 Collision");

    const compareBtn = screen.getByRole("button", { name: "Compare / Diff" });
    expect(compareBtn.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(compareBtn);
    expect(handlers.onToggleDiff).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(handlers.onApproveDraft).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(handlers.onDiscardDraft).toHaveBeenCalledTimes(1);
  });

  it("shows Archived (Read-only) notice and disables Undo/Redo for archived scenarios", () => {
    const handlers = makeHandlers();
    render(
      <ScenarioBar
        scenarios={[baseScenario, archivedScenario]}
        activeScenario={archivedScenario}
        collisionSummary={emptyCollisions}
        canUndo={true}
        canRedo={true}
        {...handlers}
      />,
    );

    expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Archived (Read-only)");
    expect(screen.getByTestId("scenario-readonly-notice").textContent).toContain("Archived (Read-only)");
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Redo" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
  });

  it("shows approved baseline read-only notice when viewing an approved scenario", () => {
    const approved: Scenario = { ...baseScenario, id: "scen-approved-1", status: "approved" };
    render(
      <ScenarioBar
        scenarios={[approved]}
        activeScenario={approved}
        collisionSummary={emptyCollisions}
        canUndo={false}
        canRedo={false}
        {...makeHandlers()}
      />,
    );

    expect(screen.getByTestId("scenario-status-badge").textContent).toBe("Approved");
    expect(screen.getByTestId("scenario-readonly-notice").textContent).toContain("Approved baseline (Read-only)");
  });
});
