import { polygonArea, polygonPerimeter, wallLength } from "@hometwin/geometry-core";
import {
  AreaCategorySchema,
  EntityStatusSchema,
  FloorSchema,
  GeometryTypeSchema,
  HexColorSchema,
  MeasurementSourceTypeSchema,
  ObjectCategorySchema,
  OpeningSwingDirectionSchema,
  OpeningTypeSchema,
  SceneObjectSchema,
  UnitSystemSchema,
  WallSchema,
  type MeasurementSourceType,
  type Opening,
  type OpeningSwingDirection,
  type OpeningType,
  type Project,
  type RoomArea,
  type SceneObject,
  type UnitSystem,
  type Wall,
} from "@hometwin/shared-schemas";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  formatArea,
  formatLength,
  formatNumericLengthValue,
  minEditableWallLength,
  parseNumericLengthInput,
  type PlanFloorModel,
  resizeWallLength,
  type SelectedPlanEntity,
} from "../features/editor-2d/planEditorModel";

export interface AttachedGlbSummary {
  fileName: string;
  assetVersion: string;
}

export interface InspectorPanelProps {
  project: Project;
  scenarioName: string;
  floor: PlanFloorModel;
  unitSystem: UnitSystem;
  selectedEntity: SelectedPlanEntity | null;
  attachedGlbByObjectId?: Readonly<Record<string, AttachedGlbSummary>>;
  onAttachGlb?: (objectId: string, file: File) => Promise<void>;
  onClearGlb?: (objectId: string) => void;
  onUpdateProject: (patch: Partial<Pick<Project, "name" | "displayUnitSystem" | "northAngleDegrees">>) => void;
  onUpdateFloorCeiling: (ceilingHeightMeters: number) => void;
  onUpdateWall: (wall: Wall) => void;
  onDeleteWall: (wallId: string) => void;
  onAddOpening: (wallId: string, opening: Opening) => void;
  onDeleteOpening: (wallId: string, openingId: string) => void;
  onUpdateRoom: (room: RoomArea) => void;
  onDeleteRoom: (roomId: string) => void;
  onUpdateObject: (obj: SceneObject) => void;
  onDeleteObject: (objectId: string) => void;
  onUpdateProvenance: (entity: SelectedPlanEntity, sourceType: MeasurementSourceType, verifiedByUser: boolean) => void;
  readOnly?: boolean;
}

const unitSuffix = (unitSystem: UnitSystem): string => (unitSystem === "imperial" ? "ft" : "m");

function getErrorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "issues" in error && Array.isArray(error.issues)) {
    const first: unknown = error.issues[0];
    if (typeof first === "object" && first !== null && "message" in first && typeof first.message === "string") {
      return first.message;
    }
  }
  return error instanceof Error ? error.message : "Invalid value";
}

function normalizeAngleDeg(value: number): number {
  const mod = value % 360;
  return mod < 0 ? mod + 360 : mod;
}

