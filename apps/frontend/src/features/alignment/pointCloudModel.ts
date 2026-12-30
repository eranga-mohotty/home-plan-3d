import { degToRad } from "@hometwin/geometry-core";
import type { Point3D } from "@hometwin/shared-schemas";

export const MAX_POINT_CLOUD_BYTES = 20 * 1024 * 1024;
export const MAX_POINT_CLOUD_VERTICES = 200_000;
export const MAX_REFERENCE_PHOTO_BYTES = 25 * 1024 * 1024;

export const ALIGNMENT_NOTICE_TEXT =
  "Reference alignment only — does not modify walls automatically";

export const ALIGNMENT_LIMITS = {
  minScale: 0.01,
  maxScale: 100,
  minOpacity: 0,
  maxOpacity: 1,
  minRotationDeg: -180,
  maxRotationDeg: 180,
} as const;

export type PointCloudFormat = "ply" | "obj";
export type AlignmentReferenceKind = "point_cloud" | "photo";
export type ReferencePhotoFormat = "png" | "jpeg" | "webp";

export type PointCloudErrorCode =
  | "ERR_UNSUPPORTED_FORMAT"
  | "ERR_EMPTY_FILE"
  | "ERR_FILE_TOO_LARGE"
  | "ERR_BINARY_PLY_UNSUPPORTED"
  | "ERR_CORRUPT_HEADER"
  | "ERR_CORRUPT_FILE"
  | "ERR_MISSING_VERTEX_PROPERTIES"
  | "ERR_INVALID_PLY_PROPERTY"
  | "ERR_TOO_MANY_VERTICES"
  | "ERR_EMPTY_POINT_CLOUD"
  | "ERR_TRUNCATED_FILE"
  | "ERR_INVALID_VERTEX_DATA";

export interface PointCloudBounds {
  min: Point3D;
  max: Point3D;
  size: Point3D;
}

export interface ParsedPointCloud {
  points: Float32Array;
  pointCount: number;
  bounds: PointCloudBounds;
  format: PointCloudFormat;
  warnings: string[];
}

export interface AlignmentTransform {
  offset: Point3D;
  rotationDeg: number;
  scale: number;
  opacity: number;
  visible: boolean;
}

export interface AlignmentTransformState extends AlignmentTransform {
  readonly verifiedByUser: false;
}

export interface PointCloudParseOptions {
  maxBytes?: number;
  maxVertices?: number;
}

export type PointCloudParseResult =
  | { ok: true; cloud: ParsedPointCloud }
  | { ok: false; code: PointCloudErrorCode; error: string };

export type ReferencePhotoValidationResult =
  | { ok: true; format: ReferencePhotoFormat; sizeBytes: number }
  | { ok: false; error: string };

export interface AlignmentFileLike {
  readonly name: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

const PLY_SCALAR_TYPES = new Set([
  "char",
  "uchar",
  "short",
  "ushort",
  "int",
  "uint",
  "float",
  "double",
  "int8",
  "uint8",
  "int16",
  "uint16",
  "int32",
  "uint32",
  "float32",
  "float64",
]);

function fail(code: PointCloudErrorCode, error: string): PointCloudParseResult {
  return { ok: false, code, error };
}

async function readFileArrayBuffer(file: AlignmentFileLike): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === "function") {
    return file.arrayBuffer();
  }
  if (typeof Blob !== "undefined" && file instanceof Blob && typeof FileReader !== "undefined") {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          resolve(reader.result);
        } else {
          reject(new Error("FileReader did not return an ArrayBuffer."));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error("Failed to read file."));
      reader.readAsArrayBuffer(file);
    });
  }
  throw new Error("File object does not support reading binary contents.");
}

export function createDefaultAlignmentTransform(): AlignmentTransformState {
  return {
    offset: { x: 0, y: 0, z: 0 },
    rotationDeg: 0,
    scale: 1,
    opacity: 0.65,
    visible: true,
    verifiedByUser: false,
  };
}

export function clampAlignmentOpacity(value: number): number {
  if (!Number.isFinite(value)) return ALIGNMENT_LIMITS.maxOpacity;
  return Math.min(ALIGNMENT_LIMITS.maxOpacity, Math.max(ALIGNMENT_LIMITS.minOpacity, value));
}

export function clampAlignmentScale(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.min(ALIGNMENT_LIMITS.maxScale, Math.max(ALIGNMENT_LIMITS.minScale, value));
}

export function normalizeAlignmentRotationDeg(value: number): number {
  if (!Number.isFinite(value)) return 0;
  let wrapped = ((value + 180) % 360 + 360) % 360 - 180;
  if (wrapped === -180 && value > 0) wrapped = 180;
  return wrapped;
}

