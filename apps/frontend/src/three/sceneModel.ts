import {
  buildWallSegments,
  degToRad,
  wallAngleRad,
  wallLength,
  wallThreeRotationY,
  type WallOpeningFrame,
  type WallSegment,
} from "@hometwin/geometry-core";
import type {
  AreaCategory, Floor, GeometryType, MeasurementSourceType,
  Point2D, Point3D, RoomArea, SceneObject, Wall,
} from "@hometwin/shared-schemas";

export type SelectedEntityKind = "wall" | "room" | "object";
export interface SelectedSceneEntity { kind: SelectedEntityKind; id: string }
export type ObjectGhostMode = "existing" | "proposed" | "normal";
export type CameraPreset = "iso" | "top" | "front";
export interface OrbitState { azimuth: number; polar: number; distance: number }

export const CAMERA_PRESETS: Record<CameraPreset, Omit<OrbitState, "distance"> & { distanceScale: number }> = {
  iso: { azimuth: 0.72, polar: 0.92, distanceScale: 1.0 },
  top: { azimuth: 0.0, polar: 0.08, distanceScale: 1.08 },
  front: { azimuth: 0.0, polar: 1.24, distanceScale: 1.0 },
};

export const ORBIT_LIMITS = {
  minPolar: 0.06,
  maxPolar: Math.PI / 2 - 0.05,
  minDistance: 2.5,
  maxDistance: 60.0,
} as const;

export interface SceneFloorModel {
  floor: Floor;
  rooms: RoomArea[];
  walls: Wall[];
  objects: SceneObject[];
}

export interface SceneWallViewModel {
  wall: Wall;
  length: number;
  angleRad: number;
  rotationY: number;
  origin: Point3D;
  segments: WallSegment[];
  openingFrames: WallOpeningFrame[];
  grossAreaSqM: number;
  openingAreaSqM: number;
  netAreaSqM: number;
}

export interface MaterialProps {
  colorHex: string;
  emissiveHex: string;
  emissiveIntensity: number;
  roughness: number;
  metalness: number;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
  castShadow: boolean;
  receiveShadow: boolean;
}

export interface PrimitivePartDescriptor extends MaterialProps {
  key: string;
  kind: "box" | "cylinder";
  position: readonly [number, number, number];
  args: readonly [number, number, number];
  scale?: readonly [number, number, number];
}

export interface ExtrudedPolygonDescriptor extends MaterialProps {
  pointsXZ: readonly Point2D[];
  height: number;
}

export interface ObjectRenderDescriptor {
  objectId: string;
  geometryType: GeometryType;
  position: readonly [number, number, number];
  rotationY: number;
  parts: PrimitivePartDescriptor[];
  extrudePolygon?: ExtrudedPolygonDescriptor;
  bounds: { width: number; height: number; depth: number; centerY: number };
}

