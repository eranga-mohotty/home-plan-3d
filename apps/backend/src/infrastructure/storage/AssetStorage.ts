import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { FloorPlanMimeType } from "@hometwin/shared-schemas";

export const MAX_FLOOR_PLAN_BYTES = 25 * 1024 * 1024;

const DEFAULT_ROOT_DIR = path.resolve(process.cwd(), "data");
const SAFE_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const STORAGE_KEY_REGEX =
  /^projects\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/assets\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.(png|jpg)$/;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;
const MAX_PNG_DIMENSION = 0x7fffffff;

type DetectedFormat = "png" | "jpeg" | "pdf";

const MIME_TO_FORMAT: Readonly<Record<string, DetectedFormat>> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "application/pdf": "pdf",
};

const EXT_TO_FORMAT: Readonly<Record<string, DetectedFormat>> = {
  ".png": "png",
  ".jpg": "jpeg",
  ".jpeg": "jpeg",
  ".pdf": "pdf",
};

export type AssetStorageErrorCode =
  | "ERR_PAYLOAD_TOO_LARGE"
  | "ERR_UNSUPPORTED_FORMAT"
  | "ERR_INVALID_PATH"
  | "ERR_NOT_FOUND";

export class AssetStorageError extends Error {
  readonly code: AssetStorageErrorCode;

  constructor(code: AssetStorageErrorCode, message: string) {
    super(message);
    this.name = "AssetStorageError";
    this.code = code;
  }
}

export interface IPdfRasterizer {
  rasterizeToPng(pdfBytes: Uint8Array): Promise<Buffer>;
}

export interface AssetStorageOptions {
  rootDir?: string;
  maxBytes?: number;
  pdfRasterizer?: IPdfRasterizer;
}

export interface SaveFloorPlanAssetInput {
  projectId: string;
  buffer: Uint8Array;
  declaredMimeType?: string;
  originalFileName?: string;
}

export interface SavedFloorPlanAsset {
  assetId: string;
  storageKey: string;
  mimeType: FloorPlanMimeType;
  byteLength: number;
  widthPx: number | null;
  heightPx: number | null;
}

export interface ReadFloorPlanAssetResult {
  buffer: Buffer;
  mimeType: FloorPlanMimeType;
  byteLength: number;
}

interface ImageDimensions {
  widthPx: number;
  heightPx: number;
}

function matchesSignature(bytes: Buffer, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[i] !== signature[i]) return false;
  }
  return true;
}

function detectFormat(bytes: Buffer): DetectedFormat | null {
  if (matchesSignature(bytes, PNG_SIGNATURE)) return "png";
  if (matchesSignature(bytes, JPEG_SIGNATURE)) return "jpeg";
  if (matchesSignature(bytes, PDF_SIGNATURE)) return "pdf";
  return null;
}

function readPngDimensions(bytes: Buffer): ImageDimensions | null {
  if (bytes.length < 24) return null;
  if (bytes.readUInt32BE(8) !== 13) return null;
  if (bytes.toString("ascii", 12, 16) !== "IHDR") return null;
  const widthPx = bytes.readUInt32BE(16);
  const heightPx = bytes.readUInt32BE(20);
  if (
    widthPx < 1 ||
    heightPx < 1 ||
    widthPx > MAX_PNG_DIMENSION ||
    heightPx > MAX_PNG_DIMENSION
  ) {
    return null;
  }
  return { widthPx, heightPx };
}

function isJpegSofMarker(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  );
}

function readJpegDimensions(bytes: Buffer): ImageDimensions | null {
  let offset = 2;
  while (offset < bytes.length - 1) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    const marker = bytes[offset];
    if (marker === undefined) return null;
    offset += 1;
    if (marker === 0x00 || marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.length) return null;
    const segmentLength = bytes.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return null;
    if (isJpegSofMarker(marker)) {
      if (segmentLength < 7) return null;
      const heightPx = bytes.readUInt16BE(offset + 3);
      const widthPx = bytes.readUInt16BE(offset + 5);
      return widthPx > 0 && heightPx > 0 ? { widthPx, heightPx } : null;
    }
    offset += segmentLength;
  }
  return null;
}

