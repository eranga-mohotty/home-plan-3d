import { polygonArea, wallLength } from "@hometwin/geometry-core";
import type { UnitSystem } from "@hometwin/shared-schemas";
import { useEffect, useId, useState } from "react";
import type { FloorPlanExtractionResult } from "../../shared/api";
import { formatArea, formatLength } from "../editor-2d/planEditorModel";
import "./FloorPlan.css";

export interface ExtractionReviewModalProps {
  result: FloorPlanExtractionResult;
  unitSystem: UnitSystem;
  onConfirmAdd: (
    acceptedWallIds: ReadonlySet<string>,
    acceptedRoomIds: ReadonlySet<string>,
    acceptedOpeningIds: ReadonlySet<string>,
  ) => void;
  onRejectAll: () => void;
  onClose: () => void;
}

export function ExtractionReviewModal({
  result,
  unitSystem,
  onConfirmAdd,
  onRejectAll,
  onClose,
}: ExtractionReviewModalProps) {
  const titleId = useId();
  const { extractorName, candidates } = result;
  const [acceptedWallIds, setAcceptedWallIds] = useState<Set<string>>(() => new Set());
  const [acceptedRoomIds, setAcceptedRoomIds] = useState<Set<string>>(() => new Set());
  const [acceptedOpeningIds, setAcceptedOpeningIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setAcceptedWallIds(new Set());
    setAcceptedRoomIds(new Set());
    setAcceptedOpeningIds(new Set());
  }, [result]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const toggleWall = (wallId: string, openingIds: readonly string[]): void => {
    const removing = acceptedWallIds.has(wallId);
    setAcceptedWallIds((prev) => {
      const next = new Set(prev);
      if (removing) next.delete(wallId);
      else next.add(wallId);
      return next;
    });
    setAcceptedOpeningIds((prevOpen) => {
      const nextOpen = new Set(prevOpen);
      openingIds.forEach((id) => {
        if (removing) nextOpen.delete(id);
        else nextOpen.add(id);
      });
      return nextOpen;
    });
  };

  const toggleOpening = (wallId: string, openingId: string): void => {
    const removing = acceptedOpeningIds.has(openingId);
    setAcceptedOpeningIds((prev) => {
      const next = new Set(prev);
      if (removing) next.delete(openingId);
      else next.add(openingId);
      return next;
    });
    if (!removing) {
      setAcceptedWallIds((prevWalls) => new Set(prevWalls).add(wallId));
    }
  };

  const toggleRoom = (roomId: string): void => {
    setAcceptedRoomIds((prev) => {
      const next = new Set(prev);
      if (next.has(roomId)) next.delete(roomId);
      else next.add(roomId);
      return next;
    });
  };

  const handleSelectAll = (): void => {
    setAcceptedWallIds(new Set(candidates.walls.map((w) => w.id)));
    setAcceptedOpeningIds(new Set(candidates.walls.flatMap((w) => w.openings.map((o) => o.id))));
    setAcceptedRoomIds(new Set(candidates.rooms.map((r) => r.id)));
  };

  const totalOpenings = candidates.walls.reduce((sum, w) => sum + w.openings.length, 0);
  const totalCandidates = candidates.walls.length + candidates.rooms.length;
  const acceptedCount = acceptedWallIds.size + acceptedRoomIds.size;

  return (
    <div className="ht-modal-backdrop" role="presentation">
      <div
        className="ht-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="ht-modal-header">
          <div className="ht-fp-row-between">
            <h2 id={titleId}>Review Extracted Candidates</h2>
            <span className="ht-fp-badge ht-fp-badge-inferred">inferred (unverified)</span>
          </div>
          <p className="ht-fp-meta">
            Extractor: {extractorName}. Accepted items are appended as{" "}
            <strong>inferred</strong> and never overwrite or remove existing geometry.
          </p>
        </div>

        <div className="ht-modal-body">
          {candidates.warnings.length > 0 && (
            <div className="ht-fp-banner" role="note">
              <strong>Warnings</strong>
              <ul className="ht-modal-notes">
                {candidates.warnings.map((note, idx) => (
                  <li key={`warn-${idx}`}>{note}</li>
                ))}
              </ul>
            </div>
          )}

          {candidates.confidenceNotes.length > 0 && (
            <div className="ht-fp-readout">
              <strong>Confidence notes</strong>
              <ul className="ht-modal-notes">
                {candidates.confidenceNotes.map((note, idx) => (
                  <li key={`conf-${idx}`}>{note}</li>
                ))}
              </ul>
            </div>
          )}

          {totalCandidates === 0 ? (
            <p className="ht-fp-meta">No candidate geometry was returned by this extractor.</p>
          ) : (
            <div className="ht-fp-row-between">
              <span className="ht-fp-meta">
                {candidates.walls.length} walls, {totalOpenings} openings, {candidates.rooms.length} rooms
              </span>
              <button type="button" className="ht-ws-btn ht-ws-btn-sm" onClick={handleSelectAll}>
                Select All
              </button>
            </div>
          )}

          {candidates.walls.length > 0 && (
            <section className="ht-fp-section" aria-label="Candidate walls">
              <h3>Walls ({candidates.walls.length})</h3>
              <ul className="ht-modal-list">
                {candidates.walls.map((wall) => {
                  const openingIds = wall.openings.map((o) => o.id);
                  const checked = acceptedWallIds.has(wall.id);
                  const length = wallLength(wall.startPoint, wall.endPoint);
                  return (
                    <li key={wall.id} className="ht-modal-item">
                      <div className="ht-modal-item-row">
                        <label className="ht-modal-item-check">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleWall(wall.id, openingIds)}
                          />
                          <span>
                            Wall <strong>{wall.id}</strong> ({formatLength(length, unitSystem)})
                          </span>
                        </label>
                        <span className="ht-fp-badge ht-fp-badge-inferred">inferred (unverified)</span>
                      </div>
                      {wall.openings.length > 0 && (
                        <ul className="ht-modal-sublist" aria-label={`Openings for ${wall.id}`}>
                          {wall.openings.map((opening) => (
                            <li key={opening.id} className="ht-modal-item-row">
                              <label className="ht-modal-item-check">
                                <input
                                  type="checkbox"
                                  checked={checked && acceptedOpeningIds.has(opening.id)}
                                  onChange={() => toggleOpening(wall.id, opening.id)}
                                />
                                <span>
                                  {opening.type} <strong>{opening.id}</strong> (
                                  {formatLength(opening.width, unitSystem)})
                                </span>
                              </label>
                              <span className="ht-fp-badge ht-fp-badge-inferred">inferred</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {candidates.rooms.length > 0 && (
            <section className="ht-fp-section" aria-label="Candidate rooms">
              <h3>Rooms ({candidates.rooms.length})</h3>
              <ul className="ht-modal-list">
                {candidates.rooms.map((room) => {
                  const checked = acceptedRoomIds.has(room.id);
                  const area = polygonArea(room.boundary);
                  return (
                    <li key={room.id} className="ht-modal-item">
                      <div className="ht-modal-item-row">
                        <label className="ht-modal-item-check">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleRoom(room.id)}
                          />
                          <span>
                            {room.name} ({formatArea(area, unitSystem)})
                          </span>
                        </label>
                        <span className="ht-fp-badge ht-fp-badge-inferred">inferred (unverified)</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>

        <div className="ht-modal-footer">
          <div className="ht-fp-row">
            <button type="button" className="ht-ws-btn" onClick={onRejectAll}>
              Reject All
            </button>
            <button type="button" className="ht-ws-btn" onClick={onClose}>
              Cancel
            </button>
          </div>
          <button
            type="button"
            className="ht-ws-btn ht-ws-btn-primary"
            disabled={acceptedCount === 0}
            onClick={() => onConfirmAdd(acceptedWallIds, acceptedRoomIds, acceptedOpeningIds)}
          >
            Add Accepted to Floor
          </button>
        </div>
      </div>
    </div>
  );
}