export interface SceneBoundsSummary {
  centerXZ: Point2D;
  sizeX: number;
  sizeZ: number;
  maxHeight: number;
  floorElevation: number;
  suggestedDistance: number;
  gridSize: number;
  shadowHalfExtent: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const normalizeZero = (value: number) => (value === 0 ? 0 : value);

export function clampOrbitState(orbit: OrbitState): OrbitState {
  return {
    azimuth: orbit.azimuth,
    polar: clamp(orbit.polar, ORBIT_LIMITS.minPolar, ORBIT_LIMITS.maxPolar),
    distance: clamp(orbit.distance, ORBIT_LIMITS.minDistance, ORBIT_LIMITS.maxDistance),
  };
}

export function computeOrbitCameraPosition(
  target: readonly [number, number, number],
  orbit: OrbitState,
): readonly [number, number, number] {
  const sinPolar = Math.sin(orbit.polar);
  return [
    target[0] + orbit.distance * sinPolar * Math.sin(orbit.azimuth),
    target[1] + orbit.distance * Math.cos(orbit.polar),
    target[2] + orbit.distance * sinPolar * Math.cos(orbit.azimuth),
  ];
}

export function presetToOrbitState(preset: CameraPreset, baseDistance: number): OrbitState {
  const spec = CAMERA_PRESETS[preset];
  return clampOrbitState({ azimuth: spec.azimuth, polar: spec.polar, distance: baseDistance * spec.distanceScale });
}

export function buildSceneWallViewModel(wall: Wall, floorElevation: number): SceneWallViewModel {
  const seg = buildWallSegments(wall);
  return {
    wall,
    length: wallLength(wall.startPoint, wall.endPoint),
    angleRad: wallAngleRad(wall.startPoint, wall.endPoint),
    rotationY: wallThreeRotationY(wall.startPoint, wall.endPoint),
    origin: { x: wall.startPoint.x, y: floorElevation, z: wall.startPoint.z },
    segments: seg.segments,
    openingFrames: seg.openingFrames,
    grossAreaSqM: seg.grossAreaSqM,
    openingAreaSqM: seg.openingAreaSqM,
    netAreaSqM: seg.netAreaSqM,
  };
}

function getProvenanceColor(sourceType: MeasurementSourceType, fallback: string): string {
  switch (sourceType) {
    case "inferred":
    case "assumed":
      return "#ebd7b2";
    case "documented":
      return "#e6ecf2";
    case "unknown":
      return "#d6d3d1";
    case "measured":
      return fallback;
  }
}

export function getWallSurfaceStyle(
  wall: Wall,
  isSelected: boolean,
  showProvenanceTint: boolean,
): { color: string; emissive: string; emissiveIntensity: number } {
  if (isSelected) return { color: "#dbeafe", emissive: "#2563eb", emissiveIntensity: 0.24 };
  const baseColor = wall.isExterior ? "#f0ece4" : "#e3dfd7";
  const color = showProvenanceTint ? getProvenanceColor(wall.measurement.sourceType, baseColor) : baseColor;
  return { color, emissive: "#000000", emissiveIntensity: 0 };
}

export function getRoomFloorColor(category: AreaCategory, isOutdoor: boolean): string {
  const map: Partial<Record<AreaCategory, string>> = {
    patio: "#cdc5b7",
    pool_area: "#d5d0c5",
    garden: "#9eb88d",
    driveway: "#b4b9c0",
    bathroom: "#d2dde3",
    kitchen: "#dad3c7",
    garage: "#c2c7ce",
  };
  return map[category] ?? (isOutdoor ? "#c6ccb9" : "#dfd7c9");
}

interface PartOpts { roughness?: number; metalness?: number; opacity?: number; castShadow?: boolean }

function resolveMaterial(
  baseColor: string,
  opts: PartOpts,
  defaultShadow: boolean,
  ghostMode: ObjectGhostMode,
  isSelected: boolean,
): MaterialProps {
  const baseOpacity = opts.opacity ?? 1;
  const cast = opts.castShadow ?? defaultShadow;
  const base = { roughness: opts.roughness ?? 0.78, metalness: opts.metalness ?? 0.04, receiveShadow: true };

  if (ghostMode === "existing") {
    return {
      ...base, colorHex: "#94a3b8", emissiveHex: isSelected ? "#3b82f6" : "#000000",
      emissiveIntensity: isSelected ? 0.2 : 0, opacity: Math.min(baseOpacity, 0.34),
      transparent: true, depthWrite: false, castShadow: false,
    };
  }
  if (ghostMode === "proposed") {
    return {
      ...base, colorHex: "#10b981", emissiveHex: isSelected ? "#2563eb" : "#059669",
      emissiveIntensity: isSelected ? 0.3 : 0.16, opacity: Math.min(baseOpacity, 0.82),
      transparent: true, depthWrite: true, castShadow: cast,
    };
  }
  return {
    ...base, colorHex: baseColor, emissiveHex: isSelected ? "#2563eb" : "#000000",
    emissiveIntensity: isSelected ? 0.24 : 0, opacity: baseOpacity,
    transparent: baseOpacity < 0.999, depthWrite: baseOpacity >= 0.999, castShadow: cast,
  };
}

type BoxFn = (
  key: string,
  position: readonly [number, number, number],
  args: readonly [number, number, number],
  color: string,
  opts?: PartOpts,
) => PrimitivePartDescriptor;

function buildPergolaParts(w: number, h: number, d: number, color: string, box: BoxFn): PrimitivePartDescriptor[] {
  const post = clamp(Math.min(w, d) * 0.045, 0.005, Math.min(0.18, Math.min(w, d) * 0.22));
  const beamH = clamp(h * 0.07, 0.001, Math.min(0.2, h * 0.22));
  const rafterH = clamp(h * 0.045, 0.001, Math.min(0.12, h * 0.16));
  const rafterW = clamp(post * 0.45, 0.003, 0.08);
  const postH = Math.max(0.001, h - beamH - rafterH);
  const px = w / 2 - post / 2;
  const pz = d / 2 - post / 2;
  const corners: Array<[string, number, number]> = [
    ["post-nw", -px, -pz], ["post-ne", px, -pz], ["post-sw", -px, pz], ["post-se", px, pz],
  ];
  const parts: PrimitivePartDescriptor[] = [
    ...corners.map(([k, x, z]) => box(k, [x, postH / 2, z], [post, postH, post], color, { roughness: 0.82 })),
    box("beam-north", [0, postH + beamH / 2, -pz], [w, beamH, post], color, { roughness: 0.8 }),
    box("beam-south", [0, postH + beamH / 2, pz], [w, beamH, post], color, { roughness: 0.8 }),
  ];
  const count = clamp(Math.round(w / 0.45) + 1, 3, 18);
  const spanX = Math.max(0, w - rafterW);
  for (let i = 0; i < count; i++) {
    const x = -spanX / 2 + (i / (count - 1)) * spanX;
    parts.push(box(`rafter-${i}`, [x, h - rafterH / 2, 0], [rafterW, rafterH, d], color, { roughness: 0.8 }));
  }
  return parts;
}

function buildFenceParts(w: number, h: number, d: number, color: string, box: BoxFn): PrimitivePartDescriptor[] {
  const capH = Math.min(0.06, h * 0.06);
  const bodyH = h - capH;
  const postCount = clamp(Math.ceil(w / 2.4) + 1, 2, 24);
  const postW = clamp(d * 1.15, 0.005, Math.min(0.22, w / (postCount * 1.6)));
  const panelD = Math.max(0.001, d * 0.62);
  const span = Math.max(0, w - postW);
  const parts: PrimitivePartDescriptor[] = [box("top-cap", [0, h - capH / 2, 0], [w, capH, d], "#b8b3aa", { roughness: 0.84 })];

  for (let i = 0; i < postCount; i++) {
    const x = -span / 2 + (i / (postCount - 1)) * span;
    parts.push(box(`post-${i}`, [x, bodyH / 2, 0], [postW, bodyH, d], "#b8b3aa", { roughness: 0.86 }));
    if (i < postCount - 1) {
      const nextX = -span / 2 + ((i + 1) / (postCount - 1)) * span;
      const gapW = nextX - x - postW;
      if (gapW > 0.005) {
        parts.push(box(`panel-${i}`, [(x + nextX) / 2, bodyH / 2, 0], [gapW, bodyH, panelD], color, { roughness: 0.88 }));
      }
    }
  }
  return parts;
}

function buildTypedParts(obj: SceneObject, box: BoxFn): PrimitivePartDescriptor[] {
  const { width: w, height: h, depth: d } = obj.dimensions;
  switch (obj.geometryType) {
    case "box":
    case "extruded_polygon":
      return [box("body", [0, h / 2, 0], [w, h, d], obj.colorHex ?? "#c9b79c")];
    case "composite_counter": {
      const toeH = Math.min(0.1, h * 0.12);
      const topH = Math.min(0.06, h * 0.1);
      const bodyH = Math.max(0.001, h - toeH - topH);
      const overhang = Math.min(0.05, d * 0.1);
      const bodyD = Math.max(0.001, d - overhang);
      const toeD = Math.max(0.001, bodyD - Math.min(0.04, bodyD * 0.12));
      return [
        box("toe-kick", [0, toeH / 2, -overhang / 2 - (bodyD - toeD) / 2], [Math.max(0.001, w - Math.min(0.04, w * 0.08)), toeH, toeD], "#3f4650", { roughness: 0.85 }),
        box("cabinet", [0, toeH + bodyH / 2, -overhang / 2], [w, bodyH, bodyD], obj.colorHex ?? "#9a7b5b", { roughness: 0.72 }),
        box("countertop", [0, h - topH / 2, 0], [w, topH, d], "#e5e7eb", { roughness: 0.42, metalness: 0.08 }),
      ];
    }
    case "pool_basin": {
      const rim = clamp(Math.min(w, d) * 0.06, 0.005, Math.min(0.24, Math.min(w, d) * 0.25));
      const innerW = Math.max(0.001, w - 2 * rim);
      const innerD = Math.max(0.001, d - 2 * rim);
      const floorH = h * 0.16;
      const waterH = h * 0.56;
      return [
        box("coping-north", [0, h / 2, -d / 2 + rim / 2], [w, h, rim], "#d9d4cb", { roughness: 0.84 }),
        box("coping-south", [0, h / 2, d / 2 - rim / 2], [w, h, rim], "#d9d4cb", { roughness: 0.84 }),
        box("coping-west", [-w / 2 + rim / 2, h / 2, 0], [rim, h, innerD], "#d9d4cb", { roughness: 0.84 }),
        box("coping-east", [w / 2 - rim / 2, h / 2, 0], [rim, h, innerD], "#d9d4cb", { roughness: 0.84 }),
        box("basin-liner", [0, floorH / 2, 0], [innerW, floorH, innerD], "#1e6fa0", { roughness: 0.6, castShadow: false }),
        box("water-surface", [0, floorH + waterH / 2, 0], [innerW, waterH, innerD], obj.colorHex ?? "#3aa6d8", { roughness: 0.14, metalness: 0.1, opacity: 0.82, castShadow: false }),
      ];
    }
    case "screen_plane": {
      const b = clamp(Math.min(w, h) * 0.04, 0.005, Math.min(0.12, Math.min(w, h) * 0.2));
      const innerW = Math.max(0.001, w - 2 * b);
      const innerH = Math.max(0.001, h - 2 * b);
      const fOpts: PartOpts = { roughness: 0.55, metalness: 0.25 };
      return [
        box("frame-top", [0, h - b / 2, 0], [w, b, d], "#1f2937", fOpts),
        box("frame-bottom", [0, b / 2, 0], [w, b, d], "#1f2937", fOpts),
        box("frame-left", [-w / 2 + b / 2, h / 2, 0], [b, innerH, d], "#1f2937", fOpts),
        box("frame-right", [w / 2 - b / 2, h / 2, 0], [b, innerH, d], "#1f2937", fOpts),
        box("screen-canvas", [0, h / 2, 0], [innerW, innerH, Math.max(0.001, d * 0.45)], obj.colorHex ?? "#f8fafc", { roughness: 0.92, metalness: 0 }),
      ];
    }
    case "pergola_frame":
      return buildPergolaParts(w, h, d, obj.colorHex ?? "#8b5e3c", box);
    case "roof_plane": {
      const soffitH = h * 0.36;
      const inset = Math.min(0.04, Math.min(w, d) * 0.05);
      return [
        box("soffit", [0, soffitH / 2, 0], [Math.max(0.001, w - inset), soffitH, Math.max(0.001, d - inset)], "#d4d8dd", { roughness: 0.86 }),
        box("roof-deck", [0, soffitH + (h - soffitH) / 2, 0], [w, h - soffitH, d], obj.colorHex ?? "#4a4e54", { roughness: 0.72, metalness: 0.14 }),
      ];
    }
    case "fence_run":
      return buildFenceParts(w, h, d, obj.colorHex ?? "#cfcbc4", box);
    case "cylinder":
      return [];
    default: {
      const exhaustive: never = obj.geometryType;
      throw new Error(`Unsupported geometryType: ${String(exhaustive)}`);
    }
  }
}

export function buildObjectRenderDescriptor(
  obj: SceneObject,
  ghostMode: ObjectGhostMode = "normal",
  isSelected = false,
): ObjectRenderDescriptor {
  const { width: w, height: h, depth: d } = obj.dimensions;
  const base = {
    objectId: obj.id,
    geometryType: obj.geometryType,
    position: [obj.position.x, obj.position.y, obj.position.z] as const,
    rotationY: normalizeZero(-degToRad(obj.rotationDeg)),
    bounds: { width: w, height: h, depth: d, centerY: h / 2 },
  };
  const mat = (color: string, opts: PartOpts = {}) =>
    resolveMaterial(color, opts, obj.castsShadow, ghostMode, isSelected);
  const box: BoxFn = (key, position, args, color, opts) => ({
    key, kind: "box", position, args, ...mat(color, opts),
  });

  if (obj.geometryType === "cylinder") {
    const scale: readonly [number, number, number] | undefined = Math.abs(w - d) > 1e-6 ? [1, 1, d / w] : undefined;
    return {
      ...base,
      parts: [{
        key: "cylinder", kind: "cylinder", position: [0, h / 2, 0], args: [w / 2, w / 2, h],
        ...(scale ? { scale } : {}), ...mat(obj.colorHex ?? "#9ca3af", { roughness: 0.72, metalness: 0.06 }),
      }],
    };
  }
  if (obj.geometryType === "extruded_polygon" && obj.polygon2D && obj.polygon2D.length >= 3) {
    return { ...base, parts: [], extrudePolygon: { pointsXZ: obj.polygon2D, height: h, ...mat(obj.colorHex ?? "#c9b79c") } };
  }
  return { ...base, parts: buildTypedParts(obj, box) };
}

export function computeSceneBounds(
  model: SceneFloorModel,
  extraObjects: readonly SceneObject[] = [],
): SceneBoundsSummary {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let maxHeight = model.floor.ceilingHeight;

  const include = (x: number, z: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  for (const room of model.rooms) for (const pt of room.boundary) include(pt.x, pt.z);
  for (const wall of model.walls) {
    include(wall.startPoint.x, wall.startPoint.z);
    include(wall.endPoint.x, wall.endPoint.z);
    if (wall.height > maxHeight) maxHeight = wall.height;
  }
  for (const obj of [...model.objects, ...extraObjects]) {
    const halfSpan = Math.hypot(obj.dimensions.width, obj.dimensions.depth) / 2;
    include(obj.position.x - halfSpan, obj.position.z - halfSpan);
    include(obj.position.x + halfSpan, obj.position.z + halfSpan);
    const topY = obj.position.y - model.floor.elevation + obj.dimensions.height;
    if (topY > maxHeight) maxHeight = topY;
  }

  if (!Number.isFinite(minX)) {
    return {
      centerXZ: { x: 0, z: 0 }, sizeX: 8, sizeZ: 8, maxHeight,
      floorElevation: model.floor.elevation, suggestedDistance: 12, gridSize: 16, shadowHalfExtent: 12,
    };
  }
  const sizeX = Math.max(2, maxX - minX);
  const sizeZ = Math.max(2, maxZ - minZ);
  const span = Math.max(sizeX, sizeZ);
  return {
    centerXZ: { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 }, sizeX, sizeZ, maxHeight,
    floorElevation: model.floor.elevation,
    suggestedDistance: clamp(span * 1.35 + maxHeight * 0.8, 7.5, 42),
    gridSize: Math.max(12, Math.ceil(span + 10)),
    shadowHalfExtent: Math.max(10, Math.ceil(span * 0.8 + 4)),
  };
}