function readImageDimensions(
  bytes: Buffer,
  format: "png" | "jpeg",
): ImageDimensions | null {
  return format === "png" ? readPngDimensions(bytes) : readJpegDimensions(bytes);
}

function validateDeclaredMetadata(
  detected: DetectedFormat,
  declaredMimeType: string | undefined,
  originalFileName: string | undefined,
): void {
  const normalizedMime = declaredMimeType?.split(";")[0]?.trim().toLowerCase();
  if (normalizedMime) {
    const expectedFromMime = MIME_TO_FORMAT[normalizedMime];
    if (expectedFromMime !== detected) {
      throw new AssetStorageError(
        "ERR_UNSUPPORTED_FORMAT",
        `Declared MIME type "${normalizedMime}" does not match detected file format "${detected}"`,
      );
    }
  }

  if (originalFileName !== undefined) {
    const baseName = originalFileName.split(/[/\\]/).pop() ?? "";
    const ext = path.posix.extname(baseName).toLowerCase();
    if (ext.length > 0) {
      const expectedFromExt = EXT_TO_FORMAT[ext];
      if (expectedFromExt !== detected) {
        throw new AssetStorageError(
          "ERR_UNSUPPORTED_FORMAT",
          `File extension "${ext}" does not match detected file format "${detected}"`,
        );
      }
    }
  }
}

function assertSafeProjectId(projectId: string): void {
  if (!SAFE_ID_REGEX.test(projectId)) {
    throw new AssetStorageError(
      "ERR_INVALID_PATH",
      "Invalid projectId for asset storage",
    );
  }
}

function parseSafeStorageKey(storageKey: string): {
  projectId: string;
  assetId: string;
  ext: "png" | "jpg";
  mimeType: FloorPlanMimeType;
} {
  if (storageKey.includes("\0") || storageKey.includes("\\")) {
    throw new AssetStorageError("ERR_INVALID_PATH", "Invalid asset storageKey");
  }
  const match = STORAGE_KEY_REGEX.exec(storageKey);
  const projectId = match?.[1];
  const assetId = match?.[2];
  const ext = match?.[3];
  if (!projectId || !assetId || (ext !== "png" && ext !== "jpg")) {
    throw new AssetStorageError("ERR_INVALID_PATH", "Invalid asset storageKey");
  }
  return {
    projectId,
    assetId,
    ext,
    mimeType: ext === "png" ? "image/png" : "image/jpeg",
  };
}

function isRelativeInsideRoot(rootPath: string, targetPath: string): boolean {
  const relative = path.relative(rootPath, targetPath);
  return (
    relative.length > 0 &&
    !relative.startsWith("..") &&
    !path.isAbsolute(relative)
  );
}