function ProvenanceFields({
  sourceType,
  verifiedByUser,
  onChange,
}: {
  sourceType: MeasurementSourceType;
  verifiedByUser: boolean;
  onChange: (nextSource: MeasurementSourceType, nextVerified: boolean) => void;
}) {
  const selectId = useId();
  const checkId = useId();
  return (
    <section className="ht-insp-section" aria-label="Provenance">
      <h3>Provenance</h3>
      <div className="ht-field">
        <label htmlFor={selectId}>Source type</label>
        <select
          id={selectId}
          className="ht-ws-select"
          value={sourceType}
          onChange={(e) => {
            const parsed = MeasurementSourceTypeSchema.safeParse(e.target.value);
            if (parsed.success) onChange(parsed.data, verifiedByUser);
          }}
        >
          {MeasurementSourceTypeSchema.options.map((opt) => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </select>
      </div>
      <label className="ht-field-check" htmlFor={checkId}>
        <input
          id={checkId}
          type="checkbox"
          checked={verifiedByUser}
          onChange={(e) => onChange(sourceType, e.target.checked)}
        />
        <span>Verified by user</span>
      </label>
    </section>
  );
}

function WallInspector({
  wall,
  unitSystem,
  readOnly = false,
  onUpdateWall,
  onDeleteWall,
  onAddOpening,
  onDeleteOpening,
  onUpdateProvenance,
}: {
  wall: Wall;
  unitSystem: UnitSystem;
  readOnly?: boolean;
  onUpdateWall: (wall: Wall) => void;
  onDeleteWall: (wallId: string) => void;
  onAddOpening: (wallId: string, opening: Opening) => void;
  onDeleteOpening: (wallId: string, openingId: string) => void;
  onUpdateProvenance: (sourceType: MeasurementSourceType, verifiedByUser: boolean) => void;
}) {
  const suffix = unitSuffix(unitSystem);
  const idPrefix = useId();
  const currentLength = wallLength(wall.startPoint, wall.endPoint);

  const [lengthDraft, setLengthDraft] = useState("");
  const [heightDraft, setHeightDraft] = useState("");
  const [thicknessDraft, setThicknessDraft] = useState("");
  const [sizeError, setSizeError] = useState<string | null>(null);

  const [opType, setOpType] = useState<OpeningType>("door");
  const [opOffset, setOpOffset] = useState("");
  const [opWidth, setOpWidth] = useState("");
  const [opSill, setOpSill] = useState("");
  const [opHeight, setOpHeight] = useState("");
  const [opSwing, setOpSwing] = useState<OpeningSwingDirection>("inward_left");
  const [opError, setOpError] = useState<string | null>(null);

  useEffect(() => {
    setLengthDraft(formatNumericLengthValue(currentLength, unitSystem));
    setHeightDraft(formatNumericLengthValue(wall.height, unitSystem));
    setThicknessDraft(formatNumericLengthValue(wall.thickness, unitSystem));
    setSizeError(null);
  }, [currentLength, unitSystem, wall.height, wall.id, wall.thickness]);

  useEffect(() => {
    setOpOffset(formatNumericLengthValue(0.5, unitSystem));
    setOpWidth(formatNumericLengthValue(opType === "window" ? 1.2 : 0.9, unitSystem));
    setOpSill(formatNumericLengthValue(opType === "window" ? 0.9 : 0, unitSystem));
    setOpHeight(formatNumericLengthValue(opType === "window" ? 1.2 : 2.1, unitSystem));
    setOpError(null);
  }, [opType, unitSystem, wall.id]);

  const handleApplyWallSize = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const targetLen = parseNumericLengthInput(lengthDraft, unitSystem);
    const targetHeight = parseNumericLengthInput(heightDraft, unitSystem);
    const targetThick = parseNumericLengthInput(thicknessDraft, unitSystem);
    if (targetLen === null || targetHeight === null || targetThick === null) {
      setSizeError("Enter valid numeric wall dimensions.");
      return;
    }
    const minLen = minEditableWallLength(wall);
    if (targetLen < minLen) {
      setSizeError(`Length must be at least ${formatLength(minLen, unitSystem)}.`);
      return;
    }
    const resized = resizeWallLength(wall, targetLen);
    const parsed = WallSchema.safeParse({ ...resized, height: targetHeight, thickness: targetThick });
    if (!parsed.success) {
      setSizeError(parsed.error.issues[0]?.message ?? "Invalid wall dimensions.");
      return;
    }
    setSizeError(null);
    onUpdateWall(parsed.data);
  };

  const handleSubmitOpening = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const offsetAlongWall = parseNumericLengthInput(opOffset, unitSystem);
    const width = parseNumericLengthInput(opWidth, unitSystem);
    const sillHeight = parseNumericLengthInput(opSill, unitSystem);
    const height = parseNumericLengthInput(opHeight, unitSystem);
    if (offsetAlongWall === null || width === null || sillHeight === null || height === null) {
      setOpError("Enter valid numeric values for opening offset, width, sill, and height.");
      return;
    }
    try {
      onAddOpening(wall.id, {
        id: crypto.randomUUID(),
        wallId: wall.id,
        type: opType,
        offsetAlongWall,
        width,
        sillHeight,
        height,
        ...(opType === "door" ? { swingDirection: opSwing } : {}),
        measurement: {
          sourceType: "assumed",
          verifiedByUser: false,
          updatedAt: new Date().toISOString(),
        },
      });
      setOpError(null);
    } catch (error) {
      setOpError(getErrorMessage(error));
    }
  };

  return (
    <>
      <div className="ht-panel-header">
        <div className="ht-panel-title-row">
          <h2>Wall</h2>
          <span className="ht-panel-meta">{wall.isExterior ? "Exterior" : "Interior"}</span>
        </div>
        <p className="ht-panel-meta" title={wall.id}>{wall.id}</p>
      </div>

      <div className="ht-inspector-body">
        <fieldset disabled={readOnly} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: "14px" }}>
        <form className="ht-insp-section" onSubmit={handleApplyWallSize} noValidate>
          <h3>Dimensions</h3>
          <div className="ht-field">
            <label htmlFor={`${idPrefix}-len`}>Length ({suffix})</label>
            <input id={`${idPrefix}-len`} className="ht-ws-input" type="number" step="0.01" value={lengthDraft} onChange={(e) => setLengthDraft(e.target.value)} />
          </div>
          <div className="ht-field-grid-2">
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-h`}>Height ({suffix})</label>
              <input id={`${idPrefix}-h`} className="ht-ws-input" type="number" step="0.01" value={heightDraft} onChange={(e) => setHeightDraft(e.target.value)} />
            </div>
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-t`}>Thickness ({suffix})</label>
              <input id={`${idPrefix}-t`} className="ht-ws-input" type="number" step="0.01" value={thicknessDraft} onChange={(e) => setThicknessDraft(e.target.value)} />
            </div>
          </div>
          {sizeError && <p className="ht-insp-error" role="alert">{sizeError}</p>}
          <button type="submit" className="ht-ws-btn ht-ws-btn-primary ht-ws-btn-sm">Apply Wall Size</button>
        </form>

        <ProvenanceFields
          sourceType={wall.measurement.sourceType}
          verifiedByUser={wall.measurement.verifiedByUser}
          onChange={onUpdateProvenance}
        />

        <section className="ht-insp-section" aria-label="Wall openings">
          <h3>Openings ({wall.openings.length})</h3>
          {wall.openings.length === 0 ? (
            <p className="ht-hier-empty">No openings on this wall.</p>
          ) : (
            <ul className="ht-opening-list">
              {wall.openings.map((op) => (
                <li key={op.id} className="ht-opening-item">
                  <div className="ht-opening-meta">
                    <strong>{op.type}</strong>
                    <span>
                      w {formatLength(op.width, unitSystem)} &middot; @ {formatLength(op.offsetAlongWall, unitSystem)}
                    </span>
                    <span>
                      h {formatLength(op.height, unitSystem)} &middot; sill {formatLength(op.sillHeight, unitSystem)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ht-ws-btn ht-ws-btn-danger ht-ws-btn-sm"
                    aria-label={`Delete ${op.type} opening`}
                    onClick={() => onDeleteOpening(wall.id, op.id)}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}

          <form className="ht-insp-section" onSubmit={handleSubmitOpening} noValidate>
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-op-type`}>Opening type</label>
              <select
                id={`${idPrefix}-op-type`}
                className="ht-ws-select"
                value={opType}
                onChange={(e) => {
                  const parsed = OpeningTypeSchema.safeParse(e.target.value);
                  if (parsed.success) setOpType(parsed.data);
                }}
              >
                {OpeningTypeSchema.options.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            </div>
            <div className="ht-field-grid-2">
              <div className="ht-field">
                <label htmlFor={`${idPrefix}-op-off`}>Offset ({suffix})</label>
                <input id={`${idPrefix}-op-off`} className="ht-ws-input" type="number" step="0.01" value={opOffset} onChange={(e) => setOpOffset(e.target.value)} />
              </div>
              <div className="ht-field">
                <label htmlFor={`${idPrefix}-op-w`}>Width ({suffix})</label>
                <input id={`${idPrefix}-op-w`} className="ht-ws-input" type="number" step="0.01" value={opWidth} onChange={(e) => setOpWidth(e.target.value)} />
              </div>
              <div className="ht-field">
                <label htmlFor={`${idPrefix}-op-sill`}>Sill ({suffix})</label>
                <input id={`${idPrefix}-op-sill`} className="ht-ws-input" type="number" step="0.01" value={opSill} onChange={(e) => setOpSill(e.target.value)} />
              </div>
              <div className="ht-field">
                <label htmlFor={`${idPrefix}-op-h`}>Opening height ({suffix})</label>
                <input id={`${idPrefix}-op-h`} className="ht-ws-input" type="number" step="0.01" value={opHeight} onChange={(e) => setOpHeight(e.target.value)} />
              </div>
            </div>
            {opType === "door" && (
              <div className="ht-field">
                <label htmlFor={`${idPrefix}-op-swing`}>Swing direction</label>
                <select
                  id={`${idPrefix}-op-swing`}
                  className="ht-ws-select"
                  value={opSwing}
                  onChange={(e) => {
                    const parsed = OpeningSwingDirectionSchema.safeParse(e.target.value);
                    if (parsed.success) setOpSwing(parsed.data);
                  }}
                >
                  {OpeningSwingDirectionSchema.options.map((opt) => (
                    <option key={opt} value={opt}>{opt}</option>
                  ))}
                </select>
              </div>
            )}
            {opError && <p className="ht-insp-error" role="alert">{opError}</p>}
            <button type="submit" className="ht-ws-btn ht-ws-btn-sm">Add Opening</button>
          </form>
        </section>

        <button type="button" className="ht-ws-btn ht-ws-btn-danger" onClick={() => onDeleteWall(wall.id)}>
          Delete Wall
        </button>
        </fieldset>
      </div>
    </>
  );
}

function RoomInspector({
  room,
  unitSystem,
  readOnly = false,
  onUpdateRoom,
  onDeleteRoom,
  onUpdateProvenance,
}: {
  room: RoomArea;
  unitSystem: UnitSystem;
  readOnly?: boolean;
  onUpdateRoom: (room: RoomArea) => void;
  onDeleteRoom: (roomId: string) => void;
  onUpdateProvenance: (sourceType: MeasurementSourceType, verifiedByUser: boolean) => void;
}) {
  const idPrefix = useId();
  const areaSqM = polygonArea(room.boundary);
  const perimeterM = polygonPerimeter(room.boundary);
  const [nameDraft, setNameDraft] = useState(room.name);
  useEffect(() => { setNameDraft(room.name); }, [room.id, room.name]);
  return (
    <>
      <div className="ht-panel-header">
        <h2>Room</h2>
        <p className="ht-panel-meta">{room.id}</p>
      </div>
      <div className="ht-inspector-body">
        <fieldset disabled={readOnly} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: "14px" }}>
        <section className="ht-insp-section">
          <h3>Properties</h3>
          <div className="ht-field">
            <label htmlFor={`${idPrefix}-name`}>Room name</label>
            <input
              id={`${idPrefix}-name`}
              className="ht-ws-input"
              type="text"
              value={nameDraft}
              onChange={(e) => {
                setNameDraft(e.target.value);
                if (e.target.value.trim().length > 0) onUpdateRoom({ ...room, name: e.target.value });
              }}
              onBlur={() => { if (nameDraft.trim().length === 0) setNameDraft(room.name); }}
            />
          </div>
          <div className="ht-field">
            <label htmlFor={`${idPrefix}-cat`}>Category</label>
            <select
              id={`${idPrefix}-cat`}
              className="ht-ws-select"
              value={room.category}
              onChange={(e) => {
                const parsed = AreaCategorySchema.safeParse(e.target.value);
                if (parsed.success) onUpdateRoom({ ...room, category: parsed.data });
              }}
            >
              {AreaCategorySchema.options.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          </div>
          <label className="ht-field-check" htmlFor={`${idPrefix}-out`}>
            <input
              id={`${idPrefix}-out`}
              type="checkbox"
              checked={room.isOutdoor}
              onChange={(e) => onUpdateRoom({ ...room, isOutdoor: e.target.checked })}
            />
            <span>Outdoor area</span>
          </label>
        </section>

        <section className="ht-insp-section">
          <h3>Metrics</h3>
          <dl className="ht-metrics-grid">
            <div>
              <dt>Area</dt>
              <dd>{formatArea(areaSqM, unitSystem)}</dd>
            </div>
            <div>
              <dt>Perimeter</dt>
              <dd>{formatLength(perimeterM, unitSystem)}</dd>
            </div>
          </dl>
        </section>

        <ProvenanceFields
          sourceType={room.measurement.sourceType}
          verifiedByUser={room.measurement.verifiedByUser}
          onChange={onUpdateProvenance}
        />

        <button type="button" className="ht-ws-btn ht-ws-btn-danger" onClick={() => onDeleteRoom(room.id)}>
          Delete Room
        </button>
        </fieldset>
      </div>
    </>
  );
}

function ObjectInspector({
  obj,
  unitSystem,
  readOnly = false,
  attachedGlb,
  onAttachGlb,
  onClearGlb,
  onUpdateObject,
  onDeleteObject,
  onUpdateProvenance,
}: {
  obj: SceneObject;
  unitSystem: UnitSystem;
  readOnly?: boolean;
  attachedGlb?: AttachedGlbSummary;
  onAttachGlb?: (objectId: string, file: File) => Promise<void>;
  onClearGlb?: (objectId: string) => void;
  onUpdateObject: (obj: SceneObject) => void;
  onDeleteObject: (objectId: string) => void;
  onUpdateProvenance: (sourceType: MeasurementSourceType, verifiedByUser: boolean) => void;
}) {
  const suffix = unitSuffix(unitSystem);
  const idPrefix = useId();
  const [nameDraft, setNameDraft] = useState(obj.name);
  const [pos, setPos] = useState({ x: "", y: "", z: "" });
  const [dim, setDim] = useState({ w: "", h: "", d: "" });
  const [rot, setRot] = useState("");
  const [colorDraft, setColorDraft] = useState(obj.colorHex ?? "#94a3b8");
  const [geoError, setGeoError] = useState<string | null>(null);
  const [glbBusyObjectId, setGlbBusyObjectId] = useState<string | null>(null);
  const [glbError, setGlbError] = useState<string | null>(null);
  const activeObjectIdRef = useRef(obj.id);
  const isGlbBusy = glbBusyObjectId === obj.id;

  useEffect(() => {
    activeObjectIdRef.current = obj.id;
    setNameDraft(obj.name);
  }, [obj.id, obj.name]);

  useEffect(() => {
    setGlbError(null);
  }, [obj.id]);

  useEffect(() => {
    setPos({
      x: formatNumericLengthValue(obj.position.x, unitSystem),
      y: formatNumericLengthValue(obj.position.y, unitSystem),
      z: formatNumericLengthValue(obj.position.z, unitSystem),
    });
    setDim({
      w: formatNumericLengthValue(obj.dimensions.width, unitSystem),
      h: formatNumericLengthValue(obj.dimensions.height, unitSystem),
      d: formatNumericLengthValue(obj.dimensions.depth, unitSystem),
    });
    setRot(String(obj.rotationDeg));
    setColorDraft(obj.colorHex ?? "#94a3b8");
    setGeoError(null);
  }, [obj.colorHex, obj.dimensions.depth, obj.dimensions.height, obj.dimensions.width, obj.id, obj.position.x, obj.position.y, obj.position.z, obj.rotationDeg, unitSystem]);

  const handleApplyGeometry = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const px = parseNumericLengthInput(pos.x, unitSystem);
    const py = parseNumericLengthInput(pos.y, unitSystem);
    const pz = parseNumericLengthInput(pos.z, unitSystem);
    const dw = parseNumericLengthInput(dim.w, unitSystem);
    const dh = parseNumericLengthInput(dim.h, unitSystem);
    const dd = parseNumericLengthInput(dim.d, unitSystem);
    const rawRot = Number(rot);
    if (px === null || py === null || pz === null || dw === null || dh === null || dd === null || !Number.isFinite(rawRot)) {
      setGeoError("Enter valid numeric transform and dimension values.");
      return;
    }
    const candidate = SceneObjectSchema.safeParse({
      ...obj,
      position: { x: px, y: py, z: pz },
      dimensions: { width: dw, height: dh, depth: dd },
      rotationDeg: normalizeAngleDeg(rawRot),
    });
    if (!candidate.success) {
      setGeoError(candidate.error.issues[0]?.message ?? "Invalid object geometry.");
      return;
    }
    setGeoError(null);
    onUpdateObject(candidate.data);
  };

  const handleGlbFileChange = async (file: File) => {
    if (!onAttachGlb) return;
    const targetId = obj.id;
    setGlbBusyObjectId(targetId);
    setGlbError(null);
    try {
      await onAttachGlb(targetId, file);
    } catch (error) {
      if (activeObjectIdRef.current === targetId) {
        setGlbError(getErrorMessage(error));
      }
    } finally {
      setGlbBusyObjectId((prev) => (prev === targetId ? null : prev));
    }
  };

  return (
    <>
      <div className="ht-panel-header">
        <h2>Object</h2>
        <p className="ht-panel-meta">{obj.id}</p>
      </div>
      <div className="ht-inspector-body">
        <fieldset disabled={readOnly} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: "14px" }}>
        <section className="ht-insp-section">
          <h3>Properties</h3>
          <div className="ht-field">
            <label htmlFor={`${idPrefix}-name`}>Object name</label>
            <input
              id={`${idPrefix}-name`}
              className="ht-ws-input"
              type="text"
              value={nameDraft}
              onChange={(e) => {
                setNameDraft(e.target.value);
                if (e.target.value.trim().length > 0) onUpdateObject({ ...obj, name: e.target.value });
              }}
              onBlur={() => { if (nameDraft.trim().length === 0) setNameDraft(obj.name); }}
            />
          </div>
          <div className="ht-field-grid-2">
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-cat`}>Category</label>
              <select
                id={`${idPrefix}-cat`}
                className="ht-ws-select"
                value={obj.category}
                onChange={(e) => {
                  const parsed = ObjectCategorySchema.safeParse(e.target.value);
                  if (parsed.success) onUpdateObject({ ...obj, category: parsed.data });
                }}
              >
                {ObjectCategorySchema.options.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            </div>
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-status`}>Status</label>
              <select
                id={`${idPrefix}-status`}
                className="ht-ws-select"
                value={obj.status}
                onChange={(e) => {
                  const parsed = EntityStatusSchema.safeParse(e.target.value);
                  if (parsed.success) onUpdateObject({ ...obj, status: parsed.data });
                }}
              >
                {EntityStatusSchema.options.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="ht-field">
            <label htmlFor={`${idPrefix}-geo`}>Geometry type</label>
            <select
              id={`${idPrefix}-geo`}
              className="ht-ws-select"
              value={obj.geometryType}
              onChange={(e) => {
                const parsed = GeometryTypeSchema.safeParse(e.target.value);
                if (!parsed.success) return;
                const nextType = parsed.data;
                const hw = obj.dimensions.width / 2;
                const hd = obj.dimensions.depth / 2;
                const polygon2D =
                  nextType === "extruded_polygon" && (!obj.polygon2D || obj.polygon2D.length < 3)
                    ? [{ x: -hw, z: -hd }, { x: hw, z: -hd }, { x: hw, z: hd }, { x: -hw, z: hd }]
                    : obj.polygon2D;
                onUpdateObject({ ...obj, geometryType: nextType, ...(polygon2D ? { polygon2D } : {}) });
              }}
            >
              {GeometryTypeSchema.options.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          </div>
          <div className="ht-field">
            <label htmlFor={`${idPrefix}-color`}>Color</label>
            <div className="ht-color-row">
              <input
                type="color"
                aria-label="Pick object color"
                className="ht-color-picker"
                value={HexColorSchema.safeParse(colorDraft).success ? colorDraft : "#94a3b8"}
                onChange={(e) => {
                  setColorDraft(e.target.value);
                  onUpdateObject({ ...obj, colorHex: e.target.value });
                }}
              />
              <input
                id={`${idPrefix}-color`}
                className="ht-ws-input"
                type="text"
                value={colorDraft}
                onChange={(e) => {
                  setColorDraft(e.target.value);
                  if (HexColorSchema.safeParse(e.target.value).success) {
                    onUpdateObject({ ...obj, colorHex: e.target.value });
                  }
                }}
              />
            </div>
          </div>
          <label className="ht-field-check" htmlFor={`${idPrefix}-shadow`}>
            <input
              id={`${idPrefix}-shadow`}
              type="checkbox"
              checked={obj.castsShadow}
              onChange={(e) => onUpdateObject({ ...obj, castsShadow: e.target.checked })}
            />
            <span>Casts shadow</span>
          </label>
        </section>

        <form className="ht-insp-section" onSubmit={handleApplyGeometry} noValidate>
          <h3>Transform &amp; Size</h3>
          <div className="ht-field-grid-3">
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-px`}>X ({suffix})</label>
              <input id={`${idPrefix}-px`} className="ht-ws-input" type="number" step="0.01" value={pos.x} onChange={(e) => setPos((p) => ({ ...p, x: e.target.value }))} />
            </div>
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-py`}>Y ({suffix})</label>
              <input id={`${idPrefix}-py`} className="ht-ws-input" type="number" step="0.01" value={pos.y} onChange={(e) => setPos((p) => ({ ...p, y: e.target.value }))} />
            </div>
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-pz`}>Z ({suffix})</label>
              <input id={`${idPrefix}-pz`} className="ht-ws-input" type="number" step="0.01" value={pos.z} onChange={(e) => setPos((p) => ({ ...p, z: e.target.value }))} />
            </div>
          </div>
          <div className="ht-field-grid-3">
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-dw`}>W ({suffix})</label>
              <input id={`${idPrefix}-dw`} className="ht-ws-input" type="number" step="0.01" value={dim.w} onChange={(e) => setDim((d) => ({ ...d, w: e.target.value }))} />
            </div>
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-dh`}>H ({suffix})</label>
              <input id={`${idPrefix}-dh`} className="ht-ws-input" type="number" step="0.01" value={dim.h} onChange={(e) => setDim((d) => ({ ...d, h: e.target.value }))} />
            </div>
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-dd`}>D ({suffix})</label>
              <input id={`${idPrefix}-dd`} className="ht-ws-input" type="number" step="0.01" value={dim.d} onChange={(e) => setDim((d) => ({ ...d, d: e.target.value }))} />
            </div>
          </div>
          <div className="ht-field">
            <label htmlFor={`${idPrefix}-rot`}>Rotation (°)</label>
            <input id={`${idPrefix}-rot`} className="ht-ws-input" type="number" step="1" value={rot} onChange={(e) => setRot(e.target.value)} />
          </div>
          {geoError && <p className="ht-insp-error" role="alert">{geoError}</p>}
          <button type="submit" className="ht-ws-btn ht-ws-btn-primary ht-ws-btn-sm">Apply Object Geometry</button>
        </form>

        {(onAttachGlb || onClearGlb) && (
          <section className="ht-insp-section" aria-label="Visual model preview">
            <h3>Visual Model</h3>
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-glb`}>Visual Model (.glb/.gltf)</label>
              {onAttachGlb && (
                <input
                  id={`${idPrefix}-glb`}
                  className="ht-ws-input"
                  style={{ height: "auto", padding: "4px 6px", fontSize: "11px" }}
                  type="file"
                  accept=".glb,.gltf"
                  disabled={isGlbBusy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    void handleGlbFileChange(file);
                  }}
                />
              )}
            </div>
            {attachedGlb && (
              <p className="ht-panel-meta" data-testid="attached-glb-summary">
                Attached: {attachedGlb.fileName} (glTF {attachedGlb.assetVersion})
              </p>
            )}
            <p className="ht-panel-meta">
              Preview only — scaled to fit. Domain dimensions and collision bounds stay authoritative.
            </p>
            {isGlbBusy && <p className="ht-panel-meta">Loading model locally...</p>}
            {glbError && <p className="ht-insp-error" role="alert">{glbError}</p>}
            {onClearGlb && (
              <button
                type="button"
                className="ht-ws-btn ht-ws-btn-sm"
                disabled={!attachedGlb || isGlbBusy}
                onClick={() => {
                  setGlbError(null);
                  onClearGlb(obj.id);
                }}
              >
                Clear Model
              </button>
            )}
          </section>
        )}

        <ProvenanceFields
          sourceType={obj.measurement.sourceType}
          verifiedByUser={obj.measurement.verifiedByUser}
          onChange={onUpdateProvenance}
        />

        <button type="button" className="ht-ws-btn ht-ws-btn-danger" onClick={() => onDeleteObject(obj.id)}>
          Delete Object
        </button>
        </fieldset>
      </div>
    </>
  );
}

