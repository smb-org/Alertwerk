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
});