function resolveSafePath(rootDir: string, ...segments: string[]): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);
  if (!isRelativeInsideRoot(resolvedRoot, resolvedTarget)) {
    throw new AssetStorageError(
      "ERR_INVALID_PATH",
      "Resolved asset path escapes the storage root directory",
    );
  }
  return resolvedTarget;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function toBufferView(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export class AssetStorage {
  private readonly rootDir: string;
  private readonly maxBytes: number;
  private readonly pdfRasterizer: IPdfRasterizer | undefined;

  constructor(options: AssetStorageOptions = {}) {
    this.rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT_DIR);
    const maxBytes = options.maxBytes ?? MAX_FLOOR_PLAN_BYTES;
    if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
      throw new RangeError("maxBytes must be a positive integer");
    }
    this.maxBytes = maxBytes;
    this.pdfRasterizer = options.pdfRasterizer;
  }

  private assertWithinMaxBytes(byteLength: number): void {
    if (byteLength > this.maxBytes) {
      throw new AssetStorageError(
        "ERR_PAYLOAD_TOO_LARGE",
        `Floor-plan asset exceeds the maximum allowed size of ${this.maxBytes} bytes`,
      );
    }
  }

  private async normalizeUploadBytes(
    input: SaveFloorPlanAssetInput,
  ): Promise<{ bytes: Buffer; format: "png" | "jpeg" }> {
    this.assertWithinMaxBytes(input.buffer.byteLength);
    const rawBytes = toBufferView(input.buffer);
    const detected = detectFormat(rawBytes);
    if (detected === null) {
      throw new AssetStorageError(
        "ERR_UNSUPPORTED_FORMAT",
        "Unsupported floor-plan format; only PNG and JPEG images (or PDF when a local rasterizer is configured) are accepted",
      );
    }

    validateDeclaredMetadata(
      detected,
      input.declaredMimeType,
      input.originalFileName,
    );

    if (detected !== "pdf") {
      return { bytes: rawBytes, format: detected };
    }

    if (!this.pdfRasterizer) {
      throw new AssetStorageError(
        "ERR_UNSUPPORTED_FORMAT",
        "PDF floor-plan upload requires a local PDF rasterizer, which is not installed",
      );
    }

    const rasterized = await this.pdfRasterizer.rasterizeToPng(rawBytes);
    this.assertWithinMaxBytes(rasterized.byteLength);
    if (detectFormat(rasterized) !== "png") {
      throw new AssetStorageError(
        "ERR_UNSUPPORTED_FORMAT",
        "Local PDF rasterizer did not produce a valid PNG image",
      );
    }
    return { bytes: rasterized, format: "png" };
  }

  private async assertSafeExistingFile(filePath: string): Promise<void> {
    const stat = await lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new AssetStorageError(
        "ERR_INVALID_PATH",
        "Asset path must refer to a regular file inside storage root",
      );
    }
    const [realRoot, realTarget] = await Promise.all([
      realpath(this.rootDir),
      realpath(filePath),
    ]);
    if (!isRelativeInsideRoot(realRoot, realTarget)) {
      throw new AssetStorageError(
        "ERR_INVALID_PATH",
        "Asset path escapes the storage root directory",
      );
    }
  }

  async saveFloorPlanAsset(
    input: SaveFloorPlanAssetInput,
  ): Promise<SavedFloorPlanAsset> {
    assertSafeProjectId(input.projectId);
    const { bytes, format } = await this.normalizeUploadBytes(input);
    const dimensions = readImageDimensions(bytes, format);
    const assetId = randomUUID();
    const ext = format === "png" ? "png" : "jpg";
    const mimeType: FloorPlanMimeType =
      format === "png" ? "image/png" : "image/jpeg";
    const storageKey = `projects/${input.projectId}/assets/${assetId}.${ext}`;
    const targetPath = resolveSafePath(
      this.rootDir,
      "projects",
      input.projectId,
      "assets",
      `${assetId}.${ext}`,
    );

    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, bytes, { flag: "wx" });

    return {
      assetId,
      storageKey,
      mimeType,
      byteLength: bytes.byteLength,
      widthPx: dimensions?.widthPx ?? null,
      heightPx: dimensions?.heightPx ?? null,
    };
  }

  async readFloorPlanAsset(
    storageKey: string,
  ): Promise<ReadFloorPlanAssetResult> {
    const parsed = parseSafeStorageKey(storageKey);
    const targetPath = resolveSafePath(
      this.rootDir,
      "projects",
      parsed.projectId,
      "assets",
      `${parsed.assetId}.${parsed.ext}`,
    );

    try {
      await this.assertSafeExistingFile(targetPath);
      const buffer = await readFile(targetPath);
      return {
        buffer,
        mimeType: parsed.mimeType,
        byteLength: buffer.byteLength,
      };
    } catch (error) {
      if (isEnoent(error)) {
        throw new AssetStorageError(
          "ERR_NOT_FOUND",
          "Floor-plan asset was not found",
        );
      }
      throw error;
    }
  }

  async deleteFloorPlanAsset(storageKey: string): Promise<boolean> {
    const parsed = parseSafeStorageKey(storageKey);
    const targetPath = resolveSafePath(
      this.rootDir,
      "projects",
      parsed.projectId,
      "assets",
      `${parsed.assetId}.${parsed.ext}`,
    );

    try {
      await this.assertSafeExistingFile(targetPath);
      await unlink(targetPath);
      return true;
    } catch (error) {
      if (isEnoent(error)) return false;
      throw error;
    }
  }

  async deleteProjectAssets(projectId: string): Promise<void> {
    assertSafeProjectId(projectId);
    const projectDir = resolveSafePath(this.rootDir, "projects", projectId);
    await rm(projectDir, { recursive: true, force: true });
  }
}
