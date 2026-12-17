import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearToast } from "../../src/dashboard/shell/toast";
import { renderSceneSection } from "./scene-test-utils";

afterEach(() => { vi.unstubAllGlobals(); clearToast(); });

describe("Szenenhintergrund", () => {
  it("saves solid and media backgrounds immediately through scene_bg", async () => {
    const app = renderSceneSection(undefined, { media: [
      { id: 8, kind: "image", name: "Wolken", mime: "image/png", bytes: 42, duration_ms: null, url: "/media/clouds" },
      { id: 9, kind: "image", name: "Sterne", mime: "image/png", bytes: 43, duration_ms: null, url: "/media/stars" }
    ] });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    expect(document.querySelector("[data-scene-bg-image]")).toBeNull();
    const background = document.querySelector('[data-panel="scene"] [data-scene-bg]') as unknown as HTMLSelectElement;
    fireEvent.change(background as unknown as Element, { target: { value: "black" } });
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/config") && call.method === "PUT")).toBe(true));
    const blackWrite = app.calls.find((call) => call.url.endsWith("/config") && call.method === "PUT");
    expect(blackWrite?.body).toEqual({ expected_revision: 1, scene_bg: { kind: "black" } });
    expect(document.querySelector("[data-scene-stage]")?.getAttribute("data-bg")).toBe("black");

    fireEvent.change(document.querySelector('[data-panel="scene"] [data-scene-bg]') as unknown as Element, { target: { value: "image" } });
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT")).toHaveLength(2));
    await waitFor(() => expect(document.querySelector('[data-panel="scene"] [data-scene-bg-image]')).not.toBeNull());
    const image = document.querySelector('[data-panel="scene"] [data-scene-bg-image]') as unknown as HTMLSelectElement;
    await waitFor(() => expect(image).toBeEnabled());
    expect(image).toHaveValue("8");
    expect(image).toBeVisible();
    fireEvent.change(image as unknown as Element, { target: { value: "9" } });
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT")).toHaveLength(3));
    await waitFor(() => expect(image).toBeEnabled());
    expect((app.latestConfig.config as { scene_bg?: unknown }).scene_bg).toEqual({ kind: "image", media_id: 9 });
    expect(screen.queryByRole("button", { name: "Speichern" })).not.toBeInTheDocument();
  });

  it("offers the media image only while images exist or one is chosen", async () => {
    renderSceneSection(undefined, { media: [{ id: 5, kind: "video", name: "Clip", mime: "video/webm", bytes: 4, duration_ms: 1000, url: "/media/clip" }] });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const imageOption = () => document.querySelector<HTMLOptionElement>('[data-panel="scene"] [data-scene-bg] option[value="image"]')!;
    await waitFor(() => expect(imageOption()).toBeInTheDocument());
    expect(imageOption().disabled).toBe(true);
    cleanup();

    renderSceneSection(undefined, { media: [
      { id: 8, kind: "image", name: "Wolken", mime: "image/png", bytes: 42, duration_ms: null, url: "/media/clouds" }
    ] });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(imageOption().disabled).toBe(false));
    cleanup();

    renderSceneSection(undefined, { media: [], sceneBg: { kind: "image", media_id: 8 } });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(imageOption()).toBeInTheDocument());
    expect(imageOption().disabled).toBe(false);
  });

  it("keeps editor background controls synchronized with the Szene view", async () => {
    const app = renderSceneSection(undefined, { sceneBg: { kind: "white" } });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect((document.querySelector("[data-scene-bg]") as HTMLSelectElement | null)?.value).toBe("white"));
    fireEvent.click(document.querySelector('[data-scene-open="41"]')!);
    fireEvent.click(screen.getByText("Rahmen"));
    const controls = [...document.querySelectorAll("[data-scene-bg]")] as unknown as HTMLSelectElement[];
    expect(controls).toHaveLength(1);
    expect(controls.every((control) => control.value === "white")).toBe(true);
    fireEvent.change(controls[0]!, { target: { value: "black" } });
    await waitFor(() => expect((app.latestConfig.config as { scene_bg?: unknown }).scene_bg).toEqual({ kind: "black" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    expect(document.querySelector("[data-scene-stage]")).toHaveAttribute("data-bg", "black");
  });

  it("queues background writes behind scene-size saves with the latest config revision", async () => {
    const app = renderSceneSection(undefined, { deferFirstConfigPut: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await screen.findByLabelText("Raid X %");
    fireEvent.click(screen.getByRole("button", { name: "Öffnen" }));
    fireEvent.click(screen.getByText("Rahmen"));
    fireEvent.click(screen.getByText("Alert-Box"));
    fireEvent.click(screen.getByRole("button", { name: "In Szene ändern" }));
    fireEvent.change(document.querySelector("[data-box-preset]") as unknown as Element, { target: { value: "custom" } });
    const width = document.querySelector("[data-box-width]") as unknown as HTMLInputElement;
    fireEvent.change(width as unknown as Element, { target: { value: "1200" } });
    fireEvent.blur(width as unknown as Element);
    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT")).toHaveLength(1));

    const background = document.querySelector("[data-scene-bg]") as unknown as HTMLSelectElement;
    fireEvent.change(background as unknown as Element, { target: { value: "black" } });
    expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT")).toHaveLength(1);
    await act(async () => { app.finishConfigPut(); });

    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT")).toHaveLength(2));
    const writes = app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT");
    expect(writes[0]?.body).toEqual({ expected_revision: 1, alert_box: { preset: "custom", w: 1200, h: 1080 } });
    expect(writes[1]?.body).toEqual({ expected_revision: 2, scene_bg: { kind: "black" } });
    await waitFor(() => expect((app.latestConfig.config as { scene_bg?: unknown }).scene_bg).toEqual({ kind: "black" }));
    expect(app.latestConfig).toMatchObject({ revision: 3, config: { alert_box: { w: 1200, h: 1080 } } });
  });

  it("uses the scene-size draft baseline revision after a concurrent config refresh", async () => {
    const app = renderSceneSection(undefined, { sceneSize: { w: 1200, h: 800 } });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await screen.findByLabelText("Raid X %");
    fireEvent.click(document.querySelector('[data-scene-open="41"]')!);
    fireEvent.click(screen.getByText("Rahmen"));
    fireEvent.click(screen.getByText("Alert-Box"));
    fireEvent.click(screen.getByRole("button", { name: "In Szene ändern" }));
    fireEvent.change(document.querySelector("[data-box-preset]") as unknown as Element, { target: { value: "custom" } });
    const width = document.querySelector("[data-box-width]") as unknown as HTMLInputElement;
    fireEvent.change(width as unknown as Element, { target: { value: "1400" } });
    fireEvent.blur(width as unknown as Element);
    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));

    app.remoteUpdateConfig({ ...app.latestConfig, revision: 2,
      config: { ...(app.latestConfig.config as object), alert_box: { preset: "custom", w: 1300, h: 800 } } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT")).toHaveLength(1));

    const write = app.calls.find((call) => call.url.endsWith("/config") && call.method === "PUT");
    expect(write?.body).toEqual({ expected_revision: 1, alert_box: { preset: "custom", w: 1400, h: 800 } });
    expect(await screen.findByText("Die Alert-Box-Einstellungen wurden zwischenzeitlich geändert. Lade die aktuelle Version neu.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Neu laden und vergleichen" })).toBeInTheDocument();
  });

  it("disables the manual save button while a scene-size save is in flight", async () => {
    const app = renderSceneSection(undefined, { deferFirstConfigPut: true, sceneSize: { w: 1200, h: 800 } });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await screen.findByLabelText("Raid X %");
    fireEvent.click(document.querySelector('[data-scene-open="41"]')!);
    fireEvent.click(screen.getByText("Rahmen"));
    fireEvent.click(screen.getByText("Alert-Box"));
    fireEvent.click(screen.getByRole("button", { name: "In Szene ändern" }));
    fireEvent.change(document.querySelector("[data-box-preset]") as unknown as Element, { target: { value: "custom" } });
    const width = document.querySelector("[data-box-width]") as unknown as HTMLInputElement;
    fireEvent.change(width as unknown as Element, { target: { value: "1400" } });
    fireEvent.blur(width as unknown as Element);
    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    const save = screen.getByRole("button", { name: "Speichern" });
    fireEvent.click(save);
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT")).toHaveLength(1));

    expect(save).toBeDisabled();
    await act(async () => { app.finishConfigPut(); });
    await waitFor(() => expect(save).toBeDisabled());
  });
});
