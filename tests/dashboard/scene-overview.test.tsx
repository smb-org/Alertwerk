import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import * as editorPreview from "../../src/dashboard/editor/preview";
import { clearToast } from "../../src/dashboard/shell/toast";
import { getDraftSnapshot, hasDirtyDrafts } from "../../src/dashboard/shell/drafts";
import { cropFrameToContentDetailed } from "../../src/editor";
import { validateComposition } from "../../src/shared/compose";
import { renderSceneSection, sceneAlert } from "./scene-test-utils";

let previewRectDescriptor: PropertyDescriptor | undefined;
let clientWidthDescriptor: PropertyDescriptor | undefined;
let clientHeightDescriptor: PropertyDescriptor | undefined;
let clipboardDescriptor: PropertyDescriptor | undefined;
let execCommandDescriptor: PropertyDescriptor | undefined;

afterEach(() => {
  if (previewRectDescriptor) Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", previewRectDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
  if (clientWidthDescriptor) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidthDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  if (clientHeightDescriptor) Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeightDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
  previewRectDescriptor = undefined;
  clientWidthDescriptor = undefined;
  clientHeightDescriptor = undefined;
  clipboardDescriptor = undefined;
  execCommandDescriptor = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearToast();
});

function showTilePreviews(selector = ".alert-preview"): void {
  previewRectDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");
  clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", { configurable: true, value(this: HTMLElement) {
    if (this.matches(selector)) return { x: 0, y: 0, left: 0, top: 0, right: 360, bottom: 203,
      width: 360, height: 203, toJSON: () => ({}) };
    return previewRectDescriptor?.value?.call(this) ?? { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0,
      width: 0, height: 0, toJSON: () => ({}) };
  } });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return (this as HTMLElement).matches(selector) ? 360 : 0;
  } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() {
    return (this as HTMLElement).matches(selector) ? 203 : 0;
  } });
}

/** Wählt ein Ziel in der Liste und liefert dessen Feld aus der Wertefläche. */
async function selectedField(target: number | "topfi", label: string): Promise<HTMLElement> {
  const row = await waitFor(() => {
    const element = document.querySelector<HTMLElement>(`.scene-list-row[data-target-id="${String(target)}"]`);
    expect(element).not.toBeNull();
    return element!;
  });
  fireEvent.click(row);
  return screen.findByLabelText(label);
}