export function alignmentRotationToRad(rotationDeg: number): number {
  return -degToRad(rotationDeg);
}

/**
 * Updates alignment overlay transform fields while explicitly keeping `verifiedByUser: false`
 * so reference data never triggers automatic mutations to structural project geometry.
 */
export function updateAlignmentTransform(
  current: AlignmentTransformState,
  patch: Partial<AlignmentTransform>,
): AlignmentTransformState {
  return {
    offset: patch.offset
      ? {
          x: Number.isFinite(patch.offset.x) ? patch.offset.x : current.offset.x,
          y: Number.isFinite(patch.offset.y) ? patch.offset.y : current.offset.y,
          z: Number.isFinite(patch.offset.z) ? patch.offset.z : current.offset.z,
        }
      : current.offset,
    rotationDeg:
      patch.rotationDeg !== undefined
        ? normalizeAlignmentRotationDeg(patch.rotationDeg)
        : current.rotationDeg,
    scale: patch.scale !== undefined ? clampAlignmentScale(patch.scale) : current.scale,
    opacity: patch.opacity !== undefined ? clampAlignmentOpacity(patch.opacity) : current.opacity,
    visible: patch.visible !== undefined ? patch.visible : current.visible,
    verifiedByUser: false,
  };
}

export function formatOpacityPercent(opacity: number): string {
  return `${Math.round(clampAlignmentOpacity(opacity) * 100)}%`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatBoundsSize(size: Point3D): string {
  return `${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)} m`;
}

export function parseNumericInput(raw: string, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function finalizePointCloud(
  coords: number[],
  format: PointCloudFormat,
  warnings: string[],
): PointCloudParseResult {
  const pointCount = coords.length / 3;
  if (pointCount === 0) {
    return fail("ERR_EMPTY_POINT_CLOUD", "No valid 3D vertex coordinates were found.");
  }

  const points = Float32Array.from(coords);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < points.length; i += 3) {
    const x = points[i] ?? 0;
    const y = points[i + 1] ?? 0;
    const z = points[i + 2] ?? 0;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  return {
    ok: true,
    cloud: {
      points,
      pointCount,
      bounds: {
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
        size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
      },
      format,
      warnings,
    },
  };
}

interface PlyHeaderElement {
  name: string;
  count: number;
  properties: string[];
  hasListProperty: boolean;
}

/**
 * Parses an ASCII `.ply` point cloud into a packed XYZ `Float32Array` ready for Three.js `<points>`.
 */
export function parseAsciiPly(
  text: string,
  maxVertices = MAX_POINT_CLOUD_VERTICES,
): PointCloudParseResult {
  if (text.includes("\0")) {
    return fail("ERR_CORRUPT_FILE", "PLY input contains null bytes and appears binary or corrupt.");
  }

  const lines = text.split(/\r\n|\n|\r/);
  if (lines[0]?.trim() !== "ply") {
    return fail("ERR_CORRUPT_HEADER", 'Invalid PLY header: first line must be "ply".');
  }

  let headerEnd = -1;
  let sawFormat = false;
  const elements: PlyHeaderElement[] = [];
  const warnings: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (line.length === 0 || line.startsWith("comment ") || line.startsWith("obj_info ")) {
      continue;
    }
    if (line === "end_header") {
      headerEnd = i;
      break;
    }

    const tokens = line.split(/\s+/);
    const keyword = tokens[0];
    if (keyword === "format") {
      const encoding = tokens[1];
      if (encoding === "binary_little_endian" || encoding === "binary_big_endian") {
        return fail(
          "ERR_BINARY_PLY_UNSUPPORTED",
          `Binary PLY format (${encoding}) is unsupported; export the scan as ASCII PLY.`,
        );
      }
      if (encoding !== "ascii" || tokens[2] !== "1.0") {
        return fail("ERR_CORRUPT_HEADER", `Unsupported PLY format declaration: "${line}".`);
      }
      sawFormat = true;
    } else if (keyword === "element") {
      const name = tokens[1];
      const count = Number(tokens[2]);
      if (!name || !Number.isInteger(count) || count < 0) {
        return fail("ERR_CORRUPT_HEADER", `Invalid PLY element declaration: "${line}".`);
      }
      elements.push({ name, count, properties: [], hasListProperty: false });
    } else if (keyword === "property") {
      const current = elements[elements.length - 1];
      if (!current) {
        return fail("ERR_CORRUPT_HEADER", "PLY property declared before any element.");
      }
      if (tokens[1] === "list") {
        current.hasListProperty = true;
      } else {
        const type = tokens[1];
        const propName = tokens[2];
        if (!type || !propName || !PLY_SCALAR_TYPES.has(type)) {
          return fail("ERR_INVALID_PLY_PROPERTY", `Unsupported PLY property declaration: "${line}".`);
        }
        current.properties.push(propName);
      }
    }
  }

  if (!sawFormat || headerEnd < 0) {
    return fail("ERR_CORRUPT_HEADER", 'PLY header must include "format ascii 1.0" and "end_header".');
  }

  const vertexElement = elements.find((el) => el.name === "vertex");
  if (!vertexElement) {
    return fail("ERR_MISSING_VERTEX_PROPERTIES", 'PLY header is missing an "element vertex" block.');
  }
  if (vertexElement.count === 0) {
    return fail("ERR_EMPTY_POINT_CLOUD", "PLY declares 0 vertices.");
  }
  if (vertexElement.count > maxVertices) {
    return fail(
      "ERR_TOO_MANY_VERTICES",
      `PLY declares ${vertexElement.count.toLocaleString()} vertices, exceeding the ${maxVertices.toLocaleString()} vertex cap.`,
    );
  }
  if (vertexElement.hasListProperty) {
    return fail("ERR_INVALID_PLY_PROPERTY", "PLY vertex element cannot contain list properties.");
  }

  const xIdx = vertexElement.properties.indexOf("x");
  const yIdx = vertexElement.properties.indexOf("y");
  const zIdx = vertexElement.properties.indexOf("z");
  if (xIdx < 0 || yIdx < 0 || zIdx < 0) {
    return fail(
      "ERR_MISSING_VERTEX_PROPERTIES",
      "PLY vertex element must define numeric x, y, and z properties.",
    );
  }

  const otherElements = elements.filter((el) => el.name !== "vertex" && el.count > 0);
  if (otherElements.length > 0) {
    const names = otherElements.map((el) => `${el.name} (${el.count})`).join(", ");
    warnings.push(`Ignored non-vertex PLY elements: ${names}.`);
  }

  const minCols = Math.max(xIdx, yIdx, zIdx) + 1;
  let dataCursor = headerEnd + 1;
  const skipDataLines = (count: number): boolean => {
    let skipped = 0;
    while (skipped < count && dataCursor < lines.length) {
      const row = (lines[dataCursor] ?? "").trim();
      dataCursor += 1;
      if (row.length > 0) skipped += 1;
    }
    return skipped === count;
  };

  for (const el of elements) {
    if (el.name === "vertex") break;
    if (!skipDataLines(el.count)) {
      return fail("ERR_TRUNCATED_FILE", `PLY file ended early inside element "${el.name}".`);
    }
  }

  const coords: number[] = [];
  let readCount = 0;
  while (readCount < vertexElement.count && dataCursor < lines.length) {
    const row = (lines[dataCursor] ?? "").trim();
    dataCursor += 1;
    if (row.length === 0) continue;

    const parts = row.split(/\s+/);
    if (parts.length < minCols) {
      return fail(
        "ERR_INVALID_VERTEX_DATA",
        `Vertex row ${readCount + 1} has ${parts.length} columns; expected at least ${minCols}.`,
      );
    }
    const x = Number(parts[xIdx]);
    const y = Number(parts[yIdx]);
    const z = Number(parts[zIdx]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return fail(
        "ERR_INVALID_VERTEX_DATA",
        `Vertex row ${readCount + 1} contains non-finite coordinates.`,
      );
    }
    coords.push(x, y, z);
    readCount += 1;
  }

  if (readCount < vertexElement.count) {
    return fail(
      "ERR_TRUNCATED_FILE",
      `PLY ended after ${readCount} vertices; header declared ${vertexElement.count}.`,
    );
  }

  return finalizePointCloud(coords, "ply", warnings);
}

/**
 * Parses vertex (`v x y z`) lines from an ASCII `.obj` file into a packed XYZ `Float32Array`.
 */
export function parseAsciiObj(
  text: string,
  maxVertices = MAX_POINT_CLOUD_VERTICES,
): PointCloudParseResult {
  if (text.includes("\0")) {
    return fail("ERR_CORRUPT_FILE", "OBJ input contains null bytes and appears binary or corrupt.");
  }

  const lines = text.split(/\r\n|\n|\r/);
  const coords: number[] = [];
  let ignoredFaces = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (line.length === 0 || line.startsWith("#")) continue;

    if (line.startsWith("f ") || line.startsWith("f\t")) {
      ignoredFaces += 1;
      continue;
    }
    if (!line.startsWith("v ") && !line.startsWith("v\t")) {
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length < 4) {
      return fail(
        "ERR_INVALID_VERTEX_DATA",
        `OBJ vertex on line ${i + 1} must specify at least x, y, and z values.`,
      );
    }
    const x = Number(parts[1]);
    const y = Number(parts[2]);
    const z = Number(parts[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return fail(
        "ERR_INVALID_VERTEX_DATA",
        `OBJ vertex on line ${i + 1} contains non-finite coordinates.`,
      );
    }
    if (coords.length / 3 >= maxVertices) {
      return fail(
        "ERR_TOO_MANY_VERTICES",
        `OBJ exceeds the ${maxVertices.toLocaleString()} vertex cap.`,
      );
    }
    coords.push(x, y, z);
  }

  const warnings =
    ignoredFaces > 0
      ? [`Ignored ${ignoredFaces.toLocaleString()} OBJ face definition(s); vertices only.`]
      : [];
  return finalizePointCloud(coords, "obj", warnings);
}

/**
 * Validates and parses a local `.ply` or `.obj` point-cloud file strictly client-side.
 */
export async function parsePointCloudFile(
  file: AlignmentFileLike,
  options: PointCloudParseOptions = {},
): Promise<PointCloudParseResult> {
  const maxBytes = options.maxBytes ?? MAX_POINT_CLOUD_BYTES;
  const maxVertices = options.maxVertices ?? MAX_POINT_CLOUD_VERTICES;
  const lower = file.name.trim().toLowerCase();
  const format: PointCloudFormat | null = lower.endsWith(".ply")
    ? "ply"
    : lower.endsWith(".obj")
      ? "obj"
      : null;

  if (format === null) {
    return fail("ERR_UNSUPPORTED_FORMAT", "Only ASCII .ply and .obj point-cloud files are supported.");
  }
  if (file.size <= 0) {
    return fail("ERR_EMPTY_FILE", "The selected point-cloud file is empty.");
  }
  if (file.size > maxBytes) {
    const capMb = Math.round(maxBytes / (1024 * 1024));
    return fail("ERR_FILE_TOO_LARGE", `Point-cloud file exceeds the ${capMb} MB size limit.`);
  }

  const buffer = await readFileArrayBuffer(file);
  if (buffer.byteLength === 0) {
    return fail("ERR_EMPTY_FILE", "The selected point-cloud file is empty.");
  }
  if (buffer.byteLength > maxBytes) {
    const capMb = Math.round(maxBytes / (1024 * 1024));
    return fail("ERR_FILE_TOO_LARGE", `Point-cloud file exceeds the ${capMb} MB size limit.`);
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return fail(
      format === "ply" ? "ERR_BINARY_PLY_UNSUPPORTED" : "ERR_CORRUPT_FILE",
      "File is not valid UTF-8 ASCII text. Binary point-cloud formats are not supported.",
    );
  }

  return format === "ply" ? parseAsciiPly(text, maxVertices) : parseAsciiObj(text, maxVertices);
}

function detectImageFormatFromMagic(bytes: Uint8Array): ReferencePhotoFormat | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

/**
 * Validates a local reference photo (PNG/JPEG/WebP) via magic bytes and size cap.
 */
export async function validateReferencePhotoFile(
  file: AlignmentFileLike,
  maxBytes = MAX_REFERENCE_PHOTO_BYTES,
): Promise<ReferencePhotoValidationResult> {
  const lower = file.name.trim().toLowerCase();
  const extFormat: ReferencePhotoFormat | null = lower.endsWith(".png")
    ? "png"
    : lower.endsWith(".jpg") || lower.endsWith(".jpeg")
      ? "jpeg"
      : lower.endsWith(".webp")
        ? "webp"
        : null;

  if (extFormat === null) {
    return { ok: false, error: "Only PNG, JPEG, and WebP reference photos are supported." };
  }
  if (file.size <= 0) {
    return { ok: false, error: "The selected reference photo is empty." };
  }
  if (file.size > maxBytes) {
    const capMb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `Reference photo exceeds the ${capMb} MB size limit.` };
  }

  const buffer = await readFileArrayBuffer(file);
  if (buffer.byteLength === 0) {
    return { ok: false, error: "The selected reference photo is empty." };
  }
  if (buffer.byteLength > maxBytes) {
    const capMb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `Reference photo exceeds the ${capMb} MB size limit.` };
  }
  const detected = detectImageFormatFromMagic(new Uint8Array(buffer));
  if (detected === null) {
    return { ok: false, error: "File header does not match a valid PNG, JPEG, or WebP image." };
  }
  if (detected !== extFormat) {
    return {
      ok: false,
      error: `File extension (.${extFormat}) does not match detected image signature (${detected.toUpperCase()}).`,
    };
  }
  return { ok: true, format: detected, sizeBytes: buffer.byteLength };
}
