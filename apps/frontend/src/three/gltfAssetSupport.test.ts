/** @vitest-environment jsdom */
import { Box3, BoxGeometry, Mesh, MeshBasicMaterial } from "three";
import { describe, expect, it } from "vitest";
import {
  computeGltfFitTransform,
  GLB_JSON_CHUNK_TYPE,
  GLB_MAGIC_BYTES,
  GltfAssetError,
  loadGlbModel,
  MAX_GLTF_FILE_BYTES,
  validateGltfFile,
  type GltfFileLike,
} from "./gltfAssetSupport";

function makeFile(name: string, content: Uint8Array | string, declaredSize?: number): GltfFileLike {
  const bytes =
    typeof content === "string" ? new TextEncoder().encode(content) : content;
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

function makeGlbBytes(options: {
  magic?: number;
  version?: number;
  declaredLength?: number;
  jsonChunk?: string;
  chunkType?: number;
  chunkLengthOverride?: number;
}): Uint8Array {
  const jsonBytes = options.jsonChunk ? new TextEncoder().encode(options.jsonChunk) : null;
  const totalLength = jsonBytes ? 12 + 8 + jsonBytes.byteLength : 12;
  const buffer = new ArrayBuffer(totalLength);
  const view = new DataView(buffer);
  view.setUint32(0, options.magic ?? GLB_MAGIC_BYTES, true);
  view.setUint32(4, options.version ?? 2, true);
  view.setUint32(8, options.declaredLength ?? totalLength, true);
  if (jsonBytes) {
    view.setUint32(12, options.chunkLengthOverride ?? jsonBytes.byteLength, true);
    view.setUint32(16, options.chunkType ?? GLB_JSON_CHUNK_TYPE, true);
    new Uint8Array(buffer, 20).set(jsonBytes);
  }
  return new Uint8Array(buffer);
}

function makeEmbeddedGltfJson(): string {
  // 4 vertices spanning X:[1..3], Y:[5..9], Z:[-2..4] forming 2 triangles
  const positions = new Float32Array([
    1, 5, -2,
    3, 5, -2,
    3, 9, 4,
    1, 9, 4,
  ]);
  const bytes = new Uint8Array(positions.buffer);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const base64 = btoa(binary);
  return JSON.stringify({
    asset: { version: "2.0" },
    buffers: [
      {
        byteLength: bytes.byteLength,
        uri: `data:application/octet-stream;base64,${base64}`,
      },
    ],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: 0,
        byteLength: bytes.byteLength,
        target: 34962,
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 4,
        type: "VEC3",
        min: [1, 5, -2],
        max: [3, 9, 4],
      },
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0 },
            mode: 4,
          },
        ],
      },
    ],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  });
}

