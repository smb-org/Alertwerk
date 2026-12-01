import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cropFrameToContent } from "../../src/editor";
import { clearToast, getToastSnapshot } from "../../src/dashboard/shell/toast";
import { renderSceneSection, sceneAlert } from "./scene-test-utils";

afterEach(() => { vi.unstubAllGlobals(); clearToast(); });

describe("Alert-Rahmen", () => {
  it("crops to the visible content and keeps the alert frame in the document", async () => {
    const doc = sceneAlert().doc;
    const result = cropFrameToContent(doc, { w: 1920, h: 1080 });
    expect(result.doc.frame).toMatchObject({ w: 1459, h: 281, x: 12, y: 60, sw: 76 });
    expect(result.doc.layers[0]).toMatchObject({ x: 0, y: 0, w: 100, h: 100 });
  });

  it("sets a frame preset, crops, and reports when values were clamped", async () => {
    const alert = sceneAlert();
    const textLayer = alert.doc.layers[0];
    if (textLayer?.type === "text") textLayer.size_pct = 20;
    const app = renderSceneSection(alert);
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.click(screen.getByText("Rahmen"));
    fireEvent.change(document.querySelector("[data-frame-preset]") as unknown as Element, { target: { value: "banner" } });
    expect(document.querySelector('[data-canvas-dimensions]')).toHaveTextContent("800 × 200");
    fireEvent.click(screen.getByRole("button", { name: "An Inhalt anpassen" }));
    expect(document.querySelector('[data-property="x"]')).toHaveValue(0);
    expect(document.querySelector('[data-canvas-dimensions]')).toHaveTextContent("Rahmen");
    expect(document.querySelector("[data-frame-crop-status]")).toHaveTextContent("Einige Werte wurden auf den zulässigen Bereich begrenzt.");
    expect(getToastSnapshot()?.content).toBe("Einige Werte wurden auf den zulässigen Bereich begrenzt.");

    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));
    expect((app.latestAlert.doc as { frame?: unknown }).frame).toBeDefined();
  });

  it("leaves the document unchanged when there is no crop content", () => {
    const doc = { ...sceneAlert().doc, layers: [] };
    const result = cropFrameToContent(doc, { w: 1920, h: 1080 });
    expect(result.doc).toEqual(doc);
    expect(result.clamped).toBe(false);
  });
});