function ProjectInspector({
  project,
  scenarioName,
  floor,
  unitSystem,
  readOnly = false,
  onUpdateProject,
  onUpdateFloorCeiling,
}: {
  project: Project;
  scenarioName: string;
  floor: PlanFloorModel;
  unitSystem: UnitSystem;
  readOnly?: boolean;
  onUpdateProject: InspectorPanelProps["onUpdateProject"];
  onUpdateFloorCeiling: (ceilingHeightMeters: number) => void;
}) {
  const idPrefix = useId();
  const suffix = unitSuffix(unitSystem);
  const [nameDraft, setNameDraft] = useState(project.name);
  const [northDraft, setNorthDraft] = useState(String(project.northAngleDegrees));
  const [ceilingDraft, setCeilingDraft] = useState("");
  const [ceilingError, setCeilingError] = useState<string | null>(null);

  useEffect(() => { setNameDraft(project.name); }, [project.id, project.name]);
  useEffect(() => { setNorthDraft(String(project.northAngleDegrees)); }, [project.id, project.northAngleDegrees]);

  useEffect(() => {
    setCeilingDraft(formatNumericLengthValue(floor.floor.ceilingHeight, unitSystem));
    setCeilingError(null);
  }, [floor.floor.ceilingHeight, floor.floor.id, unitSystem]);

  const handleApplyCeiling = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const meters = parseNumericLengthInput(ceilingDraft, unitSystem);
    if (meters === null) {
      setCeilingError("Enter a valid numeric ceiling height.");
      return;
    }
    const parsed = FloorSchema.safeParse({ ...floor.floor, ceilingHeight: meters });
    if (!parsed.success) {
      setCeilingError(parsed.error.issues[0]?.message ?? "Invalid ceiling height.");
      return;
    }
    setCeilingError(null);
    onUpdateFloorCeiling(parsed.data.ceilingHeight);
  };

  return (
    <>
      <div className="ht-panel-header">
        <h2>Project</h2>
        <p className="ht-panel-meta">Scenario: {scenarioName}</p>
      </div>
      <div className="ht-inspector-body">
        <section className="ht-insp-section">
          <h3>Metadata</h3>
          <div className="ht-field">
            <label htmlFor={`${idPrefix}-name`}>Project name</label>
            <input
              id={`${idPrefix}-name`}
              className="ht-ws-input"
              type="text"
              value={nameDraft}
              onChange={(e) => {
                setNameDraft(e.target.value);
                if (e.target.value.trim().length > 0) onUpdateProject({ name: e.target.value });
              }}
              onBlur={() => { if (nameDraft.trim().length === 0) setNameDraft(project.name); }}
            />
          </div>
          <div className="ht-field-grid-2">
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-units`}>Units</label>
              <select
                id={`${idPrefix}-units`}
                className="ht-ws-select"
                value={project.displayUnitSystem}
                onChange={(e) => {
                  const parsed = UnitSystemSchema.safeParse(e.target.value);
                  if (parsed.success) onUpdateProject({ displayUnitSystem: parsed.data });
                }}
              >
                <option value="metric">Metric (m)</option>
                <option value="imperial">Imperial (ft)</option>
              </select>
            </div>
            <div className="ht-field">
              <label htmlFor={`${idPrefix}-north`}>North angle (°)</label>
              <input
                id={`${idPrefix}-north`}
                className="ht-ws-input"
                type="number"
                step="1"
                value={northDraft}
                onChange={(e) => {
                  setNorthDraft(e.target.value);
                  const num = Number(e.target.value);
                  if (e.target.value.trim().length > 0 && Number.isFinite(num)) {
                    onUpdateProject({ northAngleDegrees: normalizeAngleDeg(num) });
                  }
                }}
                onBlur={() => setNorthDraft(String(project.northAngleDegrees))}
              />
            </div>
          </div>
        </section>

        <fieldset disabled={readOnly} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
        <form className="ht-insp-section" onSubmit={handleApplyCeiling} noValidate>
          <h3>Active Floor</h3>
          <div className="ht-field">
            <label htmlFor={`${idPrefix}-ceil`}>Ceiling height ({suffix})</label>
            <input id={`${idPrefix}-ceil`} className="ht-ws-input" type="number" step="0.01" value={ceilingDraft} onChange={(e) => setCeilingDraft(e.target.value)} />
          </div>
          {ceilingError && <p className="ht-insp-error" role="alert">{ceilingError}</p>}
          <button type="submit" className="ht-ws-btn ht-ws-btn-sm">Apply Ceiling Height</button>
        </form>
        </fieldset>

        <section className="ht-insp-section">
          <h3>Summary</h3>
          <dl className="ht-metrics-grid">
            <div>
              <dt>Rooms</dt>
              <dd>{floor.rooms.length}</dd>
            </div>
            <div>
              <dt>Walls</dt>
              <dd>{floor.walls.length}</dd>
            </div>
            <div>
              <dt>Objects</dt>
              <dd>{floor.objects.length}</dd>
            </div>
            <div>
              <dt>Elevation</dt>
              <dd>{formatLength(floor.floor.elevation, unitSystem)}</dd>
            </div>
          </dl>
        </section>
      </div>
    </>
  );
}

export function InspectorPanel(props: InspectorPanelProps) {
  const { floor, selectedEntity, unitSystem } = props;
  const selectedWall = selectedEntity?.kind === "wall" ? floor.walls.find((w) => w.id === selectedEntity.id) : undefined;
  const selectedRoom = selectedEntity?.kind === "room" ? floor.rooms.find((r) => r.id === selectedEntity.id) : undefined;
  const selectedObject = selectedEntity?.kind === "object" ? floor.objects.find((o) => o.id === selectedEntity.id) : undefined;

  return (
    <aside className="ht-panel ht-inspector" aria-label="Inspector">
      {selectedWall ? (
        <WallInspector
          wall={selectedWall}
          unitSystem={unitSystem}
          readOnly={props.readOnly}
          onUpdateWall={props.onUpdateWall}
          onDeleteWall={props.onDeleteWall}
          onAddOpening={props.onAddOpening}
          onDeleteOpening={props.onDeleteOpening}
          onUpdateProvenance={(src, ver) => props.onUpdateProvenance({ kind: "wall", id: selectedWall.id }, src, ver)}
        />
      ) : selectedRoom ? (
        <RoomInspector
          room={selectedRoom}
          unitSystem={unitSystem}
          readOnly={props.readOnly}
          onUpdateRoom={props.onUpdateRoom}
          onDeleteRoom={props.onDeleteRoom}
          onUpdateProvenance={(src, ver) => props.onUpdateProvenance({ kind: "room", id: selectedRoom.id }, src, ver)}
        />
      ) : selectedObject ? (
        <ObjectInspector
          obj={selectedObject}
          unitSystem={unitSystem}
          readOnly={props.readOnly}
          attachedGlb={props.attachedGlbByObjectId?.[selectedObject.id]}
          onAttachGlb={props.onAttachGlb}
          onClearGlb={props.onClearGlb}
          onUpdateObject={props.onUpdateObject}
          onDeleteObject={props.onDeleteObject}
          onUpdateProvenance={(src, ver) => props.onUpdateProvenance({ kind: "object", id: selectedObject.id }, src, ver)}
        />
      ) : (
        <ProjectInspector
          project={props.project}
          scenarioName={props.scenarioName}
          floor={floor}
          unitSystem={unitSystem}
          readOnly={props.readOnly}
          onUpdateProject={props.onUpdateProject}
          onUpdateFloorCeiling={props.onUpdateFloorCeiling}
        />
      )}
    </aside>
  );
}
