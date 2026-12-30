import { EPSILON } from "@hometwin/geometry-core";
import type { Dimensions3D, Point3D } from "@hometwin/shared-schemas";
import { Box3, Group, Material, Mesh, type Object3D, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export const MAX_GLTF_FILE_BYTES = 25 * 1024 * 1024;
export const GLB_MAGIC_BYTES = 0x46546c67; // ASCII "glTF" in little-endian uint32
export const GLB_VERSION_2 = 2;
export const GLB_HEADER_BYTE_LENGTH = 12;
export const GLB_CHUNK_HEADER_BYTE_LENGTH = 8;
export const GLB_JSON_CHUNK_TYPE = 0x4e4f534a; // ASCII "JSON" in little-endian uint32

export type GltfFormat = "glb" | "gltf";

export type GltfValidationErrorCode =
  | "ERR_UNSUPPORTED_FORMAT"
  | "ERR_EMPTY_FILE"
  | "ERR_FILE_TOO_LARGE"
  | "ERR_INVALID_GLB_HEADER"
  | "ERR_UNSUPPORTED_GLTF_VERSION"
  | "ERR_INVALID_GLTF_JSON"
  | "ERR_REMOTE_URI_DISALLOWED";

export interface GltfBounds3D {
  min: Point3D;
  max: Point3D;
}

export interface GltfFitTransform {
  scale: Point3D;
  position: Point3D;
  sourceSize: Dimensions3D;
  targetDimensions: Dimensions3D;
}

export type GltfValidationResult =
  | {
      ok: true;
      format: GltfFormat;
      sizeBytes: number;
      assetVersion: string;
    }
  | {
      ok: false;
      code: GltfValidationErrorCode;
      error: string;
    };

export interface GltfFileLike {
  readonly name: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface LoadedGlbModel {
  group: Group;
  transform: GltfFitTransform;
  assetVersion: string;
  dispose: () => void;
}

export class GltfAssetError extends Error {
  readonly code: GltfValidationErrorCode | "ERR_INVALID_BOUNDS" | "ERR_GLTF_PARSE_FAILED";

  constructor(
    code: GltfValidationErrorCode | "ERR_INVALID_BOUNDS" | "ERR_GLTF_PARSE_FAILED",
    message: string,
  ) {
    super(message);
    this.name = "GltfAssetError";
    this.code = code;
  }
}

function isFinitePoint3D(point: Point3D): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

function isPositiveFiniteDimensions(dims: Dimensions3D): boolean {
  return (
    Number.isFinite(dims.width) &&
    dims.width > EPSILON &&
    Number.isFinite(dims.height) &&
    dims.height > EPSILON &&
    Number.isFinite(dims.depth) &&
    dims.depth > EPSILON
  );
}

/**
 * Computes non-uniform scale and translation so a loaded glTF/GLB bounding box fits
 * strictly inside `targetDimensions` (meters) with bottom-center anchored at `{ 0, 0, 0 }`.
 * Domain dimensions remain the single source of truth for measurements and collisions.
 */
export function computeGltfFitTransform(
  sourceBounds: GltfBounds3D,
  targetDimensions: Dimensions3D,
): GltfFitTransform {
  if (!isFinitePoint3D(sourceBounds.min) || !isFinitePoint3D(sourceBounds.max)) {
    throw new GltfAssetError("ERR_INVALID_BOUNDS", "Source glTF bounds must contain finite numbers.");
  }
  if (!isPositiveFiniteDimensions(targetDimensions)) {
    throw new GltfAssetError(
      "ERR_INVALID_BOUNDS",
      "Target SceneObject dimensions must be finite and greater than epsilon.",
    );
  }

  const sourceWidth = sourceBounds.max.x - sourceBounds.min.x;
  const sourceHeight = sourceBounds.max.y - sourceBounds.min.y;
  const sourceDepth = sourceBounds.max.z - sourceBounds.min.z;

  if (sourceWidth <= EPSILON || sourceHeight <= EPSILON || sourceDepth <= EPSILON) {
    throw new GltfAssetError(
      "ERR_INVALID_BOUNDS",
      "Source glTF bounding box is degenerate or inverted (zero or negative extent).",
    );
  }

  const scaleX = targetDimensions.width / sourceWidth;
  const scaleY = targetDimensions.height / sourceHeight;
  const scaleZ = targetDimensions.depth / sourceDepth;

  const centerX = (sourceBounds.min.x + sourceBounds.max.x) / 2;
  const centerZ = (sourceBounds.min.z + sourceBounds.max.z) / 2;

  return {
    scale: { x: scaleX, y: scaleY, z: scaleZ },
    position: {
      x: -centerX * scaleX,
      y: -sourceBounds.min.y * scaleY,
      z: -centerZ * scaleZ,
    },
    sourceSize: {
      width: sourceWidth,
      height: sourceHeight,
      depth: sourceDepth,
    },
    targetDimensions: {
      width: targetDimensions.width,
      height: targetDimensions.height,
      depth: targetDimensions.depth,
    },
  };
}

function getGltfExtension(fileName: string): GltfFormat | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".glb")) return "glb";
  if (lower.endsWith(".gltf")) return "gltf";
  return null;
}

