import { mkdtempSync, rmSync } from "node:fs";
import { symlink, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FloorPlanReferenceSchema } from "@hometwin/shared-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AssetStorage,
  AssetStorageError,
  MAX_FLOOR_PLAN_BYTES,
  type IPdfRasterizer,
} from "./index.js";

function makePngBuffer(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLength = Buffer.alloc(4);
  ihdrLength.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from("IHDR", "ascii");
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const ihdrCrc = Buffer.alloc(4);
  const iend = Buffer.from([
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  return Buffer.concat([sig, ihdrLength, ihdrType, ihdrData, ihdrCrc, iend]);
}

function makeJpegBuffer(width: number, height: number): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00,
    0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  ]);
  const sof0 = Buffer.alloc(13);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(11, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 1; // 1 component
  sof0[10] = 1;
  sof0[11] = 0x11;
  sof0[12] = 0;
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([soi, app0, sof0, eoi]);
}

function makePdfBuffer(): Buffer {
  return Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "ascii");
}

async function expectStorageError(
  promise: Promise<unknown>,
  code: AssetStorageError["code"],
): Promise<AssetStorageError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AssetStorageError);
    expect((error as AssetStorageError).code).toBe(code);
    return error as AssetStorageError;
  }
  throw new Error(`Expected AssetStorageError(${code}) but promise resolved`);
}

