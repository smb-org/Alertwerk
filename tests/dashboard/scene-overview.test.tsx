import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { clearToast } from "../../src/dashboard/shell/toast";
import { getDraftSnapshot, hasDirtyDrafts } from "../../src/dashboard/shell/drafts";
import { renderSceneSection, sceneAlert } from "./scene-test-utils";

afterEach(() => { vi.unstubAllGlobals(); clearToast(); });

describe("Szenenansicht", () => {
  it("renders a Topfi widget preview inside its fixed scene frame", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));

    const topfi = await screen.findByLabelText("Topfi in der Szene");
    expect(topfi.querySelector("[data-topfi-widget-preview]")).toBeInTheDocument();
    expect(topfi.querySelector("[data-topfi-preview-avatar]")).toBeInTheDocument();
    expect(topfi.querySelector("[data-topfi-preview-subtitles]")).toHaveTextContent("Beispiel-Untertitel");
    expect(topfi.querySelector(".scene-frame-name")).toHaveTextContent("Topfi");
    expect(topfi.querySelector("[data-scene-delete]")).toBeNull();
  });

  it("renders the configured Topfi image inside its fixed scene frame", async () => {
    renderSceneSection(undefined, { topfiPreviewMediaId: 8 });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));

    const topfi = await screen.findByLabelText("Topfi in der Szene");
    expect(topfi.querySelector("[data-topfi-preview-image]")).toHaveAttribute("src", "/media/clouds");
    expect(topfi.querySelector("[data-topfi-preview-avatar]")).toBeNull();
    expect(topfi.querySelector(".scene-frame-name")).toHaveTextContent("Topfi");
    expect(topfi.querySelector("[data-scene-delete]")).toBeNull();
  });

  it("writes only the changed alert with the version captured when the field was focused", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other", revision: 5,
      doc: { ...sceneAlert().doc, frame: { w: 800, h: 400, x: 6, y: 8, sw: 50 } } }));
    const frameX = await screen.findByLabelText("Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);

    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT"))
      .toHaveLength(1), { timeout: 500 });
    const write = app.calls.find((call) => call.url.endsWith("/alerts/41") && call.method === "PUT");
    expect(app.calls.filter((call) => call.url.includes("/alerts/") && call.method === "PUT")).toHaveLength(1);
    expect(write?.body).toMatchObject({ name: "Raid", expected_revision: 3, expected_record_id: "scene-alert-record",
      doc: { frame: { w: 1920, h: 1080, x: 18, y: 0, sw: 100 } } });
    expect(app.calls.some((call) => call.url.endsWith("/topfi") && call.method === "PUT")).toBe(false);
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    await waitFor(() => expect(frameX).toHaveValue(18));
  });

  it("shows a conflict toast, reloads the alert, and never retries a stale placement", async () => {
    const app = renderSceneSection(undefined, { sceneAlertConflict: true });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frameX = await screen.findByLabelText("Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    app.refreshAlert({ ...app.latestAlert, revision: 9,
      doc: { ...app.latestAlert.doc, frame: { w: 1920, h: 1080, x: 34, y: 7, sw: 80 } } });
    fireEvent.blur(frameX);

    await waitFor(() => expect(document.querySelector("[data-toast]")).toHaveTextContent(
      "Diese Platzierung wurde inzwischen geändert – neu geladen."));
    await waitFor(() => expect(frameX).toHaveValue(4));
    expect(app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toHaveLength(1);
    expect(app.calls.find((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")?.body)
      .toMatchObject({ expected_revision: 3, expected_record_id: "scene-alert-record" });
    expect(app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "GET")).toHaveLength(1);
    expect(app.latestAlert.doc.frame).toMatchObject({ x: 4, y: 7, sw: 80 });
  });

  it("writes only Topfi scene_place when its number field commits with Enter", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const topfiX = await screen.findByLabelText("Topfi X %");
    fireEvent.focus(topfiX);
    fireEvent.change(topfiX, { target: { value: "50" } });
    fireEvent.keyDown(topfiX, { key: "Enter" });

    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "PUT"))
      .toHaveLength(1));
    const write = app.calls.find((call) => call.url.endsWith("/topfi") && call.method === "PUT");
    expect(write?.body).toEqual({ scene_place: { x: 50 },
      expected_scene_place: { x: 64.84, y: 28.52, sw: 26.56 } });
    expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(false);
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  });

  it("rejects a Topfi coordinate edit when the captured scene placement has changed", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const topfiX = await screen.findByLabelText("Topfi X %");
    fireEvent.focus(topfiX);
    fireEvent.change(topfiX, { target: { value: "50" } });
    app.remoteUpdateTopfi({ ...app.latestTopfi,
      scene_place: { scene: { w: 1920, h: 1080 }, x: 60, y: 40, sw: 20 } });
    fireEvent.keyDown(topfiX, { key: "Enter" });

    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "GET")).toHaveLength(2));
    expect(topfiX).toHaveValue(60);
    const write = app.calls.find((call) => call.url.endsWith("/topfi") && call.method === "PUT");
    expect(write?.body).toEqual({ scene_place: { x: 50 },
      expected_scene_place: { x: 64.84, y: 28.52, sw: 26.56 } });
    expect(app.latestTopfi.scene_place).toMatchObject({ x: 60, y: 40, sw: 20 });
  });

  it("blocks opening during a placement save and keeps a dirty editor on its base revision", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frameX = await screen.findByLabelText("Raid X %");
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other", revision: 5,
      doc: { ...sceneAlert().doc, frame: { w: 800, h: 400, x: 6, y: 8, sw: 50 } } }));
    await waitFor(() => expect(document.querySelector('[data-scene-open="42"]')).not.toBeNull());
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));

    const open = document.querySelector<HTMLButtonElement>('[data-scene-open="41"]')!;
    const otherOpen = document.querySelector<HTMLButtonElement>('[data-scene-open="42"]')!;
    expect(open).toHaveAttribute("aria-disabled", "true");
    expect(open).not.toBeDisabled();
    expect(otherOpen).not.toHaveAttribute("aria-disabled");
    expect(otherOpen).toBeEnabled();
    fireEvent.click(open);
    expect(document.querySelector("[data-editor-workspace]")).toHaveAttribute("hidden");
    fireEvent.click(otherOpen);
    expect(document.querySelector("[data-editor-workspace]")).not.toHaveAttribute("hidden");
    expect(document.querySelector("[data-editor-alert-id]")).toHaveAttribute("data-editor-alert-id", "42");
    fireEvent.click(screen.getByRole("button", { name: "← Alerts" }));
    expect(document.querySelector("[data-editor-workspace]")).toHaveAttribute("hidden");

    await act(async () => { app.finishAlertPlacementWrite(); });
    await waitFor(() => expect(open).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(open);
    const name = document.querySelector<HTMLInputElement>("[data-alert-name]")!;
    fireEvent.change(name, { target: { value: "Raid Entwurf" } });
    fireEvent.click(screen.getByText("Rahmen"));
    fireEvent.change(document.querySelector("[data-frame-preset]") as unknown as Element, { target: { value: "custom" } });
    fireEvent.change(document.querySelector("[data-frame-width]") as unknown as Element, { target: { value: "800" } });
    app.refreshAlert({ ...app.latestAlert, revision: 5,
      doc: { ...app.latestAlert.doc, frame: { w: 1920, h: 1080, x: 25, y: 0, sw: 75 } } });

    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT"))
      .toHaveLength(2));
    const editorSave = app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")[1];
    expect(editorSave?.body).toMatchObject({ name: "Raid Entwurf", expected_revision: 4,
      doc: { frame: { w: 800, x: 18, y: 0, sw: 100 } } });
    expect(name).toHaveValue("Raid Entwurf");
    expect(document.querySelector("[data-frame-width]")).toHaveValue(800);
    expect(await screen.findByText("Dieser Alert wurde zwischenzeitlich geändert. Lade die aktuelle Version neu.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Neu laden und vergleichen" })).toBeInTheDocument();
  });

  it("shows and clears the retained draft conflict action when its draft is replaced", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frameX = await screen.findByLabelText("Raid X %");
    fireEvent.click(document.querySelector('[data-scene-open="41"]')!);
    const name = document.querySelector<HTMLInputElement>("[data-alert-name]")!;
    fireEvent.change(name, { target: { value: "Raid Entwurf" } });
    fireEvent.click(screen.getByText("Rahmen"));
    fireEvent.change(document.querySelector("[data-frame-preset]") as unknown as Element, { target: { value: "custom" } });
    const frameWidth = document.querySelector<HTMLInputElement>("[data-frame-width]")!;
    fireEvent.change(frameWidth, { target: { value: "800" } });

    app.setActive(false);
    await waitFor(() => expect(document.querySelector("[data-editor-workspace]")).toHaveAttribute("hidden"));
    app.setActive(true);
    await waitFor(() => expect(frameX).toBeEnabled());
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));
    await act(async () => { app.finishAlertPlacementWrite(); });

    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toHaveLength(2));
    expect(screen.getByText("Dieser Alert wurde zwischenzeitlich geändert. Lade die aktuelle Version neu.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Neu laden" })).toBeInTheDocument();
    expect(document.querySelector("[data-editor-workspace]")).toHaveAttribute("hidden");
    expect(name).toHaveValue("Raid Entwurf");
    expect(frameWidth).toHaveValue(800);
    const undo = document.querySelector<HTMLButtonElement>("[data-editor-undo]")!;
    expect(undo).toBeEnabled();
    fireEvent.click(undo);
    expect(name).toHaveValue("Raid Entwurf");
    expect(frameWidth).toHaveValue(1920);

    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other", revision: 5 }));
    vi.stubGlobal("confirm", () => true);
    fireEvent.click(screen.getByRole("button", { name: "Übersicht" }));
    await waitFor(() => expect(document.querySelector('[data-alert-open="42"]')).not.toBeNull());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-alert-open="42"]')!);
    await waitFor(() => expect(document.querySelector("[data-editor-alert-id]")).toHaveAttribute("data-editor-alert-id", "42"));
    expect(screen.queryByRole("button", { name: "Neu laden" })).not.toBeInTheDocument();
    expect(document.querySelector<HTMLInputElement>("[data-alert-name]")).toHaveValue("Other");
  });

  it("does not cancel another alert detail reload when a placement is saved", async () => {
    const app = renderSceneSection();
    const other = sceneAlert({ id: 42, record_id: "other-record", name: "Other", revision: 5 });
    app.addAlert(other);
    app.deferAlertDetailRead(42);
    const detailRead = app.client.fetchQuery({
      queryKey: keys.alerts("scene-channel", 42),
      queryFn: async ({ signal }) => {
        const response = await fetch("/api/c/scene-channel/alerts/42", { signal });
        return response.json() as Promise<typeof other>;
      }, staleTime: 0
    }).catch(() => undefined);
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/alerts/42") && call.method === "GET")).toHaveLength(1));

    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frameX = await screen.findByLabelText("Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.latestAlert.revision).toBe(4));

    try {
      expect(app.detailReadAborted).toBe(false);
    } finally {
      await act(async () => { app.finishAlertDetailRead(); });
    }
    const loaded = await detailRead;
    expect(loaded).toMatchObject({ id: 42, revision: 5 });
  });

  it("clears a transient drag preview when that same placement starts saving", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frameX = await screen.findByLabelText("Raid X %");
    const frameY = await screen.findByLabelText("Raid Y %");
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const frame = document.querySelector<HTMLElement>('[data-scene-id="41"]')!;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });
    const pointer = (type: string, target: HTMLElement, x: number) => {
      const event = new window.Event(type, { bubbles: true }) as unknown as Event;
      Object.defineProperties(event, { pointerId: { value: 9 }, clientX: { value: x }, clientY: { value: 100 }, altKey: { value: false } });
      target.dispatchEvent(event);
    };

    act(() => { pointer("pointerdown", frame, 100); pointer("pointermove", stage, 250); });
    expect(frame.style.left).toBe("14.84%");
    expect(stage.querySelectorAll(".snap-guide").length).toBeGreaterThan(0);
    fireEvent.focus(frameX);
    fireEvent.change(frameY, { target: { value: "18" } });
    fireEvent.blur(frameY);

    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));
    expect(frame.style.left).toBe("0%");
    expect(frame.style.top).toBe("18%");
    expect(stage.querySelector("[data-scene-guides]")?.childElementCount).toBe(0);
    act(() => { pointer("pointermove", stage, 250); });
    expect(frame.style.left).toBe("0%");
    expect(frame.style.top).toBe("18%");
    act(() => { pointer("pointerup", stage, 250); });
    expect(app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toHaveLength(1);
    await act(async () => { app.finishAlertPlacementWrite(); });
  });

  it("cancels an older alerts read before caching a saved placement", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    app.deferNextAlertsRefetch();
    void app.client.refetchQueries({ queryKey: ["c", "scene-channel", "alerts"] });
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/alerts") && call.method === "GET")).toHaveLength(2));

    const frameX = await screen.findByLabelText("Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.latestAlert.revision).toBe(4));
    await act(async () => { app.finishAlertsRefetch(); });

    expect(app.client.getQueryData<{ alerts: Array<{ revision: number; doc: { frame?: { x: number } } }> }>(
      ["c", "scene-channel", "alerts"])?.alerts[0]).toMatchObject({ revision: 4, doc: { frame: { x: 18 } } });
  });

  it("keeps a placement gesture active while another placement finishes", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frameX = await screen.findByLabelText("Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));

    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const topfi = screen.getByLabelText("Topfi in der Szene");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });
    const pointer = (type: string, target: HTMLElement, x: number) => {
      const event = new window.Event(type, { bubbles: true }) as unknown as Event;
      Object.defineProperties(event, { pointerId: { value: 7 }, clientX: { value: x }, clientY: { value: 100 }, altKey: { value: true } });
      target.dispatchEvent(event);
    };

    act(() => { pointer("pointerdown", topfi, 100); pointer("pointermove", stage, 150); });
    await act(async () => { app.finishAlertPlacementWrite(); });
    expect(topfi.style.left).toBe("69.84%");
    act(() => { pointer("pointerup", stage, 150); });

    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/topfi") && call.method === "PUT")).toBe(true));
    expect(app.calls.find((call) => call.url.endsWith("/topfi") && call.method === "PUT")?.body)
      .toMatchObject({ scene_place: { x: 69.84 }, expected_scene_place: { x: 64.84, y: 28.52, sw: 26.56 } });
  });

  it("keeps pending placement autosaves in save status and unload protection", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frameX = await screen.findByLabelText("Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);

    await waitFor(() => expect(screen.getByText("Speichert …")).toBeInTheDocument());
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(true);
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    await act(async () => { app.finishAlertPlacementWrite(); });
    await waitFor(() => expect(screen.getByText("Alle Änderungen gespeichert")).toBeInTheDocument());
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false);
  });

  it("does not save an untouched rounded Topfi value when the field loses focus", async () => {
    const app = renderSceneSection(undefined, { topfiPlace: { x: 4.125, y: 28.52, sw: 26.56 } });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const topfiX = await screen.findByLabelText("Topfi X %");
    expect(topfiX).toHaveValue(4.13);
    fireEvent.focus(topfiX);
    fireEvent.blur(topfiX);

    expect(app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "PUT")).toHaveLength(0);
    expect(topfiX).toHaveValue(4.13);
  });

  it("resets a clamped no-op Topfi coordinate to its saved value", async () => {
    const app = renderSceneSection(undefined, { topfiPlace: { x: 0, y: 28.52, sw: 26.56 } });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const topfiX = await screen.findByLabelText("Topfi X %");
    fireEvent.focus(topfiX);
    fireEvent.change(topfiX, { target: { value: "-25" } });
    fireEvent.blur(topfiX);

    expect(topfiX).toHaveValue(0);
    expect(app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "PUT")).toHaveLength(0);
  });

  it("disables placement controls and Öffnen for the row while its placement save is pending", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other", revision: 5,
      doc: { ...sceneAlert().doc, frame: { w: 800, h: 400, x: 6, y: 8, sw: 50 } } }));
    await waitFor(() => expect(document.querySelector('[data-scene-open="42"]')).not.toBeNull());
    const frameX = await screen.findByLabelText("Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));

    const row = frameX.closest(".scene-list-row");
    expect(row).not.toHaveAttribute("aria-disabled");
    expect(row).toHaveClass("is-disabled");
    expect(row?.querySelector("[data-scene-placement-controls]")).toHaveAttribute("aria-disabled", "true");
    expect(frameX).toBeDisabled();
    expect(screen.getByLabelText("Raid in der Szene")).toHaveAttribute("aria-disabled", "true");
    const open = document.querySelector<HTMLButtonElement>('[data-scene-open="41"]')!;
    const otherOpen = document.querySelector<HTMLButtonElement>('[data-scene-open="42"]')!;
    expect(open).toHaveAttribute("aria-disabled", "true");
    expect(open.closest(".scene-list-row")).not.toHaveAttribute("aria-disabled");
    expect(otherOpen).not.toHaveAttribute("aria-disabled");
    expect(otherOpen).toBeEnabled();
    fireEvent.click(open);
    expect(document.querySelector("[data-editor-workspace]")).toHaveAttribute("hidden");
    fireEvent.click(otherOpen);
    expect(document.querySelector("[data-editor-workspace]")).not.toHaveAttribute("hidden");
    expect(document.querySelector("[data-editor-alert-id]")).toHaveAttribute("data-editor-alert-id", "42");
    fireEvent.click(screen.getByRole("button", { name: "← Alerts" }));
    expect(document.querySelector("[data-editor-workspace]")).toHaveAttribute("hidden");

    await act(async () => { app.finishAlertPlacementWrite(); });
    await waitFor(() => expect(open).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(open);
    expect(document.querySelector("[data-editor-workspace]")).not.toHaveAttribute("hidden");
    expect(document.querySelector("[data-editor-alert-id]")).toHaveAttribute("data-editor-alert-id", "41");
  });

  it("disables scene placement edits until config is loaded", async () => {
    const app = renderSceneSection(undefined, { deferConfig: true, sceneSize: { w: 1200, h: 800 } });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frameX = await screen.findByLabelText("Raid X %");
    expect(frameX).toBeDisabled();
    expect(document.querySelector(".scene-hint")).toHaveTextContent("Lädt …");

    app.finishConfigLoad();
    await waitFor(() => expect(frameX).toBeEnabled());
  });

  it("waits for alerts and Topfi before enabling scene placement edits", async () => {
    const app = renderSceneSection(undefined, { deferAlerts: true, deferTopfi: true,
      topfiPlace: { x: 42, y: 18, sw: 22 } });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const topfiX = screen.getByLabelText("Topfi X %");
    expect(topfiX).toBeDisabled();
    expect(document.querySelector(".scene-hint")).toHaveTextContent("Lädt …");

    app.finishAlertsLoad();
    const frameX = await screen.findByLabelText("Raid X %");
    expect(frameX).toBeDisabled();
    expect(topfiX).toBeDisabled();
    app.finishTopfiLoad();
    await waitFor(() => expect(frameX).toBeEnabled());
    expect(topfiX).toBeEnabled();
    expect(topfiX).toHaveValue(42);
  });

  it("refetches every scene dependency when Erneut laden is selected", async () => {
    const app = renderSceneSection(undefined, { failFirstAlerts: true, failFirstConfig: true, failFirstTopfi: true });
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    await screen.findByRole("button", { name: "Erneut laden" });
    const before = {
      alerts: app.calls.filter((call) => call.url.endsWith("/alerts") && call.method === "GET").length,
      config: app.calls.filter((call) => call.url.endsWith("/config") && call.method === "GET").length,
      topfi: app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "GET").length
    };

    fireEvent.click(screen.getByRole("button", { name: "Erneut laden" }));
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/alerts") && call.method === "GET").length)
      .toBeGreaterThan(before.alerts));
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "GET").length)
      .toBeGreaterThan(before.config));
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "GET").length)
      .toBeGreaterThan(before.topfi));
    await waitFor(() => expect(screen.getByLabelText("Raid X %")).toBeEnabled());
  });

  it("keeps slow pointer movement cumulative while snapping scene frames", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    expect(await screen.findByLabelText("Raid in der Szene")).toBeInTheDocument();
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const frame = document.querySelector<HTMLElement>('[data-scene-id="41"]')!;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });
    const pointer = (type: string, target: HTMLElement, x: number) => {
      const event = new window.Event(type, { bubbles: true }) as unknown as Event;
      Object.defineProperties(event, { pointerId: { value: 1 }, clientX: { value: x }, clientY: { value: 100 }, altKey: { value: false } });
      target.dispatchEvent(event);
    };

    act(() => {
      pointer("pointerdown", frame, 100);
      pointer("pointermove", stage, 104);
      pointer("pointermove", stage, 108);
      pointer("pointermove", stage, 112);
      pointer("pointerup", stage, 112);
    });

    await waitFor(() => expect(frame.style.left).toBe("1.2%"));
    await waitFor(() => expect(app.latestAlert.doc.frame?.x).toBe(1.2));
  });

  it("ends a scene drag released outside the stage before later pointer movement", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    await screen.findByLabelText("Raid in der Szene");
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const frame = document.querySelector<HTMLElement>('[data-scene-id="41"]')!;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });
    const pointer = (type: string, target: HTMLElement, x: number) => {
      const event = new window.Event(type, { bubbles: true }) as unknown as Event;
      Object.defineProperties(event, { pointerId: { value: 1 }, clientX: { value: x }, clientY: { value: 100 }, altKey: { value: true } });
      target.dispatchEvent(event);
    };

    act(() => {
      pointer("pointerdown", frame, 995);
      pointer("pointermove", document.body, 1010);
      pointer("pointerup", document.body, 1010);
      pointer("pointermove", stage, 990);
    });

    await waitFor(() => expect(frame.style.left).toBe("1.5%"));
    await waitFor(() => expect(app.latestAlert.doc.frame?.x).toBe(1.5));
  });

  it("opens a scene alert on desktop double-click after pointer down", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frame = await screen.findByLabelText("Raid in der Szene");
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const capture = vi.fn();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(stage, "setPointerCapture", { configurable: true, value: capture });
    const pointer = (type: string, target: HTMLElement) => {
      const event = new window.Event(type, { bubbles: true }) as unknown as Event;
      Object.defineProperties(event, { pointerId: { value: 1 }, clientX: { value: 20 }, clientY: { value: 20 }, altKey: { value: false } });
      target.dispatchEvent(event);
    };
    act(() => { pointer("pointerdown", frame); pointer("pointerup", stage); });
    fireEvent.doubleClick(capture.mock.calls.length ? stage : frame);

    expect(document.querySelector("[data-editor-workspace]")).not.toHaveAttribute("hidden");
  });

  it("keeps an editor undo from changing an already saved scene frame", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Szene" }));
    const frameX = await screen.findByLabelText("Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.latestAlert.doc.frame?.x).toBe(18));
    fireEvent.click(screen.getByRole("button", { name: "Öffnen" }));
    const name = document.querySelector<HTMLInputElement>("[data-alert-name]")!;
    fireEvent.change(name, { target: { value: "Raid neu" } });
    const undo = screen.getByRole("button", { name: "Rückgängig" });
    await waitFor(() => expect(undo).toBeEnabled());
    fireEvent.click(undo);
    expect(name).toHaveValue("Raid");
    fireEvent.click(screen.getByRole("button", { name: /Alerts/ }));
    fireEvent.click(screen.getByRole("button", { name: "Szene" }));
    await waitFor(() => expect(screen.getByLabelText("Raid X %")).toHaveValue(18));
    expect(app.latestAlert.doc.frame?.x).toBe(18);
  });

  it("does not replace a new alert draft when the failed alert list later recovers", async () => {
    const app = renderSceneSection(undefined, { failFirstAlerts: true });
    await screen.findByText("Alerts konnten nicht geladen werden.");
    fireEvent.click(screen.getByRole("button", { name: "+ Alert" }));
    const name = document.querySelector<HTMLInputElement>("[data-alert-name]")!;
    fireEvent.change(name, { target: { value: "Eigener Entwurf" } });
    act(() => app.recoverAlerts());

    await waitFor(() => expect(name).toHaveValue("Eigener Entwurf"));
  });
});
