import { afterEach, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { AlertPreview } from "../../src/dashboard/sections/AlertPreview";
import { renderDashboard } from "./test-utils";
import { sceneAlert } from "./scene-test-utils";

let clientWidthDescriptor: PropertyDescriptor | undefined;
let clientHeightDescriptor: PropertyDescriptor | undefined;

afterEach(() => {
  if (clientWidthDescriptor) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidthDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  if (clientHeightDescriptor) Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeightDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  clientWidthDescriptor = undefined;
  clientHeightDescriptor = undefined;
  vi.unstubAllGlobals();
});

it("fits framed alert previews inside their scene placement", async () => {
  const alert = sceneAlert();
  alert.doc.frame = { w: 800, h: 200, x: 50, y: 25, sw: 40 };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path.endsWith("/alerts")) return Response.json({ alerts: [alert] });
    if (path.endsWith("/media")) return Response.json({ media: [] });
    if (path.endsWith("/config")) return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
    if (path.endsWith("/rules")) return Response.json({ rules: [] });
    return Response.json({});
  }));
  clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 320 : 0;
  } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).matches("[data-sidebar-preview]") ? 180 : 0;
  } });

  renderDashboard(<AlertPreview channelId="preview-channel" />);
  const canvas = document.querySelector<HTMLElement>("[data-sidebar-preview-canvas]")!;
  await waitFor(() => expect(document.querySelector("[data-sidebar-caption]")?.textContent).toContain("Raid"), { timeout: 1000 });
  await waitFor(() => expect(canvas.style.width).toBe("800px"), { timeout: 1000 });

  expect(canvas.style.height).toBe("200px");
  expect(canvas.style.left).toBe("160px");
  expect(canvas.style.top).toBe("45px");
  expect(canvas.style.transform).toBe("scale(0.16)");
  expect(canvas.style.overflow).toBe("hidden");
  expect(canvas.querySelector(".aw-layer")?.getAttribute("style")).toContain("font-size: 16px");
});