describe("AssetStorage", () => {
  let tempDir: string;
  let storage: AssetStorage;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "hometwin-asset-storage-"));
    storage = new AssetStorage({ rootDir: tempDir });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("saves and reads back a valid PNG with extracted dimensions and schema-valid storageKey", async () => {
    const png = makePngBuffer(1280, 720);
    const saved = await storage.saveFloorPlanAsset({
      projectId: "proj-test-01",
      buffer: png,
      declaredMimeType: "image/png",
      originalFileName: "../../ignored-user-name.png",
    });

    expect(saved.mimeType).toBe("image/png");
    expect(saved.widthPx).toBe(1280);
    expect(saved.heightPx).toBe(720);
    expect(saved.byteLength).toBe(png.byteLength);
    expect(saved.storageKey).toBe(
      `projects/proj-test-01/assets/${saved.assetId}.png`,
    );
    expect(saved.storageKey).not.toContain("ignored-user-name");

    const refCheck = FloorPlanReferenceSchema.safeParse({
      id: "plan-1",
      floorId: "floor-0",
      fileName: "floor.png",
      mimeType: saved.mimeType,
      widthPx: saved.widthPx,
      heightPx: saved.heightPx,
      storageKey: saved.storageKey,
      opacity: 0.7,
      locked: false,
      calibration: null,
    });
    expect(refCheck.success).toBe(true);

    const loaded = await storage.readFloorPlanAsset(saved.storageKey);
    expect(loaded.mimeType).toBe("image/png");
    expect(loaded.byteLength).toBe(png.byteLength);
    expect(loaded.buffer.equals(png)).toBe(true);
  });

  it("saves and reads back a valid JPEG with extracted SOF dimensions", async () => {
    const jpeg = makeJpegBuffer(800, 600);
    const saved = await storage.saveFloorPlanAsset({
      projectId: "proj_jpeg_01",
      buffer: jpeg,
      declaredMimeType: "image/jpeg; charset=binary",
      originalFileName: "ground-floor.JPG",
    });

    expect(saved.mimeType).toBe("image/jpeg");
    expect(saved.widthPx).toBe(800);
    expect(saved.heightPx).toBe(600);
    expect(saved.storageKey).toBe(
      `projects/proj_jpeg_01/assets/${saved.assetId}.jpg`,
    );

    const loaded = await storage.readFloorPlanAsset(saved.storageKey);
    expect(loaded.mimeType).toBe("image/jpeg");
    expect(loaded.buffer.equals(jpeg)).toBe(true);
  });

  it("returns null dimensions for minimal JPEG without SOF marker", async () => {
    const headerOnly = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]);
    const saved = await storage.saveFloorPlanAsset({
      projectId: "proj-min-jpg",
      buffer: headerOnly,
    });

    expect(saved.mimeType).toBe("image/jpeg");
    expect(saved.widthPx).toBeNull();
    expect(saved.heightPx).toBeNull();
  });

  it("rejects spoofed MIME types, mismatched signatures, and unsupported extensions", async () => {
    const png = makePngBuffer(64, 64);
    const jpeg = makeJpegBuffer(64, 64);
    const spoofedCases = [
      {
        label: "HTML labeled image/png",
        buffer: Buffer.from("<html><body>hi</body></html>", "utf8"),
        declaredMimeType: "image/png",
        originalFileName: "plan.png",
      },
      {
        label: "GIF labeled image/png",
        buffer: Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "binary"),
        declaredMimeType: "image/png",
        originalFileName: "plan.png",
      },
      {
        label: "plain text labeled image/jpeg",
        buffer: Buffer.from("not really an image", "utf8"),
        declaredMimeType: "image/jpeg",
        originalFileName: "plan.jpg",
      },
      {
        label: "PNG bytes labeled image/jpeg",
        buffer: png,
        declaredMimeType: "image/jpeg",
        originalFileName: "plan.jpg",
      },
      {
        label: "JPEG bytes with .png extension",
        buffer: jpeg,
        originalFileName: "plan.png",
      },
      {
        label: "PNG bytes with .svg extension",
        buffer: png,
        originalFileName: "plan.svg",
      },
      {
        label: "PNG bytes with .exe extension",
        buffer: png,
        originalFileName: "plan.exe",
      },
      {
        label: "empty buffer",
        buffer: Buffer.alloc(0),
        declaredMimeType: "image/png",
        originalFileName: "empty.png",
      },
      {
        label: "SVG XML payload",
        buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>", "utf8"),
        declaredMimeType: "image/svg+xml",
        originalFileName: "plan.svg",
      },
      {
        label: "PDF bytes masquerading as image/png",
        buffer: makePdfBuffer(),
        declaredMimeType: "image/png",
        originalFileName: "plan.png",
      },
    ];

    for (const testCase of spoofedCases) {
      await expectStorageError(
        storage.saveFloorPlanAsset({
          projectId: "proj-spoof",
          buffer: testCase.buffer,
          declaredMimeType: testCase.declaredMimeType,
          originalFileName: testCase.originalFileName,
        }),
        "ERR_UNSUPPORTED_FORMAT",
      );
    }
  });

  it("rejects payloads exceeding 25 MB", async () => {
    const oversized = Buffer.alloc(MAX_FLOOR_PLAN_BYTES + 1);
    makePngBuffer(1, 1).copy(oversized);

    await expectStorageError(
      storage.saveFloorPlanAsset({
        projectId: "proj-large",
        buffer: oversized,
        declaredMimeType: "image/png",
        originalFileName: "huge.png",
      }),
      "ERR_PAYLOAD_TOO_LARGE",
    );
  });

  it("rejects path traversal projectId and storageKey values", async () => {
    const png = makePngBuffer(10, 10);
    for (const badProjectId of [
      "../evil",
      "a/b",
      "a\\b",
      "..\\evil",
      "proj\0id",
      "",
      ".",
      "..",
      "-leading-dash",
    ]) {
      await expectStorageError(
        storage.saveFloorPlanAsset({
          projectId: badProjectId,
          buffer: png,
        }),
        "ERR_INVALID_PATH",
      );
      await expectStorageError(
        storage.deleteProjectAssets(badProjectId),
        "ERR_INVALID_PATH",
      );
    }

    for (const badStorageKey of [
      "../../etc/passwd",
      "/etc/passwd",
      "projects/../other/assets/abc.png",
      "projects/proj-1/assets/../../secret.png",
      "projects/proj-1/assets/abc.svg",
      "projects/proj-1/assets/abc.png\0.jpg",
      "projects\\proj-1\\assets\\abc.png",
    ]) {
      await expectStorageError(
        storage.readFloorPlanAsset(badStorageKey),
        "ERR_INVALID_PATH",
      );
      await expectStorageError(
        storage.deleteFloorPlanAsset(badStorageKey),
        "ERR_INVALID_PATH",
      );
    }
  });

  it("rejects PDF uploads cleanly when no rasterizer is configured and supports an injected mock rasterizer", async () => {
    const pdf = makePdfBuffer();
    const unconfiguredError = await expectStorageError(
      storage.saveFloorPlanAsset({
        projectId: "proj-pdf",
        buffer: pdf,
        declaredMimeType: "application/pdf",
        originalFileName: "blueprint.pdf",
      }),
      "ERR_UNSUPPORTED_FORMAT",
    );
    expect(unconfiguredError.message).toMatch(/rasterizer/i);

    const renderedPng = makePngBuffer(1024, 768);
    const rasterizer: IPdfRasterizer = {
      rasterizeToPng: vi.fn().mockResolvedValue(renderedPng),
    };
    const pdfStorage = new AssetStorage({
      rootDir: tempDir,
      pdfRasterizer: rasterizer,
    });

    const saved = await pdfStorage.saveFloorPlanAsset({
      projectId: "proj-pdf",
      buffer: pdf,
      declaredMimeType: "application/pdf",
      originalFileName: "blueprint.pdf",
    });

    expect(rasterizer.rasterizeToPng).toHaveBeenCalledTimes(1);
    expect(saved.mimeType).toBe("image/png");
    expect(saved.widthPx).toBe(1024);
    expect(saved.heightPx).toBe(768);
    expect(saved.storageKey.endsWith(".png")).toBe(true);
    const loaded = await pdfStorage.readFloorPlanAsset(saved.storageKey);
    expect(loaded.buffer.equals(renderedPng)).toBe(true);

    const badRasterizer: IPdfRasterizer = {
      rasterizeToPng: vi.fn().mockResolvedValue(Buffer.from("not-a-png")),
    };
    const badPdfStorage = new AssetStorage({
      rootDir: tempDir,
      pdfRasterizer: badRasterizer,
    });
    await expectStorageError(
      badPdfStorage.saveFloorPlanAsset({
        projectId: "proj-pdf",
        buffer: pdf,
        declaredMimeType: "application/pdf",
      }),
      "ERR_UNSUPPORTED_FORMAT",
    );
  });

  it("deletes individual assets and entire project asset directories cleanly", async () => {
    const png = makePngBuffer(32, 32);
    const first = await storage.saveFloorPlanAsset({
      projectId: "proj-del",
      buffer: png,
    });
    const second = await storage.saveFloorPlanAsset({
      projectId: "proj-del",
      buffer: png,
    });

    expect(await storage.deleteFloorPlanAsset(first.storageKey)).toBe(true);
    expect(await storage.deleteFloorPlanAsset(first.storageKey)).toBe(false);
    await expectStorageError(
      storage.readFloorPlanAsset(first.storageKey),
      "ERR_NOT_FOUND",
    );

    const projectDir = path.join(tempDir, "projects", "proj-del");
    await storage.deleteProjectAssets("proj-del");
    await expect(access(projectDir)).rejects.toThrow();
    await expectStorageError(
      storage.readFloorPlanAsset(second.storageKey),
      "ERR_NOT_FOUND",
    );
  });

  it("refuses to read or delete symlinked asset entries", async () => {
    const saved = await storage.saveFloorPlanAsset({
      projectId: "proj-sym",
      buffer: makePngBuffer(16, 16),
    });
    const fakeKey = "projects/proj-sym/assets/link-asset-01.png";
    const linkPath = path.join(tempDir, fakeKey);
    await symlink(path.join(tempDir, saved.storageKey), linkPath);

    await expectStorageError(
      storage.readFloorPlanAsset(fakeKey),
      "ERR_INVALID_PATH",
    );
    await expectStorageError(
      storage.deleteFloorPlanAsset(fakeKey),
      "ERR_INVALID_PATH",
    );
  });
});
