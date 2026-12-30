import { describe, expect, it } from "vitest";
import {
  alignmentRotationToRad,
  clampAlignmentOpacity,
  clampAlignmentScale,
  createDefaultAlignmentTransform,
  formatBoundsSize,
  formatFileSize,
  formatOpacityPercent,
  MAX_POINT_CLOUD_BYTES,
  MAX_REFERENCE_PHOTO_BYTES,
  normalizeAlignmentRotationDeg,
  parseAsciiObj,
  parseAsciiPly,
  parsePointCloudFile,
  updateAlignmentTransform,
  validateReferencePhotoFile,
  type AlignmentFileLike,
} from "./pointCloudModel";

function makeFile(
  name: string,
  content: string | Uint8Array,
  declaredSize?: number,
): AlignmentFileLike {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  return {
    name,
    size: declaredSize ?? bytes.byteLength,
    arrayBuffer: async () => {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return copy.buffer;
    },
  };
}

describe("parseAsciiPly", () => {
  it("parses ASCII PLY vertices with extra properties and CRLF line endings", () => {
    const ply = [
      "ply",
      "format ascii 1.0",
      "comment room scan sample",
      "element vertex 3",
      "property uchar red",
      "property float x",
      "property float y",
      "property float z",
      "property float confidence",
      "element face 1",
      "property list uchar int vertex_indices",
      "end_header",
      "255 -1.5 0.0 2.0 0.9",
      "128 2.5 3.0 0.5 0.8",
      "0 0.0 1.25 -1.0 0.95",
      "3 0 1 2",
    ].join("\r\n");

    const result = parseAsciiPly(ply);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.cloud.format).toBe("ply");
    expect(result.cloud.pointCount).toBe(3);
    expect(result.cloud.points).toBeInstanceOf(Float32Array);
    expect(Array.from(result.cloud.points)).toEqual([
      -1.5, 0, 2,
      2.5, 3, 0.5,
      0, 1.25, -1,
    ]);
    expect(result.cloud.bounds.min).toEqual({ x: -1.5, y: 0, z: -1 });
    expect(result.cloud.bounds.max).toEqual({ x: 2.5, y: 3, z: 2 });
    expect(result.cloud.bounds.size).toEqual({ x: 4, y: 3, z: 3 });
    expect(result.cloud.warnings[0]).toMatch(/face \(1\)/i);
  });

  it("rejects binary PLY files cleanly", () => {
    const binaryHeader = "ply\nformat binary_little_endian 1.0\nelement vertex 1\nend_header\n";
    expect(parseAsciiPly(binaryHeader)).toMatchObject({
      ok: false,
      code: "ERR_BINARY_PLY_UNSUPPORTED",
    });

    const bigEndian = "ply\nformat binary_big_endian 1.0\nelement vertex 1\nend_header\n";
    expect(parseAsciiPly(bigEndian)).toMatchObject({
      ok: false,
      code: "ERR_BINARY_PLY_UNSUPPORTED",
    });
  });

  it("rejects corrupt headers, missing properties, list properties on vertices, truncation, and vertex cap overflow", () => {
    expect(parseAsciiPly("not a ply")).toMatchObject({ ok: false, code: "ERR_CORRUPT_HEADER" });
    expect(parseAsciiPly("ply\nformat ascii 1.0\nelement vertex 1")).toMatchObject({
      ok: false,
      code: "ERR_CORRUPT_HEADER",
    });
    expect(
      parseAsciiPly("ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nend_header\n1"),
    ).toMatchObject({ ok: false, code: "ERR_MISSING_VERTEX_PROPERTIES" });
    expect(
      parseAsciiPly(
        "ply\nformat ascii 1.0\nelement vertex 1\nproperty list uchar float coords\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 1 2 3",
      ),
    ).toMatchObject({ ok: false, code: "ERR_INVALID_PLY_PROPERTY" });
    expect(
      parseAsciiPly(
        "ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nend_header\n1 2 3",
      ),
    ).toMatchObject({ ok: false, code: "ERR_TRUNCATED_FILE" });
    expect(
      parseAsciiPly(
        "ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n1 NaN 3",
      ),
    ).toMatchObject({ ok: false, code: "ERR_INVALID_VERTEX_DATA" });
    expect(
      parseAsciiPly(
        "ply\nformat ascii 1.0\nelement vertex 10\nproperty float x\nproperty float y\nproperty float z\nend_header\n",
        5,
      ),
    ).toMatchObject({ ok: false, code: "ERR_TOO_MANY_VERTICES" });
    expect(parseAsciiPly("ply\0corrupt")).toMatchObject({ ok: false, code: "ERR_CORRUPT_FILE" });
  });
});