describe("Szenenansicht", () => {
  it("exposes scene placement readiness while configuration is still loading", async () => {
    const app = renderSceneSection(undefined, { deferConfig: true });
    const status = document.querySelector<HTMLElement>(".scene-placement-status");
    expect(status).toHaveAttribute("data-scene-placement-ready", "false");

    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/config"))).toBe(true));
    await act(async () => { app.finishConfigLoad(); });
    await waitFor(() => expect(status).toHaveAttribute("data-scene-placement-ready", "true"));
  });

  it("rendert die Alert- und Topfi-Kacheln mit der gespeicherten Szenengröße", async () => {
    showTilePreviews();
    renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));

    const tileCanvas = await screen.findByLabelText("Vorschau: Raid").then((preview) =>
      preview.querySelector<HTMLElement>(".alert-preview-canvas")!);
    expect(tileCanvas.style.width).toBe("1920px");
    expect(tileCanvas.style.height).toBe("1080px");
    expect(document.querySelector<HTMLElement>("[data-topfi-tile] .alert-preview"))
      .toHaveStyle({ aspectRatio: "1920 / 1080" });
  });

  it("keeps Alerts limited to the tile grid and create action", async () => {
    renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });

    const alertsPanel = document.querySelector<HTMLElement>('[data-panel="alerts"]');
    expect(alertsPanel).not.toBeNull();
    expect(alertsPanel?.querySelector("[data-alert-view]")).toBeNull();
    expect(alertsPanel?.querySelector("[data-box-settings]")).toBeNull();
    expect(alertsPanel?.querySelector("[data-overlay-url], [data-copy-overlay-url]")).toBeNull();
    expect(alertsPanel?.querySelector("[data-alert-list]")).toBeVisible();
    expect(screen.getByRole("button", { name: "Neuer Alert" })).toBeVisible();
  });

  it("shows scene autosave status without draft actions until the format is changed", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));

    expect(screen.getByText("Alle Änderungen gespeichert")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Verwerfen" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Speichern" })).not.toBeInTheDocument();

    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    expect(screen.getByRole("button", { name: "Verwerfen" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeVisible();
  });

  it.each(["Speichern", "Verwerfen"] as const)("keeps a hidden alert draft intact when Szene uses %s", async (action) => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    const alertName = screen.getByRole("textbox", { name: "Alert-Name" });
    fireEvent.change(alertName, { target: { value: "Raid Entwurf" } });

    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    fireEvent.click(screen.getByRole("button", { name: action }));

    if (action === "Speichern") {
      await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/config") && call.method === "PUT")).toBe(true));
      expect(app.calls.filter((call) => call.url.includes("/alerts/") && call.method === "PUT")).toHaveLength(0);
    } else {
      expect(document.querySelector("[data-box-preset]")).toHaveValue("16:9");
    }

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    expect(alertName).toHaveValue("Raid Entwurf");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeVisible();
  });

  it("öffnet den behaltenen Alert-Entwurf nach der Rückkehr aus Szene direkt wieder", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Alert-Name" }), { target: { value: "Raid Entwurf" } });
    fireEvent.click(screen.getByText("Rahmen"));
    fireEvent.click(screen.getByText("Alert-Box"));
    fireEvent.click(screen.getByRole("button", { name: "In Szene ändern" }));

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));

    expect(document.querySelector("[data-editor-workspace]")).not.toHaveAttribute("hidden");
    expect(document.querySelector("[data-alert-name]")).toHaveValue("Raid Entwurf");
    expect(document.body).toHaveAttribute("data-editor-open", "true");
  });

  it("setzt beim erneuten Öffnen desselben Alerts einen ungespeicherten Entwurf fort", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Alert-Name" }), { target: { value: "Raid Entwurf" } });
    fireEvent.click(screen.getByText("Rahmen"));
    fireEvent.click(screen.getByText("Alert-Box"));
    fireEvent.click(screen.getByRole("button", { name: "In Szene ändern" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Szene" })).toHaveAttribute("aria-selected", "true"));

    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal("confirm", confirm);
    fireEvent.click(document.querySelector('[data-scene-open="41"]')!);

    expect(screen.getByRole("tab", { name: "Alerts" })).toHaveAttribute("aria-selected", "true");
    expect(confirm).not.toHaveBeenCalled();
    expect(document.querySelector("[data-alert-name]")).toHaveValue("Raid Entwurf");
  });

  it.each(["Speichern", "Verwerfen"] as const)("keeps the Szene box draft intact when Alerts uses %s", async (action) => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Alert-Name" }), { target: { value: "Raid Entwurf" } });

    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(screen.getByRole("button", { name: action }));

    if (action === "Speichern") {
      await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));
      expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT")).toHaveLength(0);
    } else {
      fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
      expect(screen.getByRole("textbox", { name: "Alert-Name" })).toHaveValue("Raid");
    }

    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    expect(document.querySelector("[data-box-preset]")).toHaveValue("9:16");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeVisible();
  });

  it("discards scene-size drafts from the latest cached configuration", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "4:1" } });
    app.remoteUpdateConfig({ config: { alert_box: { preset: "9:16", w: 1080, h: 1920 } }, block_terms: [], revision: 2 });

    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(document.querySelector("[data-box-preset]")).toHaveValue("9:16");
    expect(document.querySelector("[data-scene-stage]")).toHaveStyle({ aspectRatio: "1080 / 1920" });
    expect(screen.queryByRole("button", { name: "Speichern" })).not.toBeInTheDocument();

    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "4:1" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/config") && call.method === "PUT")).toBe(true));
    expect(app.calls.find((call) => call.url.endsWith("/config") && call.method === "PUT")?.body)
      .toMatchObject({ expected_revision: 2, alert_box: { preset: "4:1", w: 1600, h: 400 } });
  });

  it("uses an accessible eye and eye-off icon for placement visibility", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));

    const hide = await screen.findByRole("button", { name: "Raid in der Szene ausblenden" });
    expect(hide).toHaveAttribute("aria-pressed", "false");
    expect(hide.querySelector("svg")).toBeInTheDocument();
    const eye = hide.querySelector("svg path")?.getAttribute("d");
    fireEvent.click(hide);

    const show = await screen.findByRole("button", { name: "Raid in der Szene einblenden" });
    expect(show).toHaveAttribute("aria-pressed", "true");
    expect(show.querySelector("svg path")?.getAttribute("d")).not.toBe(eye);
  });

  it("zeigt nur den Fokus vollständig und die anderen Platzierungen als Umrisse", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(document.querySelector('[data-target-id="42"]')).not.toBeNull());

    const raid = await screen.findByLabelText("Raid in der Szene");
    const other = await screen.findByLabelText("Other in der Szene");
    const topfi = await screen.findByLabelText("Topfi in der Szene");
    expect(raid.querySelector(".scene-frame-preview")).toBeInTheDocument();
    expect(other.querySelector(".scene-frame-preview")).not.toBeInTheDocument();
    expect(document.querySelector('[data-scene-label="42"]')).toHaveTextContent("Other");
    expect(topfi.querySelector("[data-topfi-widget-preview]")).not.toBeInTheDocument();
    expect(document.querySelector('[data-scene-id="41"]')).toHaveStyle({ zIndex: "10" });
    expect(document.querySelector('[data-scene-id="42"]')).toHaveClass("is-outline");
    expect(document.querySelector('[data-scene-id="41"]')).toHaveClass("is-selected");
    expect(document.querySelector('[data-scene-id="42"] .scene-resize-handle')).toBeNull();
    expect(document.querySelector('.scene-list-row[data-target-id="41"]')).toHaveAttribute("aria-current", "true");

    fireEvent.click(document.querySelector('.scene-list-row[data-target-id="42"]')!);
    expect(other.querySelector(".scene-frame-preview")).toBeInTheDocument();
    expect(raid.querySelector(".scene-frame-preview")).not.toBeInTheDocument();
    expect(document.querySelector('.scene-list-row[data-target-id="42"]')).toHaveAttribute("aria-current", "true");
  });

  it("übernimmt die Sichtbarkeit nicht auf einen Alert mit wiederverwendeter ID", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.click(await screen.findByRole("button", { name: "Raid in der Szene ausblenden" }));
    expect(document.querySelector('.scene-frame[data-scene-id="41"]')).toBeNull();

    act(() => app.removeAlert(41));
    await waitFor(() => expect(document.querySelector('[data-target-id="41"]')).toBeNull());
    act(() => app.addAlert(sceneAlert({ id: 41, record_id: "replacement-record", name: "Ersatz" })));

    expect(await screen.findByRole("button", { name: "Ersatz in der Szene ausblenden" })).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector('[data-scene-id="41"]')).toBeInTheDocument();
  });

  it("öffnet die Szene mit einem vorgewählten Ziel", async () => {
    renderSceneSection(undefined, { selectedTarget: "topfi" });
    await screen.findByLabelText("Topfi in der Szene");

    expect(screen.getByRole("tab", { name: "Szene" })).toHaveAttribute("aria-selected", "true");
    expect(document.querySelector('.scene-list-row[data-target-id="topfi"]')).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText("Topfi in der Szene").querySelector("[data-topfi-widget-preview]")).toBeInTheDocument();
  });

  it("berechnet neue Alert-Rahmen gegen die gespeicherte Szenengröße bei einem offenen Szenengrößen-Entwurf", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));

    fireEvent.click(screen.getByText("Rahmen"));
    fireEvent.change(document.querySelector("[data-frame-preset]")!, { target: { value: "banner" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(app.latestAlert.doc.frame).toMatchObject({ w: 800, h: 200 }));
    expect(app.latestAlert.doc.frame?.sw).toBeCloseTo(41.67, 1);
    expect(screen.getByText("Szenengröße noch nicht gespeichert")).toBeVisible();
    expect(app.calls.filter((call) => call.url.endsWith("/config") && call.method === "PUT")).toHaveLength(0);
  });

  it("öffnet einen Alert-Entwurf nach Abschluss eines älteren Saves erneut", async () => {
    const app = renderSceneSection(undefined, { deferEditorAlertSave: true });
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Alert-Name" }), { target: { value: "Eingereichter Entwurf" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));

    fireEvent.change(screen.getByRole("textbox", { name: "Alert-Name" }), { target: { value: "Spätere Änderung" } });
    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Szene" })).toHaveAttribute("aria-selected", "true"));
    await act(async () => { app.finishEditorAlertSave(); });
    await waitFor(() => expect(app.latestAlert.name).toBe("Eingereichter Entwurf"));

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));

    expect(document.querySelector("[data-editor-workspace]")).not.toHaveAttribute("hidden");
    expect(document.querySelector("[data-alert-name]")).toHaveValue("Spätere Änderung");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeVisible();
  });

  it.each(["busy", "budget_exhausted"] as const)("zeigt Topfi als ausgelastet bei Statusgrund %s", async (reason) => {
    renderSceneSection(undefined, { topfiStatusReady: false, topfiStatusReason: reason });
    const topfi = document.querySelector<HTMLElement>("[data-topfi-tile]");
    expect(topfi).not.toBeNull();
    await waitFor(() => expect(topfi!.querySelector(".topfi-tile-hint")).toHaveTextContent("Topfi ausgelastet"));
  });

  it("zeigt einen ungeprüften Topfi-Status in der Szenenkachel ausdrücklich an", async () => {
    renderSceneSection(undefined, { topfiStatusUnchecked: true });
    const topfi = document.querySelector<HTMLElement>("[data-topfi-tile]");
    expect(topfi).not.toBeNull();
    await waitFor(() => expect(topfi!.querySelector(".topfi-tile-hint")).toHaveTextContent("Noch nicht geprüft"));
  });

  it("zeigt einen fehlgeschlagenen Topfi-Statusabruf trotz gecachtem Ready-Status", async () => {
    const app = renderSceneSection(undefined, { topfiStatusReady: true });
    await screen.findByRole("button", { name: "Raid öffnen" });
    const topfi = await waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-topfi-tile]");
      if (!element) throw new Error("Topfi tile is not mounted.");
      return element;
    });
    await waitFor(() => expect(topfi.querySelector(".topfi-tile-hint")).toHaveTextContent("Widget bereit"));

    app.failNextTopfiStatus();
    await act(async () => { await app.client.refetchQueries({ queryKey: keys.topfiStatus("scene-channel") }); });

    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/topfi/status") && call.method === "GET")).toHaveLength(2));
    await waitFor(() => expect(topfi.querySelector(".topfi-tile-hint")).toHaveTextContent("Status nicht abrufbar"));
  });

  it("öffnet den Konflikthinweis auch wenn der Alert-Editor erst nach dem Konflikt geöffnet wird", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    app.remoteUpdateConfig({ config: { alert_box: { preset: "1:1", w: 1080, h: 1080 } }, block_terms: [], revision: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(document.querySelector("[data-box-conflict-overview]")).not.toHaveAttribute("hidden"));

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));

    expect(document.querySelector<HTMLDetailsElement>(".box-settings-editor")?.open).toBe(true);
    expect(document.querySelector("[data-box-conflict-editor]")).toBeVisible();
  });

  it("scrolls Topfi into view with nearest alignment when opening it from the tile", async () => {
    renderSceneSection();
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]");
    expect(stage).not.toBeNull();
    let visible = false;
    const scrollIntoView = vi.fn(() => { visible = true; });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 768 });
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => {
      const top = visible ? 120 : 820;
      return { x: 300, y: top, left: 300, top, right: 900, bottom: top + 338, width: 600, height: 338, toJSON: () => ({}) };
    } });
    Object.defineProperty(stage, "scrollIntoView", { configurable: true, value: scrollIntoView });

    fireEvent.click(await screen.findByRole("button", { name: "Topfi in der Szene platzieren" }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" }));
    expect(document.querySelector("[data-scene-topfi]")).toHaveFocus();
  });

  it("does not scroll the stage when opening Topfi while the stage is already visible", async () => {
    renderSceneSection();
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]");
    expect(stage).not.toBeNull();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 300, y: 120, left: 300, top: 120, right: 900, bottom: 458, width: 600, height: 338, toJSON: () => ({})
    }) });
    const scrollIntoView = vi.fn();
    Object.defineProperty(stage, "scrollIntoView", { configurable: true, value: scrollIntoView });
    const sideNav = document.createElement("aside");
    sideNav.className = "side-nav";
    const tabs = document.createElement("div");
    tabs.setAttribute("role", "tablist");
    sideNav.appendChild(tabs);
    document.body.appendChild(sideNav);
    Object.defineProperty(tabs, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 180, bottom: 500, width: 180, height: 500, toJSON: () => ({})
    }) });

    fireEvent.click(await screen.findByRole("button", { name: "Topfi in der Szene platzieren" }));
    await waitFor(() => expect(document.querySelector("[data-scene-topfi]")).toHaveFocus());
    expect(scrollIntoView).not.toHaveBeenCalled();
    sideNav.remove();
  });

  it("wechselt mit Alt-Klick durch übereinanderliegende Treffer", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    app.addAlert(sceneAlert({ id: 43, record_id: "third-record", name: "Third" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(document.querySelector('[data-target-id="43"]')).not.toBeNull());
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });
    const target = document.querySelector<HTMLElement>('[data-scene-id="41"]')!;

    fireEvent.click(target, { altKey: true, clientX: 500, clientY: 250 });
    expect(document.querySelector('.scene-list-row[data-target-id="43"]')).toHaveAttribute("aria-current", "true");
    fireEvent.click(document.querySelector<HTMLElement>('[data-scene-id="43"]')!, { altKey: true, clientX: 500, clientY: 250 });
    expect(document.querySelector('.scene-list-row[data-target-id="42"]')).toHaveAttribute("aria-current", "true");
    fireEvent.click(document.querySelector<HTMLElement>('[data-scene-id="42"]')!, { altKey: true, clientX: 500, clientY: 250 });
    expect(document.querySelector('.scene-list-row[data-target-id="41"]')).toHaveAttribute("aria-current", "true");
  });

  it("verschiebt den Fokus nach Alt-Klick auf das neue Szenenziel", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    app.addAlert(sceneAlert({ id: 43, record_id: "third-record", name: "Third" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(document.querySelector('[data-target-id="43"]')).not.toBeNull());
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });

    fireEvent.click(document.querySelector<HTMLElement>('[data-scene-id="41"]')!, {
      altKey: true, clientX: 500, clientY: 250
    });

    const nextTarget = document.querySelector<HTMLElement>('[data-scene-id="43"]')!;
    expect(nextTarget).toHaveAttribute("aria-label", "Third in der Szene");
    expect(document.activeElement).toBe(nextTarget);
    fireEvent.keyDown(nextTarget, { key: "ArrowRight" });
    await waitFor(() => expect(app.calls.find((call) => call.url.endsWith("/alerts/43") && call.method === "PUT")?.body)
      .toMatchObject({ doc: { frame: { x: 0.5 } } }));
  });

  it("wechselt mit einer Alt-Geste unter der Bewegungsschwelle ohne Platzierungsspeicherung", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    app.addAlert(sceneAlert({ id: 43, record_id: "third-record", name: "Third" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(document.querySelector('[data-target-id="43"]')).not.toBeNull());
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });
    const target = document.querySelector<HTMLElement>('[data-scene-id="41"]')!;
    const pointer = (type: string, element: HTMLElement, x: number) => {
      const event = new window.Event(type, { bubbles: true }) as unknown as Event;
      Object.defineProperties(event, { pointerId: { value: 3 }, clientX: { value: x }, clientY: { value: 250 }, altKey: { value: true } });
      element.dispatchEvent(event);
    };

    act(() => {
      pointer("pointerdown", target, 500);
      pointer("pointermove", stage, 501);
      pointer("pointerup", stage, 501);
    });

    expect(document.querySelector('.scene-list-row[data-target-id="43"]')).toHaveAttribute("aria-current", "true");
    expect(app.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
  });

  it("blendet Platzierungen aus und ein und verschiebt den Fokus auf ein sichtbares Ziel", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(document.querySelector('[data-target-id="42"]')).not.toBeNull());
    const hideRaid = await screen.findByRole("button", { name: "Raid in der Szene ausblenden" });
    fireEvent.click(hideRaid);

    expect(hideRaid).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector('[data-scene-stage] [data-scene-id="41"]')).toBeNull();
    expect(document.querySelector('.scene-list-row[data-target-id="42"]')).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: "Raid in der Szene einblenden" })).toBeInTheDocument();
    fireEvent.click(document.querySelector<HTMLElement>('[data-scene-id="42"]')!, { altKey: true, clientX: 500, clientY: 250 });
    expect(document.querySelector('.scene-list-row[data-target-id="41"]')).not.toHaveAttribute("aria-current", "true");

    fireEvent.click(screen.getByRole("button", { name: "Raid in der Szene einblenden" }));
    expect(document.querySelector('[data-scene-stage] [data-scene-id="41"]')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Raid in der Szene ausblenden" }));
    fireEvent.click(screen.getByRole("button", { name: "Alle einblenden" }));
    expect(document.querySelector('[data-scene-stage] [data-scene-id="41"]')).toBeInTheDocument();
    expect(document.querySelector('[data-scene-stage] [data-scene-id="42"]')).toBeInTheDocument();
    expect(app.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
  });

  it("speichert das zugeschnittene Alert-Dokument mit der aktuellen Revision", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const crop = await screen.findByRole("button", { name: "An Inhalt anpassen: Raid" });
    fireEvent.click(crop);
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));
    expect(crop).toBeDisabled();
    await act(async () => { app.finishAlertPlacementWrite(); });

    await waitFor(() => expect(app.latestAlert.revision).toBe(4));
    const write = app.calls.find((call) => call.url.endsWith("/alerts/41") && call.method === "PUT");
    expect(write?.body).toMatchObject({ expected_revision: 3, expected_record_id: "scene-alert-record",
      doc: { frame: { w: 1459, h: 281, x: 12, y: 60, sw: 76 } } });
    expect(app.latestAlert.doc.layers[0]).toMatchObject({ x: 0, y: 0, w: 100, h: 100 });
  });

  it("erhält das sichtbare Leuchten einer Form beim Zuschneiden", async () => {
    const base = sceneAlert();
    const app = renderSceneSection(sceneAlert({ doc: { ...base.doc, layers: [{
      id: "glow", name: "Leuchtende Form", type: "shape", x: 40, y: 40, w: 20, h: 20, z: 1, opacity: 1,
      states: ["normal"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
      exit: { type: "none", delay_ms: 0, duration_ms: 0 }, shape: "rect", fill: { color: "#ffffff" }, border: null,
      glow: { color: "#ffffff", blur_pct: 2, spread_pct: 1 }
    }] } }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.click(await screen.findByRole("button", { name: "An Inhalt anpassen: Raid" }));
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));

    const saved = app.latestAlert.doc;
    const frame = saved.frame!;
    const layer = saved.layers[0]!;
    expect(frame.x).toBeLessThan(40);
    expect(frame.y).toBeLessThan(40);
    expect(frame.sw).toBeGreaterThan(20);
    expect(frame.x + frame.sw * layer.x / 100).toBeCloseTo(40, 4);
    expect(frame.y + frame.sw * (1920 / 1080) * (frame.h / frame.w) * layer.y / 100).toBeCloseTo(40, 2);
    if (layer.type !== "shape" || !layer.glow) throw new Error("Expected a glowing shape");
    expect(frame.h * (3 * layer.glow.blur_pct + layer.glow.spread_pct) / 100).toBeCloseTo(75.6, 0);
  });

  it("fokussiert die Zuschneidebestätigung und stellt den Fokus nach Escape wieder her", async () => {
    const base = sceneAlert();
    const alert = sceneAlert({ doc: { ...base.doc, layers: [{
      id: "glow", name: "Leuchtende Form", type: "shape", x: 45, y: 45, w: 10, h: 10, z: 1, opacity: 1,
      states: ["normal"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
      exit: { type: "none", delay_ms: 0, duration_ms: 0 }, shape: "rect", fill: { color: "#ffffff" }, border: null,
      glow: { color: "#ffffff", blur_pct: 10, spread_pct: 5 }
    }] } });
    renderSceneSection(alert);
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const crop = await screen.findByRole("button", { name: "An Inhalt anpassen: Raid" });
    fireEvent.click(crop);

    const dialog = await screen.findByRole("dialog", { name: "An Inhalt anpassen" });
    const cancel = within(dialog).getByRole("button", { name: "Abbrechen" });
    expect(dialog).toHaveTextContent("Leuchten wird abgeschnitten");
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "An Inhalt anpassen" })).not.toBeInTheDocument();
    expect(crop).toHaveFocus();
  });

  it("verwirft eine Zuschneidebestätigung nach Änderung der gespeicherten Szenengröße", async () => {
    const base = sceneAlert();
    const alert = sceneAlert({ doc: { ...base.doc, layers: [{
      id: "glow", name: "Leuchtende Form", type: "shape", x: 45, y: 45, w: 10, h: 10, z: 1, opacity: 1,
      states: ["normal"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
      exit: { type: "none", delay_ms: 0, duration_ms: 0 }, shape: "rect", fill: { color: "#ffffff" }, border: null,
      glow: { color: "#ffffff", blur_pct: 10, spread_pct: 5 }
    }] } });
    const app = renderSceneSection(alert);
    await screen.findByRole("button", { name: "Raid öffnen" });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const crop = await screen.findByRole("button", { name: "An Inhalt anpassen: Raid" });
    fireEvent.click(crop);
    expect(await screen.findByRole("dialog", { name: "An Inhalt anpassen" })).toBeInTheDocument();

    act(() => app.remoteUpdateConfig({ config: { alert_box: { preset: "9:16", w: 1080, h: 1920 } }, block_terms: [], revision: 2 }));

    await waitFor(() => expect(document.querySelector("[data-scene-stage]")).toHaveStyle({ aspectRatio: "1080 / 1920" }));
    expect(screen.queryByRole("dialog", { name: "An Inhalt anpassen" })).not.toBeInTheDocument();
    expect(crop).toHaveFocus();
    expect(app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toHaveLength(0);
  });

  it("lässt die ausgewählte Vorschau beim Drag stehen und löst keine Umrissvorschau auf", async () => {
    showTilePreviews(".scene-frame-preview");
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "outline-record", name: "Umriss" }));
    await screen.findByLabelText("Umriss in der Szene");
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const frame = document.querySelector<HTMLElement>('[data-scene-id="41"]')!;
    const previewCanvas = frame.querySelector<HTMLElement>(".scene-frame-preview .alert-preview-canvas")!;
    const renderedLayer = previewCanvas.firstElementChild;
    expect(renderedLayer).not.toBeNull();
    const resolvePreview = vi.spyOn(editorPreview, "resolveEditorScene");
    resolvePreview.mockClear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });
    const pointer = (type: string, target: HTMLElement, x: number) => {
      const event = new window.Event(type, { bubbles: true }) as unknown as Event;
      Object.defineProperties(event, { pointerId: { value: 9 }, clientX: { value: x }, clientY: { value: 100 }, altKey: { value: true } });
      target.dispatchEvent(event);
    };

    act(() => { pointer("pointerdown", frame, 100); pointer("pointermove", stage, 150); });

    expect(previewCanvas.firstElementChild).toBe(renderedLayer);
    expect(frame.style.left).not.toBe("0%");
    expect(resolvePreview).not.toHaveBeenCalled();
  });

  it("öffnet nach einer reinen Szenengrößenänderung keinen sauberen Alert-Entwurf erneut", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.click(screen.getByRole("button", { name: "In Szene ändern" }));

    const frameX = await selectedField(41, "Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.latestAlert.revision).toBe(4));
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));

    expect(document.querySelector("[data-editor-workspace]")).toHaveAttribute("hidden");
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Alert-Name" }), { target: { value: "Raid neu" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT"))
      .toHaveLength(2));
    expect(app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")[1]?.body)
      .toMatchObject({ expected_revision: 4, expected_record_id: "scene-alert-record" });
    expect(document.querySelector("[data-editor-conflict]")).toHaveAttribute("hidden");
  });

  it("verschiebt nur den fokussierten Szenenrahmen per Tastatur", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(document.querySelector('[data-target-id="42"]')).not.toBeNull());
    const otherRow = document.querySelector<HTMLElement>('.scene-list-row[data-target-id="42"]')!;
    fireEvent.click(otherRow);
    fireEvent.keyDown(otherRow, { key: "ArrowRight" });
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/42") && call.method === "PUT")).toBe(true));
    expect(app.calls.find((call) => call.url.endsWith("/alerts/42") && call.method === "PUT")?.body)
      .toMatchObject({ expected_revision: 3, doc: { frame: { x: 0.5 } } });
    expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(false);
    expect(document.querySelector('[data-scene-frame-geometry]')?.textContent).toContain("0,0,100");
  });

  it("selects a placement row with Enter or Space, not by tabbing through", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(document.querySelector('[data-target-id="42"]')).not.toBeNull());
    const otherRow = document.querySelector<HTMLElement>('.scene-list-row[data-target-id="42"]')!;

    const frame = document.querySelector<HTMLElement>('.scene-frame[data-scene-id="42"]')!;
    fireEvent.focus(otherRow);
    fireEvent.focus(frame);
    fireEvent.focus(document.querySelector<HTMLElement>("[data-scene-topfi]")!);
    expect(otherRow).not.toHaveAttribute("aria-current");
    expect(document.querySelector('[data-target-id="topfi"]')).not.toHaveAttribute("aria-current");
    fireEvent.keyDown(frame, { key: " " });
    expect(otherRow).toHaveAttribute("aria-current", "true");
    fireEvent.click(document.querySelector<HTMLElement>('.scene-list-row[data-target-id="41"]')!);
    fireEvent.keyDown(otherRow, { key: "Enter" });
    expect(otherRow).toHaveAttribute("aria-current", "true");
    fireEvent.keyDown(otherRow, { key: "ArrowRight" });

    await waitFor(() => expect(app.calls.find((call) => call.url.endsWith("/alerts/42") && call.method === "PUT")?.body)
      .toMatchObject({ doc: { frame: { x: 0.5 } } }));
    expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(false);
  });

  it("zeigt beim wiederholten Schieben die Summe und schreibt sie vor dem Öffnen", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(screen.getByLabelText("Raid X %")).toBeEnabled());
    const row = document.querySelector<HTMLElement>('.scene-list-row[data-target-id="41"]')!;
    const frame = document.querySelector<HTMLElement>('.scene-frame[data-scene-id="41"]')!;
    const before = Number.parseFloat(frame.style.left);
    fireEvent.click(row);
    for (let step = 0; step < 3; step++) fireEvent.keyDown(row, { key: "ArrowRight" });
    expect(Number.parseFloat(frame.style.left)).toBeCloseTo(before + 1.5);
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(true);
    const puts = () => app.calls.filter((call) => call.url.endsWith("/alerts/41") && call.method === "PUT");
    expect(puts()).toHaveLength(0);

    // Sofort „Öffnen“: erst wird geschrieben, dann kennt der Editor die neue Revision.
    fireEvent.click(row.querySelector("[data-scene-open]")!);
    expect(puts()).toHaveLength(1);
    fireEvent.click(await screen.findByRole("tab", { name: "Ebene" }));
    const name = document.querySelector<HTMLInputElement>("[data-alert-name]")!;
    fireEvent.change(name, { target: { value: "Raid neu" } });
    fireEvent.click(await screen.findByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]!.body).toMatchObject({ expected_revision: 4, doc: { frame: { x: 1.5 } } });
  });

  it("wählt einen Umriss beim Ziehen aus und bewegt ihn mit derselben Geste", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    const other = sceneAlert({ id: 42, record_id: "other-record", name: "Other",
      doc: { ...sceneAlert().doc, frame: { w: 1920, h: 1080, x: 10, y: 10, sw: 50 } } });
    app.addAlert(other);
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const outline = document.querySelector<HTMLElement>('[data-scene-id="42"]')!;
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
      pointer("pointerdown", outline, 100);
      pointer("pointermove", stage, 200);
      pointer("pointerup", stage, 200);
    });

    expect(document.querySelector('.scene-list-row[data-target-id="42"]')).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(app.calls.find((call) => call.url.endsWith("/alerts/42") && call.method === "PUT")?.body)
      .toMatchObject({ doc: { frame: { x: 20 } } }));
  });

  it("hält Augen-Zustand aus den gespeicherten Alert- und Topfi-Platzierungsdaten heraus", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.click(await screen.findByRole("button", { name: "Raid in der Szene ausblenden" }));

    expect(app.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
    expect(app.latestAlert.doc.frame).toBeUndefined();
    expect(app.latestTopfi.scene_place).toMatchObject({ x: 64.84, y: 28.52, sw: 26.56 });
  });

  it("shows only the selected placement, restores all and filters the list by name", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const solo = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>("[data-scene-solo]");
      expect(button).toBeEnabled();
      return button!;
    });
    const frames = () => document.querySelectorAll("[data-scene-stage] [data-scene-id]").length;
    const rows = () => document.querySelectorAll(".scene-list-row").length;
    const all = frames();
    fireEvent.click(solo);
    expect(frames()).toBe(1);
    expect(solo).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Alle einblenden" }));
    expect(frames()).toBe(all);
    fireEvent.change(screen.getByRole("searchbox", { name: "Platzierungen suchen" }), { target: { value: "topfi" } });
    expect(rows()).toBe(1);
    expect(frames()).toBe(all);
  });

  it("renders Topfi as the final fixed overview tile with a reserved footer and no alert actions", async () => {
    renderSceneSection();

    const tiles = await waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-alert-list]");
      expect(element).not.toBeNull();
      return element!;
    });
    const topfi = await waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-topfi-tile]");
      expect(element).not.toBeNull();
      return element!;
    });
    expect(topfi).toHaveAttribute("role", "listitem");
    expect(tiles.lastElementChild).toBe(topfi);
    expect(topfi.querySelector(".alert-tile-name")).toHaveTextContent("Topfi");
    expect(topfi.querySelector(".alert-used-by")).toHaveTextContent("Feste Box · in der Szene platzierbar");
    await waitFor(() => expect(topfi.querySelector(".topfi-tile-hint")).toHaveTextContent("Topfi ist nicht verbunden"));
    expect(topfi.querySelector("[data-topfi-preview-avatar]")).toBeInTheDocument();
    expect(topfi.querySelector("[data-alert-duplicate], [data-alert-delete]")).toBeNull();
    expect(topfi.querySelectorAll(".alert-tile-action-space")).toHaveLength(2);
  });

  it("keeps the disabled hint slot when Topfi is active", async () => {
    renderSceneSection(undefined, { topfiEnabled: true, topfiStatusReady: true });

    const topfi = await waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-topfi-tile]");
      expect(element).not.toBeNull();
      return element!;
    });
    await waitFor(() => expect(topfi.querySelector(".topfi-tile-hint")).toHaveTextContent("Widget bereit"));
  });

  it.each([
    ["Widget bereit", { enabled: true, ready: true, reason: null }],
    ["Delegation ist aus", { enabled: false, ready: false, reason: "no_widget" }],
    ["Kein Overlay mit Topfi verbunden", { enabled: true, ready: false, reason: "no_widget" }]
  ] as const)("zeigt in der Topfi-Kachel „%s“", async (text, { enabled, ready, reason }) => {
    const last = { at: 1, ready, reason, busy: false, budget: { available: true } };
    renderSceneSection(undefined, { topfiEnabled: enabled, topfiStatus: { configured: true, enabled, checking: false, last } });
    await screen.findByRole("button", { name: "Topfi in der Szene platzieren" });
    const topfi = document.querySelector<HTMLElement>("[data-topfi-tile]")!;
    await waitFor(() => expect(topfi.querySelector(".topfi-tile-hint")).toHaveTextContent(text));
  });

  it("uses the selected Topfi preview image in the overview tile", async () => {
    renderSceneSection(undefined, { topfiPreviewMediaId: 8 });

    const topfi = await waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-topfi-tile]");
      expect(element).not.toBeNull();
      return element!;
    });
    await waitFor(() => expect(topfi.querySelector("[data-topfi-preview-image]")).toHaveAttribute("src", "/media/clouds"));
    expect(topfi.querySelector("[data-topfi-preview-avatar]")).toBeNull();
  });

  it("opens Szene with the Topfi box selected and focused from its overview tile", async () => {
    renderSceneSection();

    fireEvent.click(await screen.findByRole("button", { name: "Topfi in der Szene platzieren" }));

    const topfi = await screen.findByLabelText("Topfi in der Szene");
    await waitFor(() => expect(topfi).toHaveClass("is-selected"));
    expect(screen.getByRole("tab", { name: "Szene" })).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(topfi);
  });

  it("reveals a hidden Topfi placement when opening Szene from its tile", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.click(await screen.findByRole("button", { name: "Topfi in der Szene ausblenden" }));
    expect(document.querySelector("[data-scene-topfi]")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(screen.getByRole("button", { name: "Topfi in der Szene platzieren" }));

    const topfi = await screen.findByLabelText("Topfi in der Szene");
    expect(topfi).toHaveClass("is-selected");
    expect(screen.getByRole("button", { name: "Topfi in der Szene ausblenden" })).toHaveAttribute("aria-pressed", "false");
  });

  it("opens the scene for Topfi twice in a row", async () => {
    renderSceneSection();
    await waitFor(() => expect(document.querySelector("[data-scene-topfi]")).toHaveAttribute("aria-disabled", "false"));
    for (let round = 0; round < 2; round++) {
      fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
      fireEvent.click(await screen.findByRole("button", { name: "Topfi in der Szene platzieren" }));
      const topfi = document.querySelector("[data-scene-topfi]");
      expect(topfi).toHaveClass("is-selected");
      expect(topfi).toHaveFocus();
      fireEvent.click(document.querySelector('.scene-list-row[data-target-id="41"]')!);
      expect(topfi).not.toHaveClass("is-selected");
      fireEvent.click(screen.getByRole("button", { name: "Topfi in der Szene ausblenden" }));
      expect(document.querySelector("[data-scene-topfi]")).toBeNull();
    }
  });

  it("focuses the scene heading while the Topfi box is locked", async () => {
    const app = renderSceneSection(undefined, { deferConfig: true });
    fireEvent.click(await screen.findByRole("button", { name: "Topfi in der Szene platzieren" }));
    expect(document.querySelector("[data-scene-topfi]")).toHaveAttribute("aria-disabled", "true");
    expect(document.querySelector("[data-scene-topfi]")).toHaveClass("is-selected");
    expect(screen.getByRole("heading", { name: "Szene" })).toHaveFocus();
    app.finishConfigLoad();
  });

  it("warns about clamped crop changes before saving and lets the user cancel or confirm", async () => {
    const source = sceneAlert();
    const layer = source.doc.layers.find((item) => item.type === "text");
    if (!layer || layer.type !== "text") throw new Error("The crop fixture needs a text layer.");
    const app = renderSceneSection({
      ...source,
      doc: { ...source.doc, layers: [{ ...layer, x: 0, y: 0, w: 5, h: 5, size_pct: 20,
        shadow: { color: "#000000", blur_pct: 1, dx_pct: 25, dy_pct: 25 } }] }
    });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const crop = await screen.findByRole("button", { name: "An Inhalt anpassen: Raid" });

    fireEvent.click(crop);
    const warning = await screen.findByRole("dialog", { name: "An Inhalt anpassen" });
    expect(warning).toHaveTextContent("Textgröße wird kleiner");
    expect(warning).toHaveTextContent("Schatten wird kürzer");
    expect(warning).toHaveTextContent("Trotzdem anpassen");
    expect(app.calls.filter((call) => call.url.includes("/alerts/") && call.method === "PUT")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByRole("dialog", { name: "An Inhalt anpassen" })).not.toBeInTheDocument();
    expect(app.calls.filter((call) => call.url.includes("/alerts/") && call.method === "PUT")).toHaveLength(0);

    fireEvent.click(crop);
    fireEvent.click(await screen.findByRole("button", { name: "Trotzdem anpassen" }));
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));
    expect(app.latestAlert.doc.layers[0]).toMatchObject({ size_pct: 50, shadow: { dx_pct: 20, dy_pct: 20 } });
  });

  it("dismisses a crop confirmation when Szene becomes inactive", async () => {
    const source = sceneAlert();
    const layer = source.doc.layers.find((item) => item.type === "text");
    if (!layer || layer.type !== "text") throw new Error("The crop fixture needs a text layer.");
    const app = renderSceneSection({
      ...source,
      doc: { ...source.doc, layers: [{ ...layer, x: 0, y: 0, w: 5, h: 5, size_pct: 20,
        shadow: { color: "#000000", blur_pct: 1, dx_pct: 25, dy_pct: 25 } }] }
    });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.click(await screen.findByRole("button", { name: "An Inhalt anpassen: Raid" }));
    expect(await screen.findByRole("dialog", { name: "An Inhalt anpassen" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    expect(screen.queryByRole("dialog", { name: "An Inhalt anpassen" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    expect(screen.queryByRole("dialog", { name: "An Inhalt anpassen" })).not.toBeInTheDocument();
    expect(app.calls.filter((call) => call.url.includes("/alerts/") && call.method === "PUT")).toHaveLength(0);
  });

  it("explains when a clamped crop cannot reduce an already minimum-size frame", async () => {
    const source = sceneAlert();
    const layer = source.doc.layers.find((item) => item.type === "text");
    if (!layer || layer.type !== "text") throw new Error("The crop fixture needs a text layer.");
    const app = renderSceneSection({
      ...source,
      doc: { ...source.doc, frame: { w: 50, h: 50, x: 0, y: 0, sw: 1 },
        layers: [{ ...layer, x: 0, y: 0, w: 25, h: 25 }] }
    });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.click(await screen.findByRole("button", { name: "An Inhalt anpassen: Raid" }));

    expect(await screen.findByText("Rahmen lässt sich nicht weiter verkleinern")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "An Inhalt anpassen" })).not.toBeInTheDocument();
    expect(app.calls.filter((call) => call.url.includes("/alerts/") && call.method === "PUT")).toHaveLength(0);
  });

  it("clears an older crop confirmation when another frame cannot be reduced", async () => {
    const source = sceneAlert();
    const layer = source.doc.layers.find((item) => item.type === "text");
    if (!layer || layer.type !== "text") throw new Error("The crop fixture needs a text layer.");
    const app = renderSceneSection({
      ...source,
      doc: { ...source.doc, layers: [{ ...layer, x: 0, y: 0, w: 5, h: 5, size_pct: 20,
        shadow: { color: "#000000", blur_pct: 1, dx_pct: 25, dy_pct: 25 } }] }
    });
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "minimum-frame", name: "Minimum", doc: {
      ...source.doc, frame: { w: 50, h: 50, x: 0, y: 0, sw: 1 }, layers: [{ ...layer, x: 0, y: 0, w: 25, h: 25 }]
    } }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.click(await screen.findByRole("button", { name: "An Inhalt anpassen: Raid" }));
    expect(await screen.findByRole("dialog", { name: "An Inhalt anpassen" })).toBeInTheDocument();

    fireEvent.click(document.querySelector('.scene-list-row[data-target-id="42"]')!);
    fireEvent.click(await screen.findByRole("button", { name: "An Inhalt anpassen: Minimum" }));
    expect(screen.queryByRole("dialog", { name: "An Inhalt anpassen" })).not.toBeInTheDocument();
    expect(screen.getByText("Rahmen lässt sich nicht weiter verkleinern")).toBeInTheDocument();
    expect(app.calls.filter((call) => call.url.includes("/alerts/") && call.method === "PUT")).toHaveLength(0);
  });

  it("places grouped scene labels from one shared top-left origin", async () => {
    const app = renderSceneSection();
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "above-record", name: "Above", doc: {
      ...sceneAlert().doc, frame: { w: 1920, h: 1080, x: 10, y: 8, sw: 50 }
    } }));
    app.addAlert(sceneAlert({ id: 43, record_id: "below-record", name: "Below", doc: {
      ...sceneAlert().doc, frame: { w: 1920, h: 1080, x: 11, y: 6.5, sw: 50 }
    } }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));

    const above = await screen.findByText("Above", { selector: "[data-scene-label]" });
    const below = await screen.findByText("Below", { selector: "[data-scene-label]" });
    expect(above.parentElement).toBe(document.querySelector("[data-scene-stage]"));
    expect(below.parentElement).toBe(above.parentElement);
    expect(above).toHaveStyle({ left: "10%", top: "calc(8% + 3px)" });
    expect(below).toHaveStyle({ left: "10%", top: "calc(8% + 22px)" });
  });

  it("opens the Topfi settings section from the overview tile", async () => {
    const onOpenTopfiSettings = vi.fn();
    renderSceneSection(undefined, { onOpenTopfiSettings });

    fireEvent.click(await screen.findByRole("link", { name: "Einstellungen" }));

    expect(onOpenTopfiSettings).toHaveBeenCalledOnce();
  });

  it("reports when the overlay URL fallback copy command is rejected", async () => {
    clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
    renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));

    fireEvent.click(await screen.findByRole("button", { name: "Overlay-URL kopieren" }));

    await waitFor(() => expect(screen.getByText("Die Overlay-URL konnte nicht kopiert werden.")).toBeVisible());
    expect(screen.queryByText("Overlay-URL kopiert.")).not.toBeInTheDocument();
    expect(document.querySelector("textarea[readonly]")).toBeNull();
  });

  it("renders speaking bars in the tile with the same proportions as the overlay", async () => {
    showTilePreviews();
    const alert = sceneAlert({ doc: { ...sceneAlert().doc, tts: { ...sceneAlert().doc.tts, enabled: true }, layers: [
      { id: "speaker", name: "Sprechanzeige", type: "speaking", style: "bars", color: "#e9a23b",
        x: 38, y: 28, w: 24, h: 40, z: 7, opacity: 1, states: ["normal"],
        enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 } }
    ] } });
    renderSceneSection(alert);

    const speaking = await waitFor(() => {
      const layer = document.querySelector<HTMLElement>('.alert-tile .aw-layer[data-layer-id="speaker"]');
      expect(layer).not.toBeNull();
      return layer!;
    });
    const bars = [...speaking.querySelectorAll("i")];
    expect(bars).toHaveLength(4);
    expect(speaking.style.gap).toBe("7%");
    expect(bars[0]!.style.height).toBe("38%");
    expect(bars[0]!.style.borderRadius).toBe("999px");

    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    const editorSpeaking = await waitFor(() => {
      const layer = document.querySelector<HTMLElement>('[data-canvas-stage] .aw-layer[data-layer-id="speaker"]');
      expect(layer).not.toBeNull();
      return layer!;
    });
    expect(editorSpeaking.style.gap).toBe("7%");
    expect(editorSpeaking.querySelector("i")?.style.height).toBe("38%");
    expect(editorSpeaking.querySelector("i")?.style.borderRadius).toBe("999px");
  });

  it("renders a Topfi widget preview inside its fixed scene frame", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfi = await screen.findByLabelText("Topfi in der Szene");
    fireEvent.click(topfi);
    expect(topfi.querySelector("[data-topfi-widget-preview]")).toBeInTheDocument();
    expect(topfi.querySelector("[data-topfi-preview-avatar]")).toBeInTheDocument();
    expect(topfi.querySelector("[data-topfi-preview-subtitles]")).toHaveTextContent("Beispiel-Untertitel");
    expect(document.querySelector('[data-scene-label="topfi"]')).toHaveTextContent("Topfi");
    expect(topfi.querySelector("[data-scene-delete]")).toBeNull();
  });

  it("renders the configured Topfi image inside its fixed scene frame", async () => {
    renderSceneSection(undefined, { topfiPreviewMediaId: 8 });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfi = await screen.findByLabelText("Topfi in der Szene");
    fireEvent.click(topfi);
    expect(topfi.querySelector("[data-topfi-preview-image]")).toHaveAttribute("src", "/media/clouds");
    expect(topfi.querySelector("[data-topfi-preview-avatar]")).toBeNull();
    expect(document.querySelector('[data-scene-label="topfi"]')).toHaveTextContent("Topfi");
    expect(topfi.querySelector("[data-scene-delete]")).toBeNull();
  });

  it("writes only the changed alert with the version captured when the field was focused", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other", revision: 5,
      doc: { ...sceneAlert().doc, frame: { w: 800, h: 400, x: 6, y: 8, sw: 50 } } }));
    const frameX = await selectedField(41, "Raid X %");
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
    expect(screen.queryByRole("button", { name: "Speichern" })).not.toBeInTheDocument();
    await waitFor(() => expect(frameX).toHaveValue(18));
  });

  it("shows a conflict toast, reloads the alert, and never retries a stale placement", async () => {
    const app = renderSceneSection(undefined, { sceneAlertConflict: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const frameX = await selectedField(41, "Raid X %");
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = await selectedField("topfi", "Topfi X %");
    fireEvent.focus(topfiX);
    fireEvent.change(topfiX, { target: { value: "50" } });
    fireEvent.keyDown(topfiX, { key: "Enter" });

    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "PUT"))
      .toHaveLength(1));
    const write = app.calls.find((call) => call.url.endsWith("/topfi") && call.method === "PUT");
    expect(write?.body).toEqual({ scene_place: { x: 50 },
      expected_scene_place: { x: 64.84, y: 28.52, sw: 26.56 } });
    expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(false);
    expect(screen.queryByRole("button", { name: "Speichern" })).not.toBeInTheDocument();
  });

  it("rejects a Topfi coordinate edit when the captured scene placement has changed", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = await selectedField("topfi", "Topfi X %");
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const frameX = await selectedField(41, "Raid X %");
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
    fireEvent.click(screen.getByRole("button", { name: "Galerie" }));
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const frameX = await selectedField(41, "Raid X %");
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
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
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

    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const frameX = await selectedField(41, "Raid X %");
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

  it("bewegt den Alert-Namen während eines Frame-Drags mit dem transienten Frame", async () => {
    const original = sceneAlert();
    const frameDoc = { ...original.doc, frame: { w: 1920, h: 1080, x: 10, y: 15, sw: 50 } };
    const app = renderSceneSection({ ...original, doc: frameDoc });
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "overlap-record", name: "Overlap", doc: {
      ...frameDoc, frame: { w: 1920, h: 1080, x: 11, y: 15, sw: 50 }
    } }));
    await waitFor(() => expect(document.querySelector('[data-target-id="42"]')).not.toBeNull());
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const frame = document.querySelector<HTMLElement>('[data-scene-id="41"]')!;
    const label = document.querySelector<HTMLElement>('[data-scene-label="41"]')!;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });
    const pointer = (type: string, target: HTMLElement, x: number) => {
      const event = new window.Event(type, { bubbles: true }) as unknown as Event;
      Object.defineProperties(event, { pointerId: { value: 8 }, clientX: { value: x }, clientY: { value: 100 }, altKey: { value: true } });
      target.dispatchEvent(event);
    };

    act(() => { pointer("pointerdown", frame, 100); pointer("pointermove", stage, 150); });

    expect(frame.style.left).toBe("15%");
    expect(label.style.left).toBe("15%");
    expect(label.style.top).toBe("calc(15% + 3px)");
    expect(document.querySelector<HTMLElement>('[data-scene-label="42"]')?.style.left).toBe("11%");
  });

  it("clears a transient drag preview when that same placement starts saving", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const frameX = await selectedField(41, "Raid X %");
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    app.deferNextAlertsRefetch();
    void app.client.refetchQueries({ queryKey: ["c", "scene-channel", "alerts"] });
    await waitFor(() => expect(app.calls.filter((call) => call.url.endsWith("/alerts") && call.method === "GET")).toHaveLength(2));

    const frameX = await selectedField(41, "Raid X %");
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const frameX = await selectedField(41, "Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));

    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    fireEvent.click(document.querySelector('[data-target-id="topfi"]')!);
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const frameX = await selectedField(41, "Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);

    await waitFor(() => expect(screen.getByText("Speichert …")).toBeInTheDocument());
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(true);
    expect(screen.queryByRole("button", { name: "Speichern" })).not.toBeInTheDocument();
    await act(async () => { app.finishAlertPlacementWrite(); });
    await waitFor(() => expect(screen.getByText("Alle Änderungen gespeichert")).toBeInTheDocument());
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false);
  });

  it("does not save an untouched rounded Topfi value when the field loses focus", async () => {
    const app = renderSceneSection(undefined, { topfiPlace: { x: 4.125, y: 28.52, sw: 26.56 } });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = await selectedField("topfi", "Topfi X %");
    expect(topfiX).toHaveValue(4.13);
    fireEvent.focus(topfiX);
    fireEvent.blur(topfiX);

    expect(app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "PUT")).toHaveLength(0);
    expect(topfiX).toHaveValue(4.13);
  });

  it("resets a clamped no-op Topfi coordinate to its saved value", async () => {
    const app = renderSceneSection(undefined, { topfiPlace: { x: 0, y: 28.52, sw: 26.56 } });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = await selectedField("topfi", "Topfi X %");
    fireEvent.focus(topfiX);
    fireEvent.change(topfiX, { target: { value: "-25" } });
    fireEvent.blur(topfiX);

    expect(topfiX).toHaveValue(0);
    expect(app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "PUT")).toHaveLength(0);
  });

  it.each(["X", "Y", "Breite"])("speichert ein geleertes Feld %s nicht und zeigt wieder den alten Wert", async (field) => {
    const app = renderSceneSection(sceneAlert({ doc: { ...sceneAlert().doc, frame: { w: 1920, h: 1080, x: 12, y: 14, sw: 60 } } }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const input = await selectedField(41, `Raid ${field} %`);
    await waitFor(() => expect(input).toBeEnabled());
    const saved = { X: 12, Y: 14, Breite: 60 }[field];
    for (const leave of [() => fireEvent.blur(input), () => fireEvent.keyDown(input, { key: "Enter" })]) {
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "" } });
      leave();
      expect(input).toHaveValue(saved);
    }
    // Ein Wert ohne Fokus, etwa vom Browser eingesetzt.
    fireEvent.change(input, { target: { value: "" } });
    expect(input).toHaveValue(saved);
    await act(async () => { await Promise.resolve(); });
    expect(app.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
  });

  it("disables placement controls and Öffnen for the row while its placement save is pending", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other", revision: 5,
      doc: { ...sceneAlert().doc, frame: { w: 800, h: 400, x: 6, y: 8, sw: 50 } } }));
    await waitFor(() => expect(document.querySelector('[data-scene-open="42"]')).not.toBeNull());
    const frameX = await selectedField(41, "Raid X %");
    fireEvent.focus(frameX);
    fireEvent.change(frameX, { target: { value: "18" } });
    fireEvent.blur(frameX);
    await waitFor(() => expect(app.calls.some((call) => call.url.endsWith("/alerts/41") && call.method === "PUT")).toBe(true));

    const row = document.querySelector('.scene-list-row[data-target-id="41"]');
    expect(row).not.toHaveAttribute("aria-disabled");
    expect(row).toHaveClass("is-disabled");
    expect(frameX.closest("[data-scene-placement-controls]")).toHaveAttribute("aria-disabled", "true");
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
    fireEvent.click(screen.getByRole("button", { name: "Galerie" }));
    expect(document.querySelector("[data-editor-workspace]")).toHaveAttribute("hidden");

    await act(async () => { app.finishAlertPlacementWrite(); });
    await waitFor(() => expect(open).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(open);
    expect(document.querySelector("[data-editor-workspace]")).not.toHaveAttribute("hidden");
    expect(document.querySelector("[data-editor-alert-id]")).toHaveAttribute("data-editor-alert-id", "41");
  });

  it("disables scene placement edits until config is loaded", async () => {
    const app = renderSceneSection(undefined, { deferConfig: true, sceneSize: { w: 1200, h: 800 } });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const frameX = await selectedField(41, "Raid X %");
    expect(frameX).toBeDisabled();
    expect(document.querySelector(".scene-placement-status")).toHaveTextContent("Lädt …");

    app.finishConfigLoad();
    await waitFor(() => expect(frameX).toBeEnabled());
  });

  it("waits for alerts and Topfi before enabling scene placement edits", async () => {
    const app = renderSceneSection(undefined, { deferAlerts: true, deferTopfi: true,
      topfiPlace: { x: 42, y: 18, sw: 22 } });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = screen.getByLabelText("Topfi X %");
    expect(topfiX).toBeDisabled();
    expect(document.querySelector(".scene-placement-status")).toHaveTextContent("Lädt …");

    app.finishAlertsLoad();
    const frameX = await selectedField(41, "Raid X %");
    expect(frameX).toBeDisabled();
    expect(await selectedField("topfi", "Topfi X %")).toBeDisabled();
    app.finishTopfiLoad();
    await waitFor(() => expect(screen.getByLabelText("Topfi X %")).toBeEnabled());
    expect(screen.getByLabelText("Topfi X %")).toHaveValue(42);
    const raidX = await selectedField(41, "Raid X %");
    await waitFor(() => expect(raidX).toBeEnabled());
  });

  it("refetches every scene dependency when Erneut laden is selected", async () => {
    const app = renderSceneSection(undefined, { failFirstAlerts: true, failFirstConfig: true, failFirstTopfi: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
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
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const frameX = await selectedField(41, "Raid X %");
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
    fireEvent.click(screen.getByRole("button", { name: "Galerie" }));
    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(screen.getByLabelText("Raid X %")).toHaveValue(18));
    expect(app.latestAlert.doc.frame?.x).toBe(18);
  });

  it("does not replace a new alert draft when the failed alert list later recovers", async () => {
    const app = renderSceneSection(undefined, { failFirstAlerts: true });
    await screen.findByText("Alerts konnten nicht geladen werden.");
    fireEvent.click(screen.getByRole("button", { name: "Neuer Alert" }));
    const name = document.querySelector<HTMLInputElement>("[data-alert-name]")!;
    fireEvent.change(name, { target: { value: "Eigener Entwurf" } });
    act(() => app.recoverAlerts());

    await waitFor(() => expect(name).toHaveValue("Eigener Entwurf"));
  });

  it("shows speaking indicators in TTS-enabled alert tile and scene preview", async () => {
    showTilePreviews(".alert-preview, .scene-frame-preview");
    const source = sceneAlert();
    const alert = sceneAlert({ doc: { ...source.doc, tts: { ...source.doc.tts, enabled: true }, layers: [{
      id: "speaker", name: "Sprechanzeige", type: "speaking", style: "ring", color: "#e9a23b",
      x: 38, y: 28, w: 24, h: 40, z: 7, opacity: 1, states: ["normal"],
      enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 }
    }] } });
    renderSceneSection(alert);

    const tileIndicator = await waitFor(() => {
      const layer = document.querySelector<HTMLElement>('.alert-tile .aw-layer[data-layer-id="speaker"]');
      expect(layer).not.toBeNull();
      return layer!;
    });
    expect(tileIndicator.style.visibility).toBe("visible");

    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const sceneIndicator = await waitFor(() => {
      const layer = document.querySelector<HTMLElement>('.scene-frame-preview .aw-layer[data-layer-id="speaker"]');
      expect(layer).not.toBeNull();
      return layer!;
    });
    expect(sceneIndicator.style.visibility).toBe("visible");
  });

  it("shows the configured message when Topfi credentials are missing", async () => {
    renderSceneSection(undefined, { topfiStatusError: "topfi_not_configured" });

    const topfi = document.querySelector<HTMLElement>("[data-topfi-tile]");
    expect(topfi).not.toBeNull();
    await waitFor(() => expect(topfi!.querySelector(".topfi-tile-hint")).toHaveTextContent("Topfi ist nicht eingerichtet"));
  });

  it("restores a visible scene target when deleting the last visible alert", async () => {
    const app = renderSceneSection();
    vi.stubGlobal("confirm", vi.fn(() => true));
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.click(await screen.findByRole("button", { name: "Topfi in der Szene ausblenden" }));
    fireEvent.click(await screen.findByRole("button", { name: "Raid in der Szene ausblenden" }));
    expect(document.querySelector('[data-scene-stage] [data-scene-id="41"]')).toBeNull();

    fireEvent.click(await screen.findByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Other löschen" }));
    await waitFor(() => expect(document.querySelector("[data-alert-delete-confirm]")).toBeEnabled());
    fireEvent.click(document.querySelector("[data-alert-delete-confirm]")!);
    await waitFor(() => expect(document.querySelector('[data-alert-id="42"]')).toBeNull());
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));

    const remaining = await screen.findByLabelText("Raid in der Szene");
    expect(remaining).toBeInTheDocument();
    expect(remaining.querySelector(".scene-frame-preview")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Raid in der Szene ausblenden" })).toHaveAttribute("aria-pressed", "false");
  });

  it("explains when an unframed full-screen alert cannot be cropped to a valid smaller frame", async () => {
    const source = sceneAlert();
    const layer = source.doc.layers.find((item) => item.type === "text");
    if (!layer || layer.type !== "text") throw new Error("The crop fixture needs a text layer.");
    const alert = { ...source, doc: { ...source.doc, layers: [
      { ...layer, x: 0, y: 0, w: 10, h: 10 },
      { ...layer, id: "offstage", name: "Offstage", role: null, x: -50, y: 0, w: 10, h: 10, z: 2 }
    ] } };
    expect(validateComposition(alert.doc).valid).toBe(true);
    const cropResult = cropFrameToContentDetailed(alert.doc, { w: 1920, h: 1080 });
    expect(cropResult.clamped).toBe(true);
    expect(cropResult.doc).toBe(alert.doc);
    expect(cropResult.doc.frame).toBeUndefined();
    const app = renderSceneSection(alert);
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));

    fireEvent.click(await screen.findByRole("button", { name: "An Inhalt anpassen: Raid" }));

    expect(await screen.findByText("Rahmen lässt sich nicht weiter verkleinern")).toBeInTheDocument();
    expect(app.calls.filter((call) => call.url.includes("/alerts/") && call.method === "PUT")).toHaveLength(0);
  });
});

