import type { Scenario, ScenarioDiff, UnitSystem } from "@hometwin/shared-schemas";
import { useEffect, useId } from "react";
import { formatLength } from "../editor-2d/planEditorModel";
import "./Scenarios.css";
import { type CollisionSummary } from "./scenarioViewModel";

export interface ScenarioDiffDrawerProps {
  open: boolean;
  scenario: Scenario;
  baseScenarioName: string | null;
  diff: ScenarioDiff | null;
  loading?: boolean;
  errorMessage?: string | null;
  collisionSummary: CollisionSummary;
  showGhostOverlay: boolean;
  unitSystem: UnitSystem;
  busy?: boolean;
  onToggleGhostOverlay: (next: boolean) => void;
  onApproveDraft: () => void | Promise<void>;
  onDiscardDraft: () => void | Promise<void>;
  onClose: () => void;
}

export function ScenarioDiffDrawer({
  open,
  scenario,
  baseScenarioName,
  diff,
  loading = false,
  errorMessage = null,
  collisionSummary,
  showGhostOverlay,
  unitSystem,
  busy = false,
  onToggleGhostOverlay,
  onApproveDraft,
  onDiscardDraft,
  onClose,
}: ScenarioDiffDrawerProps) {
  const titleId = useId();
  const ghostToggleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isDraft = scenario.status === "draft";
  const hasDiffChanges =
    diff !== null && (diff.added.length > 0 || diff.removed.length > 0 || diff.modified.length > 0);

  return (
    <aside
      className="ht-diff-drawer"
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
    >
      <div className="ht-diff-header">
        <div>
          <h2 id={titleId}>{isDraft ? "Scenario Diff" : "Scenario Inspection"}</h2>
          <p className="ht-diff-subtitle">
            {isDraft
              ? `${scenario.name} vs ${baseScenarioName ?? "Base"}`
              : `${scenario.name} (${scenario.status})`}
          </p>
        </div>
        <button
          type="button"
          className="ht-ws-btn ht-ws-btn-sm"
          aria-label="Close diff drawer"
          onClick={onClose}
        >
          Close
        </button>
      </div>

      {isDraft && (
        <div className="ht-diff-controls">
          <label className="ht-field-check" htmlFor={ghostToggleId}>
            <input
              id={ghostToggleId}
              type="checkbox"
              checked={showGhostOverlay}
              onChange={(e) => onToggleGhostOverlay(e.target.checked)}
            />
            <span>Show Ghost Overlay</span>
          </label>
          <span className="ht-diff-legend" aria-hidden="true">
            <span>
              <span className="ht-diff-swatch ht-diff-swatch-existing" />
              Existing
            </span>
            <span>
              <span className="ht-diff-swatch ht-diff-swatch-proposed" />
              Proposed
            </span>
          </span>
        </div>
      )}

      <div className="ht-diff-body">
        {errorMessage && (
          <div className="ht-scen-error" role="alert">
            <span>{errorMessage}</span>
          </div>
        )}

        {loading && (
          <p className="ht-diff-empty" role="status">
            Refreshing scenario diff...
          </p>
        )}

        <section className="ht-diff-section" aria-label="Collision and clearance checks">
          <h3>
            Collisions &amp; Clearances ({collisionSummary.totalIssues})
          </h3>
          {collisionSummary.checkError && (
            <div className="ht-scen-error" role="alert">
              <span>{collisionSummary.checkError}</span>
            </div>
          )}
          {collisionSummary.totalIssues === 0 && !collisionSummary.checkError ? (
            <p className="ht-diff-ok-banner">No solid collisions or clearance violations detected.</p>
          ) : (
            <ul className="ht-diff-list">
              {collisionSummary.solidCollisions.map((issue, idx) => (
                <li
                  key={`solid-${issue.entityAId}-${issue.entityBId}-${idx}`}
                  className="ht-diff-item ht-diff-item-collision"
                >
                  <span className="ht-diff-item-title">
                    Solid overlap ({formatLength(issue.penetrationMeters, unitSystem)})
                  </span>
                  <span className="ht-diff-item-meta">{issue.detail}</span>
                </li>
              ))}
              {collisionSummary.clearanceViolations.map((issue, idx) => (
                <li
                  key={`clear-${issue.entityAId}-${issue.entityBId}-${idx}`}
                  className="ht-diff-item ht-diff-item-clearance"
                >
                  <span className="ht-diff-item-title">
                    Clearance: {issue.reason} ({formatLength(issue.penetrationMeters, unitSystem)})
                  </span>
                  <span className="ht-diff-item-meta">{issue.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {isDraft && diff !== null && (
          <>
            {!hasDiffChanges && (
              <p className="ht-diff-empty">No object, room, or wall changes compared to baseline.</p>
            )}

            <section className="ht-diff-section" aria-label="Added objects">
              <h3>Added ({diff.added.length})</h3>
              {diff.added.length === 0 ? (
                <p className="ht-diff-empty">None</p>
              ) : (
                <ul className="ht-diff-list">
                  {diff.added.map((obj) => (
                    <li key={obj.id} className="ht-diff-item ht-diff-item-added">
                      <span className="ht-diff-item-title">+ {obj.name}</span>
                      <span className="ht-diff-item-meta">
                        {obj.category} &middot; {formatLength(obj.dimensions.width, unitSystem)} &times;{" "}
                        {formatLength(obj.dimensions.depth, unitSystem)} &times;{" "}
                        {formatLength(obj.dimensions.height, unitSystem)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="ht-diff-section" aria-label="Removed objects">
              <h3>Removed ({diff.removed.length})</h3>
              {diff.removed.length === 0 ? (
                <p className="ht-diff-empty">None</p>
              ) : (
                <ul className="ht-diff-list">
                  {diff.removed.map((obj) => (
                    <li key={obj.id} className="ht-diff-item ht-diff-item-removed">
                      <span className="ht-diff-item-title">− {obj.name}</span>
                      <span className="ht-diff-item-meta">
                        {obj.category} &middot; {formatLength(obj.dimensions.width, unitSystem)} &times;{" "}
                        {formatLength(obj.dimensions.depth, unitSystem)} &times;{" "}
                        {formatLength(obj.dimensions.height, unitSystem)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="ht-diff-section" aria-label="Modified entities">
              <h3>Modified ({diff.modified.length})</h3>
              {diff.modified.length === 0 ? (
                <p className="ht-diff-empty">None</p>
              ) : (
                <ul className="ht-diff-list">
                  {diff.modified.map((entity) => (
                    <li key={entity.id} className="ht-diff-item ht-diff-item-modified">
                      <span className="ht-diff-item-title">~ {entity.name}</span>
                      <span className="ht-diff-item-meta">
                        Changed: {entity.changedFields.join(", ")}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}

        {scenario.assumptions.length > 0 && (
          <section className="ht-diff-section" aria-label="Scenario assumptions">
            <h3>Assumptions ({scenario.assumptions.length})</h3>
            <ul className="ht-diff-list">
              {scenario.assumptions.map((assumption, idx) => (
                <li key={idx} className="ht-diff-item">
                  <span>{assumption}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {isDraft && (
        <div className="ht-diff-footer">
          {collisionSummary.hasError && (
            <div className="ht-scen-error" role="alert">
              <span>
                Warning: {collisionSummary.solidCollisions.length} solid collision
                {collisionSummary.solidCollisions.length === 1 ? "" : "s"} detected in this draft.
              </span>
            </div>
          )}
          <div className="ht-diff-footer-actions">
            <button
              type="button"
              className="ht-ws-btn ht-ws-btn-sm ht-ws-btn-danger"
              disabled={busy}
              onClick={() => void onDiscardDraft()}
            >
              Discard Draft
            </button>
            <button
              type="button"
              className="ht-ws-btn ht-ws-btn-sm ht-scen-btn-approve"
              disabled={busy}
              onClick={() => void onApproveDraft()}
            >
              Approve Draft
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
