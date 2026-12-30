/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlignmentPanel, type AlignmentLayerData } from "./AlignmentPanel";
import { ALIGNMENT_NOTICE_TEXT } from "./pointCloudModel";

const VALID_PLY = [
  "ply",
  "format ascii 1.0",
  "element vertex 2",
  "property float x",
  "property float y",
  "property float z",
  "element face 1",
  "end_header",
  "0 0 0",
  "4 2 3",
  "1 0",
].join("\n");

const BINARY_PLY = [
  "ply",
  "format binary_little_endian 1.0",
  "element vertex 2",
  "end_header",
].join("\n");

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function ControlledAlignmentPanel({
  onLayerSpy,
}: {
  onLayerSpy?: (layer: AlignmentLayerData | null) => void;
}) {
  const [layer, setLayer] = useState<AlignmentLayerData | null>(null);
  return (
    <AlignmentPanel
      layer={layer}
      onLayerChange={(next) => {
        setLayer(next);
        onLayerSpy?.(next);
      }}
    />
  );
}

describe("AlignmentPanel", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders mandatory non-mutation notice and never exposes fake auto-reconstruction buttons", () => {
    render(<ControlledAlignmentPanel />);

    const notice = screen.getByRole("note", { name: "Alignment safety notice" });
    expect(notice.textContent).toContain(ALIGNMENT_NOTICE_TEXT);
    expect(screen.queryByRole("button", { name: /reconstruct|auto-wall|scan room/i })).toBeNull();
  });

  it("loads an ASCII PLY point cloud, shows unverified badge and warnings, and updates transform controls without verifying", async () => {
    const snapshots: Array<AlignmentLayerData | null> = [];
    render(<ControlledAlignmentPanel onLayerSpy={(next) => snapshots.push(next)} />);

    const input = screen.getByLabelText("Point Cloud (.ply / .obj, ASCII)");
    const file = new File([VALID_PLY], "living-room.ply", { type: "application/octet-stream" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByTestId("alignment-layer-summary")).toBeTruthy();
    });

    expect(screen.getByTestId("alignment-verification-badge").textContent).toBe("Unverified");
    expect(screen.getByTestId("alignment-point-count").textContent).toContain("2");
    expect(screen.getByText(/4.00 × 2.00 × 3.00 m/)).toBeTruthy();
    expect(screen.getByRole("list", { name: "Point cloud warnings" }).textContent).toMatch(/face/i);

    // Toggle visibility
    fireEvent.click(screen.getByLabelText("Show Overlay"));
    expect(screen.getByTestId("alignment-visibility-state").textContent).toBe("Hidden");

    // Change opacity, offset, rotation, scale
    fireEvent.change(screen.getByLabelText("Opacity"), { target: { value: "0.35" } });
    expect(screen.getByTestId("alignment-opacity-value").textContent).toBe("35%");
    fireEvent.change(screen.getByLabelText("Offset X (m)"), { target: { value: "1.5" } });
    fireEvent.change(screen.getByLabelText("Rotation (°)"), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Scale"), { target: { value: "2" } });

    const latest = snapshots[snapshots.length - 1];
    expect(latest?.transform).toEqual({
      offset: { x: 1.5, y: 0, z: 0 },
      rotationDeg: 45,
      scale: 2,
      opacity: 0.35,
      visible: false,
      verifiedByUser: false,
    });

    // Reset Transform
    fireEvent.click(screen.getByRole("button", { name: "Reset Transform" }));
    const reset = snapshots[snapshots.length - 1];
    expect(reset?.transform.offset).toEqual({ x: 0, y: 0, z: 0 });
    expect(reset?.transform.rotationDeg).toBe(0);
    expect(reset?.transform.scale).toBe(1);
    expect(reset?.transform.visible).toBe(true);
    expect(reset?.transform.verifiedByUser).toBe(false);

    // Clear Reference
    fireEvent.click(screen.getByRole("button", { name: "Clear Reference" }));
    expect(screen.queryByTestId("alignment-layer-summary")).toBeNull();
  });

  it("shows a typed error alert when given a binary PLY file", async () => {
    render(<ControlledAlignmentPanel />);

    const input = screen.getByLabelText("Point Cloud (.ply / .obj, ASCII)");
    const file = new File([BINARY_PLY], "binary.ply", { type: "application/octet-stream" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(/ERR_BINARY_PLY_UNSUPPORTED/);
    });
    expect(screen.queryByTestId("alignment-layer-summary")).toBeNull();
  });

  it("validates and previews a local reference photo and revokes its object URL on clear", async () => {
    const createObjectUrl = vi.fn(() => "blob:local-ref-photo");
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { value: createObjectUrl, configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectUrl, configurable: true });

    render(<ControlledAlignmentPanel />);

    const photoInput = screen.getByLabelText("Reference Photo (PNG / JPEG / WebP)");
    const file = new File([VALID_PNG], "patio-photo.png", { type: "image/png" });
    fireEvent.change(photoInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByRole("img", { name: "Reference photo patio-photo.png" })).toBeTruthy();
    });

    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Opacity"), { target: { value: "0.4" } });
    const img = screen.getByRole("img", { name: "Reference photo patio-photo.png" });
    expect(img.getAttribute("style")).toContain("opacity: 0.4");

    fireEvent.click(screen.getByRole("button", { name: "Clear Reference" }));
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:local-ref-photo");
  });
});
