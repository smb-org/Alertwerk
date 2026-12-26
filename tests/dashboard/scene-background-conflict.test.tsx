import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderSceneSection } from "./scene-test-utils";

const asked = vi.hoisted(() => ({ answer: (() => undefined) as (ok: boolean) => void }));
vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/dashboard/shell/live-ask")>(),
  confirmLive: () => new Promise<boolean>((resolve) => { asked.answer = resolve; })
}));

describe("Szenenhintergrund während der Rückfrage", () => {
  it("überschreibt keinen Hintergrund, der inzwischen geladen wurde", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const select = document.querySelector('[data-panel="scene"] [data-scene-bg]') as unknown as Element;
    await waitFor(() => expect(select).toBeEnabled());
    fireEvent.change(select, { target: { value: "black" } });
    act(() => app.remoteUpdateConfig({ config: { scene_bg: { kind: "image", media_id: 9 } }, block_terms: [], revision: 2 }));
    await act(async () => { asked.answer(true); });
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/config") && call.method === "PUT")).toBe(true));
    expect(app.calls.find((call) => call.url.endsWith("/config") && call.method === "PUT")?.body)
      .toMatchObject({ expected_revision: 1 });
  });
});
