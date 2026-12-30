import type { GLProps, Renderer as R3FRenderer } from "@react-three/fiber";
import { PCFShadowMap, WebGLRenderer, type WebGLRendererParameters } from "three";

export type RendererBackend = "webgl" | "webgpu";

export interface CreateRendererOptions {
  preferWebGPU?: boolean;
  canvas?: HTMLCanvasElement | OffscreenCanvas;
  antialias?: boolean;
  preserveDrawingBuffer?: boolean;
}

export type HomeTwinRenderer = R3FRenderer & {
  readonly domElement: HTMLCanvasElement | OffscreenCanvas;
  shadowMap: {
    enabled: boolean;
    type: number;
  };
  dispose(): void;
};

interface GPUAdapterLike {
  readonly features?: unknown;
}

interface NavigatorGPU {
  requestAdapter(): Promise<GPUAdapterLike | null>;
}

interface WebGPURendererLike extends HomeTwinRenderer {
  init(): Promise<unknown>;
}

function toCanvasElement(canvas: EventTarget | undefined): HTMLCanvasElement | OffscreenCanvas | undefined {
  if (!canvas) {
    return undefined;
  }
  if (typeof HTMLCanvasElement !== "undefined" && canvas instanceof HTMLCanvasElement) {
    return canvas;
  }
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    return canvas;
  }
  return undefined;
}

async function hasUsableWebGPU(): Promise<boolean> {
  if (typeof navigator === "undefined" || !("gpu" in navigator)) {
    return false;
  }
  const gpu = (navigator as Navigator & { gpu?: NavigatorGPU }).gpu;
  if (!gpu || typeof gpu.requestAdapter !== "function") {
    return false;
  }
  try {
    const adapter = await gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}

export function createWebGLRenderer(
  options: Omit<CreateRendererOptions, "preferWebGPU"> = {},
): WebGLRenderer {
  const params: WebGLRendererParameters = {
    antialias: options.antialias ?? true,
    powerPreference: "high-performance",
  };
  if (options.canvas) {
    params.canvas = options.canvas;
  }
  if (options.preserveDrawingBuffer !== undefined) {
    params.preserveDrawingBuffer = options.preserveDrawingBuffer;
  }

  const renderer = new WebGLRenderer(params);
  // Three.js r186+ removed PCFSoftShadowMap; use PCFShadowMap exclusively.
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  return renderer;
}

async function tryCreateWebGPURenderer(
  options: CreateRendererOptions,
): Promise<WebGPURendererLike | null> {
  if (!(await hasUsableWebGPU())) {
    return null;
  }

  let candidate: WebGPURendererLike | null = null;
  try {
    const webgpuModule = await import("three/webgpu");
    const renderer = new webgpuModule.WebGPURenderer({
      antialias: options.antialias ?? true,
      ...(options.canvas ? { canvas: options.canvas } : {}),
    });
    candidate = renderer;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    await renderer.init();
    return renderer;
  } catch (error) {
    candidate?.dispose();
    console.warn("WebGPURenderer initialization failed; falling back to WebGLRenderer.", error);
    return null;
  }
}

/**
 * Single isolated renderer factory for HomeTwin.
 * Defaults to WebGLRenderer with PCFShadowMap. Opt-in WebGPURenderer falls back
 * transparently to WebGLRenderer if WebGPU is unavailable or initialization fails.
 */
export async function createRenderer(
  options: CreateRendererOptions = {},
): Promise<HomeTwinRenderer> {
  if (options.preferWebGPU) {
    const webgpuRenderer = await tryCreateWebGPURenderer(options);
    if (webgpuRenderer) {
      return webgpuRenderer;
    }
  }
  return createWebGLRenderer(options);
}

/**
 * Returns a React Three Fiber `gl` factory callback using the isolated renderer factory.
 * Default WebGL path returns synchronously to avoid an extra Suspense tick.
 */
export function createR3FRenderer(preferWebGPU = false): GLProps {
  if (preferWebGPU) {
    return async (defaultProps: {
      canvas: EventTarget;
      antialias?: boolean;
      preserveDrawingBuffer?: boolean;
    }): Promise<HomeTwinRenderer> =>
      createRenderer({
        preferWebGPU: true,
        canvas: toCanvasElement(defaultProps.canvas),
        antialias: defaultProps.antialias ?? true,
        preserveDrawingBuffer: defaultProps.preserveDrawingBuffer,
      });
  }

  return (defaultProps: {
    canvas: EventTarget;
    antialias?: boolean;
    preserveDrawingBuffer?: boolean;
  }): HomeTwinRenderer =>
    createWebGLRenderer({
      canvas: toCanvasElement(defaultProps.canvas),
      antialias: defaultProps.antialias ?? true,
      preserveDrawingBuffer: defaultProps.preserveDrawingBuffer,
    });
}
