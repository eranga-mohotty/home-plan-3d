import type { Scenario } from "@hometwin/shared-schemas";
import { type FormEvent, useId, useState } from "react";
import "./Scenarios.css";
import {
  type CollisionSummary,
  formatScenarioStatusLabel,
  groupScenarios,
  isScenarioReadOnly,
} from "./scenarioViewModel";

export interface ScenarioBarProps {
  scenarios: readonly Scenario[];
  activeScenario: Scenario;
  collisionSummary: CollisionSummary;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string | null;
  redoLabel?: string | null;
  busy?: boolean;
  errorMessage?: string | null;
  diffOpen?: boolean;
  onSelectScenario: (scenarioId: string) => void;
  onCreateDraft: (name: string) => void | Promise<void>;
  onUndo: () => void;
  onRedo: () => void;
  onToggleDiff: () => void;
  onApproveDraft: () => void | Promise<void>;
  onDiscardDraft: () => void | Promise<void>;
  onClearError?: () => void;
}

function collisionBadgeMeta(summary: CollisionSummary): { className: string; label: string } {
  const solids = summary.solidCollisions.length;
  const clearances = summary.clearanceViolations.length;
  if (solids > 0 && clearances > 0) {
    return {
      className: "ht-scen-collision-btn ht-scen-collision-error",
      label: `${solids} Collision${solids === 1 ? "" : "s"}, ${clearances} Clearance`,
    };
  }
  if (solids > 0) {
    return {
      className: "ht-scen-collision-btn ht-scen-collision-error",
      label: `${solids} Collision${solids === 1 ? "" : "s"}`,
    };
  }
  if (clearances > 0) {
    return {
      className: "ht-scen-collision-btn ht-scen-collision-warn",
      label: `${clearances} Clearance Warning${clearances === 1 ? "" : "s"}`,
    };
  }
  if (summary.checkError) {
    return {
      className: "ht-scen-collision-btn ht-scen-collision-error",
      label: "Collision Check Error",
    };
  }
  return {
    className: "ht-scen-collision-btn ht-scen-collision-ok",
    label: "No Collisions",
  };
}

