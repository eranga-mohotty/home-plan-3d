import { wallLength } from "@hometwin/geometry-core";
import type { Floor, UnitSystem } from "@hometwin/shared-schemas";
import { useMemo } from "react";
import {
  buildRoomViewData,
  formatLength,
  type PlanFloorModel,
  type SelectedPlanEntity,
} from "../features/editor-2d/planEditorModel";

export interface HierarchyPanelProps {
  floor: PlanFloorModel;
  floors?: readonly Floor[];
  activeFloorId?: string;
  onSelectFloor?: (floorId: string) => void;
  unitSystem: UnitSystem;
  selectedEntity: SelectedPlanEntity | null;
  onSelectEntity: (entity: SelectedPlanEntity | null) => void;
  onAddFourWallRoom: () => void;
  onAddObject: () => void;
  readOnly?: boolean;
}

function getWallLabel(id: string, index: number): string {
  return id.length <= 16 ? id : `Wall ${index + 1}`;
}

export function HierarchyPanel({
  floor,
  floors,
  activeFloorId,
  onSelectFloor,
  unitSystem,
  selectedEntity,
  onSelectEntity,
  onAddFourWallRoom,
  onAddObject,
  readOnly = false,
}: HierarchyPanelProps) {
  const roomViews = useMemo(
    () => buildRoomViewData(floor.rooms, unitSystem),
    [floor.rooms, unitSystem],
  );

  return (
    <aside className="ht-panel ht-hierarchy" aria-label="Scene hierarchy">
      <div className="ht-panel-header">
        <div className="ht-panel-title-row">
          <h2>{floor.floor.name}</h2>
          {floors && floors.length > 1 && onSelectFloor && (
            <select
              className="ht-ws-select"
              aria-label="Active floor"
              value={activeFloorId ?? floor.floor.id}
              onChange={(e) => onSelectFloor(e.target.value)}
              style={{ height: "24px", padding: "2px 6px", fontSize: "11px", fontWeight: 600 }}
            >
              {floors.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <p className="ht-panel-meta">
          Ceiling {formatLength(floor.floor.ceilingHeight, unitSystem)} &middot; Elev{" "}
          {formatLength(floor.floor.elevation, unitSystem)}
        </p>
      </div>

      <div className="ht-hier-actions">
        <button
          type="button"
          className="ht-ws-btn ht-ws-btn-sm"
          disabled={readOnly}
          onClick={onAddFourWallRoom}
        >
          Add 4-Wall Room
        </button>
        <button
          type="button"
          className="ht-ws-btn ht-ws-btn-sm"
          disabled={readOnly}
          onClick={onAddObject}
        >
          Add Object
        </button>
      </div>

      <section className="ht-hier-section" aria-label="Rooms">
        <h3>Rooms ({roomViews.length})</h3>
        {roomViews.length === 0 ? (
          <p className="ht-hier-empty">No rooms yet.</p>
        ) : (
          <ul className="ht-hier-list">
            {roomViews.map((room) => {
              const active = selectedEntity?.kind === "room" && selectedEntity.id === room.id;
              return (
                <li key={room.id}>
                  <button
                    type="button"
                    className={`ht-hier-item${active ? " ht-hier-item-active" : ""}`}
                    aria-pressed={active}
                    onClick={() => onSelectEntity({ kind: "room", id: room.id })}
                  >
                    <span className="ht-hier-item-main">
                      <span
                        className={`ht-prov-dot ht-prov-dot-${room.sourceType}`}
                        title={`Source: ${room.sourceType}`}
                        aria-hidden="true"
                      />
                      <span className="ht-hier-item-label">{room.name}</span>
                    </span>
                    <span className="ht-hier-item-meta">{room.areaLabel}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="ht-hier-section" aria-label="Walls">
        <h3>Walls ({floor.walls.length})</h3>
        {floor.walls.length === 0 ? (
          <p className="ht-hier-empty">No walls yet.</p>
        ) : (
          <ul className="ht-hier-list">
            {floor.walls.map((wall, index) => {
              const active = selectedEntity?.kind === "wall" && selectedEntity.id === wall.id;
              const lengthLabel = formatLength(
                wallLength(wall.startPoint, wall.endPoint),
                unitSystem,
              );
              const openingCount = wall.openings.length;
              return (
                <li key={wall.id}>
                  <button
                    type="button"
                    className={`ht-hier-item${active ? " ht-hier-item-active" : ""}`}
                    aria-pressed={active}
                    title={wall.id}
                    onClick={() => onSelectEntity({ kind: "wall", id: wall.id })}
                  >
                    <span className="ht-hier-item-main">
                      <span
                        className={`ht-prov-dot ht-prov-dot-${wall.measurement.sourceType}`}
                        title={`Source: ${wall.measurement.sourceType}`}
                        aria-hidden="true"
                      />
                      <span className="ht-hier-item-label">{getWallLabel(wall.id, index)}</span>
                    </span>
                    <span className="ht-hier-item-meta">
                      {lengthLabel} &middot; {openingCount}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="ht-hier-section" aria-label="Objects">
        <h3>Objects ({floor.objects.length})</h3>
        {floor.objects.length === 0 ? (
          <p className="ht-hier-empty">No objects yet.</p>
        ) : (
          <ul className="ht-hier-list">
            {floor.objects.map((obj) => {
              const active = selectedEntity?.kind === "object" && selectedEntity.id === obj.id;
              return (
                <li key={obj.id}>
                  <button
                    type="button"
                    className={`ht-hier-item${active ? " ht-hier-item-active" : ""}`}
                    aria-pressed={active}
                    onClick={() => onSelectEntity({ kind: "object", id: obj.id })}
                  >
                    <span className="ht-hier-item-main">
                      <span
                        className={`ht-prov-dot ht-prov-dot-${obj.measurement.sourceType}`}
                        title={`Source: ${obj.measurement.sourceType}`}
                        aria-hidden="true"
                      />
                      <span className="ht-hier-item-label">{obj.name}</span>
                    </span>
                    <span className="ht-hier-item-meta">{obj.geometryType}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </aside>
  );
}
