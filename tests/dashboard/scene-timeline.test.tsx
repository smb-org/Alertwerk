import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Timeline } from "../../src/dashboard/editor/Timeline";
import { createEditorStore } from "../../src/dashboard/editor/store";
import { clearToast } from "../../src/dashboard/shell/toast";
import { renderDashboard } from "./test-utils";
import { sceneAlert } from "./scene-test-utils";

afterEach(() => { vi.unstubAllGlobals(); clearToast(); });

describe("Zeitleisten-Abspielkopf", () => {
  it("moves vertically through every layer row while playing, loops, and stops at the end", async () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callbacks.push(callback); return callbacks.length; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const store = createEditorStore({ doc: sceneAlert().doc });
    renderDashboard(<Timeline store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} />);
    const playhead = document.querySelector<HTMLElement>("[data-timeline-playhead]")!;
    const trackColumn = document.querySelector<HTMLElement>(".timeline-track-column")!;
    expect(playhead.parentElement?.classList.contains("timeline-markers")).toBe(true);
    expect(playhead.parentElement?.parentElement).toBe(trackColumn);

    fireEvent.click(document.querySelector<HTMLInputElement>("[data-preview-loop]")!);
    fireEvent.click(screen.getByRole("button", { name: "Abspielen" }));
    await waitFor(() => expect(callbacks.length).toBeGreaterThan(0));
    act(() => callbacks.shift()!(0));
    act(() => callbacks.shift()!(4_500));
    expect(playhead.style.left).not.toBe("0%");
    expect(playhead.getAttribute("aria-valuenow")).toBe("500");

    fireEvent.click(screen.getByRole("button", { name: "Stoppen" }));
    fireEvent.click(document.querySelector<HTMLInputElement>("[data-preview-loop]")!);
    callbacks.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Abspielen" }));
    await waitFor(() => expect(callbacks.length).toBeGreaterThan(0));
    act(() => callbacks.shift()!(0));
    act(() => callbacks.shift()!(5_000));
    expect(playhead.getAttribute("aria-valuenow")).toBe("4000");
  });

  it("shows the length of the previewed list entry and falls back to the default entry", () => {
    const alert = sceneAlert();
    const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
    alert.doc.layers.push({ id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1,
      enter: none, exit: none, states: ["normal"], media_id: 3, audio: true, loop: false, fit: "cover",
      media_list: { ids: [3, 2] } });
    alert.doc.duration = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
    const media = [
      { id: 2, kind: "image" as const, name: "b", mime: "image/png", bytes: 1, duration_ms: null, url: "/m/2" },
      { id: 3, kind: "video" as const, name: "v", mime: "video/webm", bytes: 1, duration_ms: 12_000, url: "/m/3" }
    ];
    const store = createEditorStore({ doc: alert.doc });
    renderDashboard(<Timeline store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} />);
    const readout = (): string => document.querySelector("[data-timeline-readout]")?.textContent ?? "";
    expect(readout()).toContain("sichtbar 12,0 s");
    act(() => store.actions.setPreview({ media: { layerId: "clip", mediaId: 2 } }));
    expect(readout()).toContain("sichtbar 6,0 s");
    act(() => store.actions.setPreview({ media: { layerId: "gone", mediaId: 2 } }));
    expect(readout()).toContain("sichtbar 12,0 s");
  });

  it("sizes the timeline by the clip", () => {
    const alert = sceneAlert();
    const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
    alert.doc.layers.push({ id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1,
      enter: none, exit: none, states: ["normal"], media_id: 3, audio: true, loop: false, fit: "cover" });
    alert.doc.duration = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
    const video = { id: 3, kind: "video" as const, name: "v", mime: "video/webm", bytes: 1, duration_ms: 12_000, url: "/m/3" };
    const readout = (): string => document.querySelector("[data-timeline-readout]")?.textContent ?? "";

    const trimmed = renderDashboard(<Timeline store={createEditorStore({ doc: alert.doc })}
      media={[{ ...video, trim_start_ms: 2_000, trim_end_ms: 5_500 }]} savedSceneSize={{ w: 1920, h: 1080 }} />);
    expect(readout()).toContain("sichtbar 3,5 s");
    trimmed.unmount();

    renderDashboard(<Timeline store={createEditorStore({ doc: alert.doc })}
      media={[{ ...video, trim_start_ms: null, trim_end_ms: null }]} savedSceneSize={{ w: 1920, h: 1080 }} />);
    expect(readout()).toContain("sichtbar 12,0 s");
  });
});