export function ScenarioBar({
  scenarios,
  activeScenario,
  collisionSummary,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  busy = false,
  errorMessage = null,
  diffOpen = false,
  onSelectScenario,
  onCreateDraft,
  onUndo,
  onRedo,
  onToggleDiff,
  onApproveDraft,
  onDiscardDraft,
  onClearError,
}: ScenarioBarProps) {
  const selectId = useId();
  const draftInputId = useId();
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftFormError, setDraftFormError] = useState<string | null>(null);

  const grouped = groupScenarios(scenarios);
  const isDraft = activeScenario.status === "draft";
  const isArchived = isScenarioReadOnly(activeScenario.status);
  const badge = collisionBadgeMeta(collisionSummary);

  const handleOpenDraftForm = () => {
    setDraftName("");
    setDraftFormError(null);
    setCreatingDraft(true);
  };

  const handleCancelDraft = () => {
    setCreatingDraft(false);
    setDraftName("");
    setDraftFormError(null);
  };

  const handleSubmitDraft = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draftName.trim();
    if (trimmed.length === 0) {
      setDraftFormError("Enter a name for the new draft scenario.");
      return;
    }
    setDraftFormError(null);
    try {
      await onCreateDraft(trimmed);
      setCreatingDraft(false);
      setDraftName("");
    } catch (error) {
      setDraftFormError(error instanceof Error ? error.message : "Failed to create draft scenario.");
    }
  };

  return (
    <section className="ht-scenario-bar" aria-label="Scenario controls">
      <div className="ht-scenario-bar-row">
        <div className="ht-scenario-group">
          <label className="ht-scenario-label" htmlFor={selectId}>
            Scenario
          </label>
          <select
            id={selectId}
            aria-label="Active scenario"
            className="ht-ws-select ht-scenario-select"
            value={activeScenario.id}
            disabled={busy}
            onChange={(e) => onSelectScenario(e.target.value)}
          >
            {grouped.baselines.length > 0 && (
              <optgroup label="Base / Approved">
                {grouped.baselines.map((scenario) => (
                  <option key={scenario.id} value={scenario.id}>
                    {scenario.name} ({scenario.status === "approved" ? "Approved" : "Base"})
                  </option>
                ))}
              </optgroup>
            )}
            {grouped.drafts.length > 0 && (
              <optgroup label="Drafts">
                {grouped.drafts.map((scenario) => (
                  <option key={scenario.id} value={scenario.id}>
                    {scenario.name} (Draft)
                  </option>
                ))}
              </optgroup>
            )}
            {grouped.archived.length > 0 && (
              <optgroup label="Archived">
                {grouped.archived.map((scenario) => (
                  <option key={scenario.id} value={scenario.id}>
                    {scenario.name} (Archived)
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <span
            className={`ht-scen-badge ht-scen-badge-${activeScenario.status}`}
            data-testid="scenario-status-badge"
          >
            {formatScenarioStatusLabel(activeScenario.status)}
          </span>

          {!creatingDraft ? (
            <button
              type="button"
              className="ht-ws-btn ht-ws-btn-sm"
              disabled={busy}
              onClick={handleOpenDraftForm}
            >
              New Draft
            </button>
          ) : (
            <form
              className="ht-scen-draft-form"
              onSubmit={(e) => void handleSubmitDraft(e)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  handleCancelDraft();
                }
              }}
              noValidate
            >
              <input
                id={draftInputId}
                type="text"
                aria-label="Draft name"
                className="ht-ws-input ht-scen-draft-input"
                placeholder="e.g. Patio Pergola Option"
                value={draftName}
                autoFocus
                disabled={busy}
                onChange={(e) => {
                  setDraftName(e.target.value);
                  setDraftFormError(null);
                }}
              />
              <button type="submit" className="ht-ws-btn ht-ws-btn-sm ht-ws-btn-primary" disabled={busy}>
                Create Draft
              </button>
              <button type="button" className="ht-ws-btn ht-ws-btn-sm" disabled={busy} onClick={handleCancelDraft}>
                Cancel
              </button>
            </form>
          )}
        </div>

        <div className="ht-scenario-group">
          <button
            type="button"
            className="ht-ws-btn ht-ws-btn-sm"
            disabled={!canUndo || busy || isArchived}
            title={undoLabel ? `Undo: ${undoLabel}` : "Undo"}
            onClick={onUndo}
          >
            Undo
          </button>
          <button
            type="button"
            className="ht-ws-btn ht-ws-btn-sm"
            disabled={!canRedo || busy || isArchived}
            title={redoLabel ? `Redo: ${redoLabel}` : "Redo"}
            onClick={onRedo}
          >
            Redo
          </button>

          <button
            type="button"
            className={badge.className}
            data-testid="collision-summary-badge"
            title="Inspect collision and clearance checks"
            onClick={onToggleDiff}
          >
            {badge.label}
          </button>

          {isDraft ? (
            <>
              <button
                type="button"
                className={`ht-ws-btn ht-ws-btn-sm${diffOpen ? " ht-ws-btn-primary" : ""}`}
                aria-pressed={diffOpen}
                disabled={busy}
                onClick={onToggleDiff}
              >
                Compare / Diff
              </button>
              <button
                type="button"
                className="ht-ws-btn ht-ws-btn-sm ht-scen-btn-approve"
                disabled={busy}
                onClick={() => void onApproveDraft()}
              >
                Approve
              </button>
              <button
                type="button"
                className="ht-ws-btn ht-ws-btn-sm ht-ws-btn-danger"
                disabled={busy}
                onClick={() => void onDiscardDraft()}
              >
                Discard
              </button>
            </>
          ) : (
            <span
              className={`ht-scen-notice${isArchived ? " ht-scen-notice-archived" : ""}`}
              data-testid="scenario-readonly-notice"
              role="status"
            >
              {isArchived
                ? "Archived (Read-only) — mutations are disabled."
                : activeScenario.status === "approved"
                  ? "Approved baseline (Read-only) — create a draft to make changes."
                  : "Baseline scenario — create a draft to compare changes."}
            </span>
          )}
        </div>
      </div>

      {draftFormError && (
        <div className="ht-scen-error" role="alert">
          <span>{draftFormError}</span>
          <button type="button" className="ht-ws-btn ht-ws-btn-sm" onClick={() => setDraftFormError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="ht-scen-error" role="alert">
          <span>{errorMessage}</span>
          {onClearError && (
            <button type="button" className="ht-ws-btn ht-ws-btn-sm" onClick={onClearError}>
              Dismiss
            </button>
          )}
        </div>
      )}
    </section>
  );
}