describe("Topfi-Platzierung ohne Alert-Liste", () => {
  const topfiPuts = (app: ReturnType<typeof renderSceneSection>) =>
    app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "PUT");
  const topfiGets = (app: ReturnType<typeof renderSceneSection>) =>
    app.calls.filter((call) => call.url.endsWith("/topfi") && call.method === "GET");
  const pointer = (type: string, target: EventTarget, x: number) => {
    const event = new window.Event(type, { bubbles: true }) as unknown as Event;
    Object.defineProperties(event, { pointerId: { value: 3 }, clientX: { value: x }, clientY: { value: 100 }, altKey: { value: true } });
    target.dispatchEvent(event);
  };
  const prepareStage = (): HTMLElement => {
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(stage, "getBoundingClientRect", { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({})
    }) });
    return stage;
  };

  it("places Topfi while the alert list is loading", async () => {
    const app = renderSceneSection(undefined, { deferAlerts: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = await selectedField("topfi", "Topfi X %");
    await waitFor(() => expect(topfiX).toBeEnabled());
    expect(document.querySelector(".scene-placement-status")).toHaveAttribute("data-scene-placement-ready", "false");

    const row = document.querySelector<HTMLElement>('.scene-list-row[data-target-id="topfi"]')!;
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: "ArrowRight" });
    await waitFor(() => expect(topfiPuts(app)).toHaveLength(1));
    expect(topfiPuts(app)[0]?.body).toMatchObject({ scene_place: { x: 65.34 },
      expected_scene_place: { x: 64.84, y: 28.52, sw: 26.56 } });
    await waitFor(() => expect(topfiX).toHaveValue(65.34));

    const stage = prepareStage();
    const topfi = screen.getByLabelText("Topfi in der Szene");
    act(() => { pointer("pointerdown", topfi, 100); pointer("pointermove", stage, 150); });
    act(() => { pointer("pointerup", stage, 150); });
    await waitFor(() => expect(topfiPuts(app)).toHaveLength(2));
    expect(topfiPuts(app)[1]?.body).toMatchObject({ scene_place: { x: expect.closeTo(70.34, 5) },
      expected_scene_place: { x: 65.34, y: 28.52, sw: 26.56 } });
    expect(app.calls.some((call) => call.url.includes("/alerts/") && call.method === "PUT")).toBe(false);
  });

  it("places Topfi after the alert list failed", async () => {
    const app = renderSceneSection(undefined, { failFirstAlerts: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const status = document.querySelector<HTMLElement>(".scene-placement-status")!;
    await waitFor(() => expect(status).toHaveTextContent(
      "Alerts konnten nicht geladen werden. Topfi lässt sich trotzdem platzieren."));
    expect(within(status).getByRole("button", { name: "Erneut laden" })).toBeInTheDocument();

    const topfiX = await selectedField("topfi", "Topfi X %");
    await waitFor(() => expect(topfiX).toBeEnabled());
    fireEvent.focus(topfiX);
    fireEvent.change(topfiX, { target: { value: "50" } });
    fireEvent.keyDown(topfiX, { key: "Enter" });
    await waitFor(() => expect(topfiPuts(app)).toHaveLength(1));
    expect(topfiPuts(app)[0]?.body).toEqual({ scene_place: { x: 50 },
      expected_scene_place: { x: 64.84, y: 28.52, sw: 26.56 } });
  });

  it("keeps alert frames locked while the list is missing", async () => {
    const app = renderSceneSection(undefined, { deferAlerts: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(screen.getByLabelText("Topfi X %")).toBeEnabled());
    expect(document.querySelector(".scene-placement-status")).toHaveTextContent("Lädt …");
    expect(screen.queryByLabelText("Raid X %")).toBeNull();

    await act(async () => { app.finishAlertsLoad(); });
    expect(await screen.findByLabelText("Raid X %")).toBeEnabled();
    expect(app.calls.some((call) => call.url.includes("/alerts/") && call.method === "PUT")).toBe(false);
  });

  it("keeps alert frames locked after a later reload of the list failed, while Topfi stays movable", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(screen.getByLabelText("Raid X %")).toBeEnabled());
    const alertPuts = () => app.calls.filter((call) => call.url.includes("/alerts/") && call.method === "PUT");
    // Der Alert ist schon gewählt, sonst bliebe jede Geste auch ohne Sperre wirkungslos.
    const alertRow = document.querySelector<HTMLElement>('.scene-list-row[data-target-id="41"]')!;
    fireEvent.click(alertRow);
    expect(alertRow).toHaveAttribute("aria-current", "true");

    app.failNextAlerts();
    act(() => { void app.client.refetchQueries({ queryKey: ["c", "scene-channel", "alerts"] }); });
    await waitFor(() => expect(document.querySelector(".scene-placement-status")).toHaveTextContent(
      "Alerts konnten nicht geladen werden. Topfi lässt sich trotzdem platzieren."));
    expect(screen.getByLabelText("Raid X %")).toBeDisabled();

    fireEvent.keyDown(alertRow, { key: "ArrowRight" });
    const stage = prepareStage();
    const frame = document.querySelector<HTMLElement>('.scene-frame[data-scene-id="41"]')!;
    act(() => { pointer("pointerdown", frame, 100); pointer("pointermove", stage, 150); });
    act(() => { pointer("pointerup", stage, 150); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(alertPuts()).toHaveLength(0);

    const topfiRow = document.querySelector<HTMLElement>('.scene-list-row[data-target-id="topfi"]')!;
    fireEvent.click(topfiRow);
    fireEvent.keyDown(topfiRow, { key: "ArrowRight" });
    await waitFor(() => expect(topfiPuts(app)).toHaveLength(1));
    expect(alertPuts()).toHaveLength(0);
  });

  it("keeps Topfi locked without scene size or Topfi data", async () => {
    const framed = sceneAlert();
    const withoutSize = renderSceneSection({ ...framed, doc: { ...framed.doc, frame: { w: 1920, h: 1080, x: 0, y: 0, sw: 100 } } });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(screen.getByLabelText("Raid X %")).toBeEnabled());
    act(() => withoutSize.remoteUpdateConfig({ config: {}, block_terms: [], revision: 2 }));
    const lockedTopfi = await selectedField("topfi", "Topfi X %");
    await waitFor(() => expect(lockedTopfi).toBeDisabled());
    const raidX = await selectedField(41, "Raid X %");
    await waitFor(() => expect(raidX).toBeEnabled());
    const row = document.querySelector<HTMLElement>('.scene-list-row[data-target-id="topfi"]')!;
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: "ArrowRight" });
    expect(topfiPuts(withoutSize)).toHaveLength(0);
    cleanup();

    const withoutTopfi = renderSceneSection(undefined, { deferTopfi: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(withoutTopfi.calls.some((call) => call.url.endsWith("/config"))).toBe(true));
    expect(await selectedField("topfi", "Topfi X %")).toBeDisabled();
    const lockedRow = document.querySelector<HTMLElement>('.scene-list-row[data-target-id="topfi"]')!;
    fireEvent.focus(lockedRow);
    fireEvent.keyDown(lockedRow, { key: "ArrowRight" });
    expect(topfiPuts(withoutTopfi)).toHaveLength(0);
  });

  it("keeps a running Topfi gesture when alerts arrive", async () => {
    const app = renderSceneSection(undefined, { deferAlerts: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(screen.getByLabelText("Topfi X %")).toBeEnabled());
    const stage = prepareStage();
    const topfi = screen.getByLabelText("Topfi in der Szene");
    act(() => { pointer("pointerdown", topfi, 100); pointer("pointermove", stage, 150); });
    await act(async () => { app.finishAlertsLoad(); });
    await screen.findByLabelText("Raid X %");
    expect(topfi.style.left).toBe("69.84%");
    act(() => { pointer("pointerup", stage, 150); });

    await waitFor(() => expect(topfiPuts(app)).toHaveLength(1));
    expect(topfiPuts(app)[0]?.body).toMatchObject({ scene_place: { x: expect.closeTo(69.84, 5) },
      expected_scene_place: { x: 64.84, y: 28.52, sw: 26.56 } });
  });

  it("reports a Topfi placement conflict without alerts", async () => {
    const app = renderSceneSection(undefined, { deferAlerts: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = await selectedField("topfi", "Topfi X %");
    await waitFor(() => expect(topfiX).toBeEnabled());
    fireEvent.focus(topfiX);
    fireEvent.change(topfiX, { target: { value: "50" } });
    app.remoteUpdateTopfi({ ...app.latestTopfi, scene_place: { scene: { w: 1920, h: 1080 }, x: 60, y: 40, sw: 20 } });
    fireEvent.keyDown(topfiX, { key: "Enter" });

    await waitFor(() => expect(document.querySelector("[data-toast]")).toHaveTextContent(
      "Diese Platzierung wurde inzwischen geändert – neu geladen."));
    await waitFor(() => expect(topfiX).toHaveValue(60));
    expect(topfiPuts(app)).toHaveLength(1);
  });

  it("keeps two placements in a row when an old GET arrives late", async () => {
    const app = renderSceneSection(undefined, { deferAlerts: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = await selectedField("topfi", "Topfi X %");
    await waitFor(() => expect(topfiX).toBeEnabled());
    const before = topfiGets(app).length;
    app.deferNextTopfiGet();
    act(() => { void app.client.refetchQueries({ queryKey: keys.topfi("scene-channel"), exact: true }); });
    await waitFor(() => expect(topfiGets(app)).toHaveLength(before + 1));

    const row = document.querySelector<HTMLElement>('.scene-list-row[data-target-id="topfi"]')!;
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: "ArrowRight" });
    await waitFor(() => expect(topfiPuts(app)).toHaveLength(1));
    await waitFor(() => expect(topfiX).toHaveValue(65.34));
    await act(async () => { app.finishTopfiGet(); });
    expect(app.client.getQueryData<{ scene_place: { x: number } }>(keys.topfi("scene-channel"))?.scene_place.x).toBe(65.34);

    fireEvent.keyDown(row, { key: "ArrowRight" });
    await waitFor(() => expect(topfiPuts(app)).toHaveLength(2));
    expect(topfiPuts(app)[1]?.body).toMatchObject({ scene_place: { x: 65.84 },
      expected_scene_place: { x: 65.34, y: 28.52, sw: 26.56 } });
    await waitFor(() => expect(topfiX).toHaveValue(65.84));
    expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden");
  });

  it("does not cancel a running Topfi status request", async () => {
    const app = renderSceneSection(undefined, { deferAlerts: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = await selectedField("topfi", "Topfi X %");
    await waitFor(() => expect(topfiX).toBeEnabled());
    const statusKey = keys.topfiStatus("scene-channel");
    await waitFor(() => expect(app.client.getQueryState(statusKey)?.fetchStatus).toBe("idle"));
    app.deferNextTopfiStatus();
    act(() => { void app.client.refetchQueries({ queryKey: statusKey, exact: true }); });
    await waitFor(() => expect(app.client.getQueryState(statusKey)?.fetchStatus).toBe("fetching"));

    fireEvent.focus(topfiX);
    fireEvent.change(topfiX, { target: { value: "50" } });
    fireEvent.keyDown(topfiX, { key: "Enter" });
    await waitFor(() => expect(topfiX).toHaveValue(50));
    expect(app.topfiStatusAborted).toBe(false);
    expect(app.client.getQueryState(statusKey)?.fetchStatus).toBe("fetching");
    await act(async () => { app.finishTopfiStatus(); });
    await waitFor(() => expect(app.client.getQueryState(statusKey)?.fetchStatus).toBe("idle"));
    expect(app.topfiStatusAborted).toBe(false);
  });
});

describe("„Duplizieren“ in der Alert-Übersicht", () => {
  /** Die Testhülle kennt kein `POST /alerts`; hier antwortet der Server darauf. */
  function answerPost(respond: (body: Record<string, unknown>) => Response): Array<Record<string, unknown>> {
    const posts: Array<Record<string, unknown>> = [];
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (init.method !== "POST" || !String(input).endsWith("/alerts")) return inner(input, init);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push(body);
      return respond(body);
    });
    return posts;
  }

  const created = (body: Record<string, unknown>): Response =>
    Response.json({ id: 42, record_id: "copy-record", name: body.name, revision: 0, doc: body.doc }, { status: 201 });

  it("nennt das Original, damit die Kopie dessen Plätze in allen Szenen bekommt", async () => {
    const alert = sceneAlert();
    renderSceneSection(alert);
    const posts = answerPost(created);
    fireEvent.click(await screen.findByRole("button", { name: "Raid duplizieren" }));

    await screen.findByText("Alert dupliziert.");
    expect(posts).toEqual([{ name: "Raid Kopie", doc: alert.doc, expected_revision: 0, copy_of: "scene-alert-record" }]);
  });

  it("schickt bei einem neuen Alert kein `copy_of`", async () => {
    renderSceneSection();
    const posts = answerPost(created);
    await screen.findByRole("button", { name: "Raid öffnen" });
    fireEvent.click(screen.getByRole("button", { name: "Neuer Alert" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Alert-Name" }), { target: { value: "Frisch" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty("copy_of");
  });

  it("sagt, dass das Original gelöscht wurde, und legt nichts an", async () => {
    renderSceneSection();
    answerPost(() => Response.json({ error: "validation_failed", fields: [{ field: "copy_of", code: "not_found" }] },
      { status: 400 }));
    fireEvent.click(await screen.findByRole("button", { name: "Raid duplizieren" }));

    await screen.findByText("Dieser Alert wurde gelöscht. Lade die Seite neu.");
    expect(screen.queryByRole("button", { name: "Raid Kopie öffnen" })).toBeNull();
  });
});