describe("computeGltfFitTransform", () => {
  it("scales strictly to SceneObject.dimensions and aligns bottom-center at origin", () => {
    const sourceBounds = {
      min: { x: 10, y: 2, z: -5 },
      max: { x: 14, y: 4, z: -1 },
    };
    const targetDimensions = { width: 2, height: 1, depth: 8 };

    const transform = computeGltfFitTransform(sourceBounds, targetDimensions);

    expect(transform.sourceSize).toEqual({ width: 4, height: 2, depth: 4 });
    expect(transform.scale.x).toBeCloseTo(0.5, 6);
    expect(transform.scale.y).toBeCloseTo(0.5, 6);
    expect(transform.scale.z).toBeCloseTo(2.0, 6);
    expect(transform.position.x).toBeCloseTo(-6, 6);
    expect(transform.position.y).toBeCloseTo(-1, 6);
    expect(transform.position.z).toBeCloseTo(6, 6);

    // Verify visually on a Three.js BoxGeometry translated to source bounds
    const geom = new BoxGeometry(4, 2, 4);
    geom.translate(12, 3, -3);
    const mesh = new Mesh(geom, new MeshBasicMaterial());
    mesh.scale.set(transform.scale.x, transform.scale.y, transform.scale.z);
    mesh.position.set(transform.position.x, transform.position.y, transform.position.z);
    mesh.updateMatrixWorld(true);

    const fitted = new Box3().setFromObject(mesh);
    expect(fitted.min.x).toBeCloseTo(-1, 6);
    expect(fitted.max.x).toBeCloseTo(1, 6);
    expect(fitted.min.y).toBeCloseTo(0, 6);
    expect(fitted.max.y).toBeCloseTo(1, 6);
    expect(fitted.min.z).toBeCloseTo(-4, 6);
    expect(fitted.max.z).toBeCloseTo(4, 6);

    geom.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  });

  it("rejects inverted, flat, non-finite bounds and invalid target dimensions", () => {
    expect(() =>
      computeGltfFitTransform(
        { min: { x: 2, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        { width: 1, height: 1, depth: 1 },
      ),
    ).toThrow(GltfAssetError);

    expect(() =>
      computeGltfFitTransform(
        { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 0, z: 1 } },
        { width: 1, height: 1, depth: 1 },
      ),
    ).toThrow(GltfAssetError);

    expect(() =>
      computeGltfFitTransform(
        { min: { x: 0, y: 0, z: Number.NaN }, max: { x: 1, y: 1, z: 1 } },
        { width: 1, height: 1, depth: 1 },
      ),
    ).toThrow(GltfAssetError);

    expect(() =>
      computeGltfFitTransform(
        { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        { width: 0, height: 1, depth: 1 },
      ),
    ).toThrow(GltfAssetError);
  });
});

describe("validateGltfFile", () => {
  it("accepts valid minimal and chunked GLB v2 files", async () => {
    const minimal = await validateGltfFile(makeFile("chair.glb", makeGlbBytes({})));
    expect(minimal).toEqual({
      ok: true,
      format: "glb",
      sizeBytes: 12,
      assetVersion: "2.0",
    });

    const chunked = await validateGltfFile(
      makeFile("table.GLB", makeGlbBytes({ jsonChunk: '{"asset":{"version":"2.0"}}  ' })),
    );
    expect(chunked.ok).toBe(true);
    if (chunked.ok) {
      expect(chunked.format).toBe("glb");
      expect(chunked.assetVersion).toBe("2.0");
    }
  });

  it("rejects malformed GLB headers, wrong magic bytes, version mismatch, and truncation", async () => {
    const badMagic = await validateGltfFile(makeFile("bad.glb", makeGlbBytes({ magic: 0x12345678 })));
    expect(badMagic).toMatchObject({ ok: false, code: "ERR_INVALID_GLB_HEADER" });

    const badVer = await validateGltfFile(makeFile("v1.glb", makeGlbBytes({ version: 1 })));
    expect(badVer).toMatchObject({ ok: false, code: "ERR_UNSUPPORTED_GLTF_VERSION" });

    const badLen = await validateGltfFile(makeFile("len.glb", makeGlbBytes({ declaredLength: 99 })));
    expect(badLen).toMatchObject({ ok: false, code: "ERR_INVALID_GLB_HEADER" });

    const badChunk = await validateGltfFile(
      makeFile("chunk.glb", makeGlbBytes({ jsonChunk: "{}", chunkType: 0x004e4942 })),
    );
    expect(badChunk).toMatchObject({ ok: false, code: "ERR_INVALID_GLB_HEADER" });

    const oversizedChunk = await validateGltfFile(
      makeFile("over.glb", makeGlbBytes({ jsonChunk: "{}", chunkLengthOverride: 100 })),
    );
    expect(oversizedChunk).toMatchObject({ ok: false, code: "ERR_INVALID_GLB_HEADER" });

    const tooShort = await validateGltfFile(makeFile("short.glb", new Uint8Array(8)));
    expect(tooShort).toMatchObject({ ok: false, code: "ERR_INVALID_GLB_HEADER" });
  });

  it("accepts valid glTF 2.x JSON and rejects invalid JSON, wrong version, or remote URIs", async () => {
    const ok = await validateGltfFile(makeFile("sofa.gltf", JSON.stringify({ asset: { version: "2.0" } })));
    expect(ok).toMatchObject({ ok: true, format: "gltf", assetVersion: "2.0" });

    const badJson = await validateGltfFile(makeFile("bad.gltf", "{oops"));
    expect(badJson).toMatchObject({ ok: false, code: "ERR_INVALID_GLTF_JSON" });

    const arrayRoot = await validateGltfFile(makeFile("arr.gltf", "[]"));
    expect(arrayRoot).toMatchObject({ ok: false, code: "ERR_INVALID_GLTF_JSON" });

    const missingAsset = await validateGltfFile(makeFile("noasset.gltf", "{}"));
    expect(missingAsset).toMatchObject({ ok: false, code: "ERR_UNSUPPORTED_GLTF_VERSION" });

    const v1 = await validateGltfFile(
      makeFile("old.gltf", JSON.stringify({ asset: { version: "1.0" } })),
    );
    expect(v1).toMatchObject({ ok: false, code: "ERR_UNSUPPORTED_GLTF_VERSION" });

    const remoteUri = await validateGltfFile(
      makeFile(
        "remote.gltf",
        JSON.stringify({
          asset: { version: "2.0" },
          buffers: [{ uri: "https://example.com/mesh.bin", byteLength: 4 }],
        }),
      ),
    );
    expect(remoteUri).toMatchObject({ ok: false, code: "ERR_REMOTE_URI_DISALLOWED" });
  });

  it("rejects unsupported extensions, empty files, and oversized files", async () => {
    const wrongExt = await validateGltfFile(makeFile("model.obj", "v 0 0 0"));
    expect(wrongExt).toMatchObject({ ok: false, code: "ERR_UNSUPPORTED_FORMAT" });

    const empty = await validateGltfFile(makeFile("empty.glb", new Uint8Array(0)));
    expect(empty).toMatchObject({ ok: false, code: "ERR_EMPTY_FILE" });

    const tooBig = await validateGltfFile(
      makeFile("huge.glb", makeGlbBytes({}), MAX_GLTF_FILE_BYTES + 1),
    );
    expect(tooBig).toMatchObject({ ok: false, code: "ERR_FILE_TOO_LARGE" });
  });
});

describe("loadGlbModel", () => {
  it("loads a self-contained embedded glTF 2.0 locally and fits it strictly to target dimensions", async () => {
    const file = makeFile("embedded.gltf", makeEmbeddedGltfJson());
    const loaded = await loadGlbModel(file, { width: 4, height: 2, depth: 3 });

    try {
      const box = new Box3().setFromObject(loaded.group);
      expect(loaded.assetVersion).toBe("2.0");
      expect(box.min.x).toBeCloseTo(-2, 5);
      expect(box.max.x).toBeCloseTo(2, 5);
      expect(box.min.y).toBeCloseTo(0, 5);
      expect(box.max.y).toBeCloseTo(2, 5);
      expect(box.min.z).toBeCloseTo(-1.5, 5);
      expect(box.max.z).toBeCloseTo(1.5, 5);
    } finally {
      loaded.dispose();
    }
  });

  it("rejects invalid files before parsing", async () => {
    await expect(
      loadGlbModel(makeFile("bad.glb", makeGlbBytes({ magic: 0 })), {
        width: 1,
        height: 1,
        depth: 1,
      }),
    ).rejects.toBeInstanceOf(GltfAssetError);
  });
});