function validateGlbBuffer(buffer: ArrayBuffer): GltfValidationResult {
  if (buffer.byteLength < GLB_HEADER_BYTE_LENGTH) {
    return {
      ok: false,
      code: "ERR_INVALID_GLB_HEADER",
      error: "GLB file is truncated: expected at least a 12-byte header.",
    };
  }

  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC_BYTES) {
    return {
      ok: false,
      code: "ERR_INVALID_GLB_HEADER",
      error: 'Invalid GLB magic bytes: expected ASCII "glTF" (0x46546C67).',
    };
  }

  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION_2) {
    return {
      ok: false,
      code: "ERR_UNSUPPORTED_GLTF_VERSION",
      error: `Unsupported GLB version ${version}; only glTF 2.0 is supported.`,
    };
  }

  const declaredLength = view.getUint32(8, true);
  if (declaredLength < GLB_HEADER_BYTE_LENGTH || declaredLength !== buffer.byteLength) {
    return {
      ok: false,
      code: "ERR_INVALID_GLB_HEADER",
      error: `GLB header length (${declaredLength} bytes) does not match file size (${buffer.byteLength} bytes).`,
    };
  }

  if (buffer.byteLength > GLB_HEADER_BYTE_LENGTH) {
    if (buffer.byteLength < GLB_HEADER_BYTE_LENGTH + GLB_CHUNK_HEADER_BYTE_LENGTH) {
      return {
        ok: false,
        code: "ERR_INVALID_GLB_HEADER",
        error: "GLB file is truncated inside the first chunk header.",
      };
    }
    const chunkLength = view.getUint32(12, true);
    const chunkType = view.getUint32(16, true);
    if (chunkType !== GLB_JSON_CHUNK_TYPE) {
      return {
        ok: false,
        code: "ERR_INVALID_GLB_HEADER",
        error: "First GLB chunk must be a JSON chunk (0x4E4F534A).",
      };
    }
    if (GLB_HEADER_BYTE_LENGTH + GLB_CHUNK_HEADER_BYTE_LENGTH + chunkLength > buffer.byteLength) {
      return {
        ok: false,
        code: "ERR_INVALID_GLB_HEADER",
        error: "First GLB JSON chunk length exceeds total file size.",
      };
    }
  }

  return { ok: true, format: "glb", sizeBytes: buffer.byteLength, assetVersion: "2.0" };
}

function hasRemoteUri(entries: unknown): boolean {
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => {
    if (typeof entry !== "object" || entry === null) return false;
    const uri = (entry as Record<string, unknown>).uri;
    if (typeof uri !== "string") return false;
    return /^https?:\/\//i.test(uri.trim());
  });
}

function validateGltfJsonBuffer(buffer: ArrayBuffer): GltfValidationResult {
  let parsed: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      code: "ERR_INVALID_GLTF_JSON",
      error: "File is not valid UTF-8 JSON for a .gltf asset.",
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      code: "ERR_INVALID_GLTF_JSON",
      error: "glTF JSON root must be an object.",
    };
  }

  const root = parsed as Record<string, unknown>;
  const asset = root.asset;
  if (typeof asset !== "object" || asset === null || Array.isArray(asset)) {
    return {
      ok: false,
      code: "ERR_UNSUPPORTED_GLTF_VERSION",
      error: "glTF JSON is missing required asset metadata object.",
    };
  }

  const version = (asset as Record<string, unknown>).version;
  if (typeof version !== "string" || !/^2(?:\.\d+)?$/.test(version.trim())) {
    return {
      ok: false,
      code: "ERR_UNSUPPORTED_GLTF_VERSION",
      error: "glTF asset.version must be a glTF 2.x string (for example, \"2.0\").",
    };
  }

  if (hasRemoteUri(root.buffers) || hasRemoteUri(root.images)) {
    return {
      ok: false,
      code: "ERR_REMOTE_URI_DISALLOWED",
      error: "Remote HTTP(S) URIs are disallowed in local-first mode; use embedded GLB or data URIs.",
    };
  }

  return { ok: true, format: "gltf", sizeBytes: buffer.byteLength, assetVersion: version.trim() };
}