describe("parseAsciiObj", () => {
  it("parses v lines only, skips vt/vn/vp/comments, and warns about ignored faces", () => {
    const obj = [
      "# sample scan",
      "o room",
      "v 0 0 0",
      "v 4.5 2.5 -1.5 1.0",
      "vt 0.5 0.5",
      "vn 0 1 0",
      "vp 0.1 0.2",
      "f 1/1/1 2/1/1 1/1/1",
    ].join("\n");

    const result = parseAsciiObj(obj);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.cloud.format).toBe("obj");
    expect(result.cloud.pointCount).toBe(2);
    expect(Array.from(result.cloud.points)).toEqual([0, 0, 0, 4.5, 2.5, -1.5]);
    expect(result.cloud.bounds.size).toEqual({ x: 4.5, y: 2.5, z: 1.5 });
    expect(result.cloud.warnings[0]).toMatch(/1 OBJ face/i);
  });

  it("rejects empty, malformed, non-finite, binary, and vertex-capped OBJ inputs", () => {
    expect(parseAsciiObj("# only comments\nvn 0 1 0")).toMatchObject({
      ok: false,
      code: "ERR_EMPTY_POINT_CLOUD",
    });
    expect(parseAsciiObj("v 1 2")).toMatchObject({ ok: false, code: "ERR_INVALID_VERTEX_DATA" });
    expect(parseAsciiObj("v 1 Infinity 3")).toMatchObject({
      ok: false,
      code: "ERR_INVALID_VERTEX_DATA",
    });
    expect(parseAsciiObj("v 0 0 0\0")).toMatchObject({ ok: false, code: "ERR_CORRUPT_FILE" });
    expect(parseAsciiObj("v 0 0 0\nv 1 1 1\nv 2 2 2", 2)).toMatchObject({
      ok: false,
      code: "ERR_TOO_MANY_VERTICES",
    });
  });
});

describe("parsePointCloudFile & validateReferencePhotoFile", () => {
  it("validates extensions, size caps, and UTF-8 decoding for point cloud files", async () => {
    expect(await parsePointCloudFile(makeFile("scan.xyz", "0 0 0"))).toMatchObject({
      ok: false,
      code: "ERR_UNSUPPORTED_FORMAT",
    });
    expect(await parsePointCloudFile(makeFile("empty.obj", ""))).toMatchObject({
      ok: false,
      code: "ERR_EMPTY_FILE",
    });
    expect(
      await parsePointCloudFile(makeFile("big.obj", "v 0 0 0", MAX_POINT_CLOUD_BYTES + 1)),
    ).toMatchObject({ ok: false, code: "ERR_FILE_TOO_LARGE" });
    expect(
      await parsePointCloudFile(makeFile("bin.ply", new Uint8Array([0xff, 0xfe, 0xfd]))),
    ).toMatchObject({ ok: false, code: "ERR_BINARY_PLY_UNSUPPORTED" });

    const validObj = await parsePointCloudFile(makeFile("patio.OBJ", "v 1 2 3\n"));
    expect(validObj.ok).toBe(true);
  });

  it("validates PNG, JPEG, and WebP magic bytes and rejects spoofs or oversized photos", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);

    expect(await validateReferencePhotoFile(makeFile("a.png", png))).toMatchObject({
      ok: true,
      format: "png",
    });
    expect(await validateReferencePhotoFile(makeFile("b.jpg", jpeg))).toMatchObject({
      ok: true,
      format: "jpeg",
    });
    expect(await validateReferencePhotoFile(makeFile("c.webp", webp))).toMatchObject({
      ok: true,
      format: "webp",
    });

    expect(await validateReferencePhotoFile(makeFile("spoof.png", jpeg))).toMatchObject({
      ok: false,
    });
    expect(await validateReferencePhotoFile(makeFile("bad.gif", png))).toMatchObject({
      ok: false,
    });
    expect(
      await validateReferencePhotoFile(makeFile("huge.png", png, MAX_REFERENCE_PHOTO_BYTES + 1)),
    ).toMatchObject({ ok: false });
  });
});

describe("alignment transform helpers", () => {
  it("always keeps verifiedByUser: false and clamps/normalizes numeric fields", () => {
    const initial = createDefaultAlignmentTransform();
    expect(initial.verifiedByUser).toBe(false);
    expect(initial.visible).toBe(true);
    expect(initial.scale).toBe(1);

    const updated = updateAlignmentTransform(initial, {
      offset: { x: 2.5, y: Number.NaN, z: -1 },
      rotationDeg: 270,
      scale: 500,
      opacity: -0.4,
      visible: false,
    });

    expect(updated.verifiedByUser).toBe(false);
    expect(updated.offset).toEqual({ x: 2.5, y: 0, z: -1 });
    expect(updated.rotationDeg).toBe(-90);
    expect(updated.scale).toBe(100);
    expect(updated.opacity).toBe(0);
    expect(updated.visible).toBe(false);

    expect(clampAlignmentOpacity(2)).toBe(1);
    expect(clampAlignmentScale(0)).toBe(1);
    expect(normalizeAlignmentRotationDeg(180)).toBe(180);
    expect(alignmentRotationToRad(90)).toBeCloseTo(-Math.PI / 2, 6);
    expect(formatOpacityPercent(0.65)).toBe("65%");
    expect(formatFileSize(2048)).toBe("2.0 KB");
    expect(formatBoundsSize({ x: 4, y: 2.5, z: 3 })).toBe("4.00 × 2.50 × 3.00 m");
  });
});