/**
 * Validates a local `.glb` or `.gltf` file without sending bytes over the network.
 */
export async function validateGltfFile(
  file: GltfFileLike,
  maxBytes = MAX_GLTF_FILE_BYTES,
): Promise<GltfValidationResult> {
  const format = getGltfExtension(file.name);
  if (format === null) {
    return {
      ok: false,
      code: "ERR_UNSUPPORTED_FORMAT",
      error: "Only .glb and .gltf files are supported.",
    };
  }
  if (file.size <= 0) {
    return { ok: false, code: "ERR_EMPTY_FILE", error: "The selected glTF file is empty." };
  }
  if (file.size > maxBytes) {
    const capMb = Math.round(maxBytes / (1024 * 1024));
    return {
      ok: false,
      code: "ERR_FILE_TOO_LARGE",
      error: `glTF file exceeds the ${capMb} MB size limit.`,
    };
  }

  const buffer = await file.arrayBuffer();
  if (buffer.byteLength === 0) {
    return { ok: false, code: "ERR_EMPTY_FILE", error: "The selected glTF file is empty." };
  }
  if (buffer.byteLength > maxBytes) {
    const capMb = Math.round(maxBytes / (1024 * 1024));
    return {
      ok: false,
      code: "ERR_FILE_TOO_LARGE",
      error: `glTF file exceeds the ${capMb} MB size limit.`,
    };
  }

  return format === "glb" ? validateGlbBuffer(buffer) : validateGltfJsonBuffer(buffer);
}

function disposeObjectTree(root: Object3D): void {
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    node.geometry.dispose();
    const materials: readonly Material[] = Array.isArray(node.material)
      ? node.material
      : [node.material];
    for (const mat of materials) {
      for (const value of Object.values(mat)) {
        if (value instanceof Texture) {
          value.dispose();
        }
      }
      mat.dispose();
    }
  });
}

/**
 * Loads a validated local `.glb`/`.gltf` file via Three.js `GLTFLoader.parse` (zero network fetches)
 * and scales it strictly to `targetDimensions` with bottom-center alignment at `{ 0, 0, 0 }`.
 */
export async function loadGlbModel(
  file: GltfFileLike,
  targetDimensions: Dimensions3D,
  maxBytes = MAX_GLTF_FILE_BYTES,
): Promise<LoadedGlbModel> {
  const validation = await validateGltfFile(file, maxBytes);
  if (!validation.ok) {
    throw new GltfAssetError(validation.code, validation.error);
  }

  const buffer = await file.arrayBuffer();
  const loader = new GLTFLoader();
  const gltf = await new Promise<Awaited<ReturnType<GLTFLoader["parseAsync"]>>>(
    (resolve, reject) => {
      loader.parse(
        buffer,
        "",
        (parsed) => resolve(parsed),
        (err) => reject(err),
      );
    },
  ).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new GltfAssetError("ERR_GLTF_PARSE_FAILED", `Failed to parse glTF asset: ${detail}`);
  });

  gltf.scene.updateMatrixWorld(true);
  const rawBounds = new Box3().setFromObject(gltf.scene);
  const min = new Vector3();
  const max = new Vector3();
  if (rawBounds.isEmpty()) {
    disposeObjectTree(gltf.scene);
    throw new GltfAssetError("ERR_INVALID_BOUNDS", "Loaded glTF scene contains no measurable mesh bounds.");
  }
  min.copy(rawBounds.min);
  max.copy(rawBounds.max);

  let transform: GltfFitTransform;
  try {
    transform = computeGltfFitTransform(
      {
        min: { x: min.x, y: min.y, z: min.z },
        max: { x: max.x, y: max.y, z: max.z },
      },
      targetDimensions,
    );
  } catch (error) {
    disposeObjectTree(gltf.scene);
    throw error;
  }

  const fitGroup = new Group();
  fitGroup.name = "gltf-fit-root";
  fitGroup.add(gltf.scene);
  fitGroup.scale.set(transform.scale.x, transform.scale.y, transform.scale.z);
  fitGroup.position.set(transform.position.x, transform.position.y, transform.position.z);
  fitGroup.updateMatrixWorld(true);

  return {
    group: fitGroup,
    transform,
    assetVersion: validation.assetVersion,
    dispose: () => disposeObjectTree(fitGroup),
  };
}
