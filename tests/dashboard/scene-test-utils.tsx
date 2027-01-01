import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, vi } from "vitest";
import { releasePendingAbortableGates, waitForAbortableGate } from "../abort-aware-gate";
import { AlertsSection } from "../../src/dashboard/editor/AlertsSection";
import { keys } from "../../src/dashboard/data/keys";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { setWidgetHolds } from "../../src/dashboard/widgets/widget-holds";
import type { SceneRequest, SceneTarget } from "../../src/dashboard/scenes/scene-geometry";
import { presetOf, type SceneContent } from "../../src/shared/overlays";
import type { AlertDocument } from "../../src/shared/types";
import { applyContent } from "./scene-content-server";

/** Hebt die Auswahl mit Escape auf, von mehreren in zwei Schritten: Dann stehen rechts die Einstellungen der Szene. */
export function clearSelection(): void {
  const settings = () => document.querySelector<HTMLElement>("[data-scene-own-settings]")!;
  for (let step = 0; step < 2 && settings().hidden; step += 1) {
    fireEvent.keyDown(document.querySelector("[data-scene-view]")!, { key: "Escape" });
  }
  expect(settings().hidden).toBe(false);
}

export const formatField = () => document.querySelector<HTMLElement>("[data-box-preset]")!;
/** Wählt das Format der Szene; das Feld gibt es nur, solange nichts gewählt ist. */
export function pickFormat(preset: string): void {
  clearSelection();
  fireEvent.change(formatField(), { target: { value: preset } });
}

const pendingResponseReleases = new Set<() => void>();

afterEach(() => {
  cleanup();
  releasePendingAbortableGates();
  for (const release of pendingResponseReleases) release();
  pendingResponseReleases.clear();
  vi.unstubAllGlobals();
});

export interface SceneTestAlert {
  id: number;
  record_id: string;
  name: string;
  revision: number;
  doc: AlertDocument;
}

export function sceneAlert(overrides: Partial<SceneTestAlert> = {}): SceneTestAlert {
  const main = {
    id: "main", name: "Haupttext", type: "text" as const, x: 12, y: 60, w: 76, h: 26, z: 1, opacity: 1,
    states: ["normal" as const], enter: { type: "none" as const, delay_ms: 0, duration_ms: 0 },
    exit: { type: "none" as const, delay_ms: 0, duration_ms: 0 }, text: "{name} ist da!", role: "main" as const,
    font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null,
    align: "center" as const, valign: "middle" as const, max_lines: 2, bg: null
  };
  return {
    id: 41, record_id: "scene-alert-record", name: "Raid", revision: 3,
    doc: {
      v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
      tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
      duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 }, layers: [main]
    },
    ...overrides
  };
}

export interface SceneTestHarness {
  client: QueryClient;
  calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }>;
  setActive: (active: boolean) => void;
  latestAlert: SceneTestAlert;
  addAlert: (alert: SceneTestAlert) => void;
  refreshAlert: (alert: SceneTestAlert) => void;
  refreshAlertById: (alert: SceneTestAlert) => void;
  finishAlertsLoad: () => void;
  finishConfigLoad: () => void;
  finishTopfiLoad: () => void;
  deferNextTopfiGet: () => void;
  finishTopfiGet: () => void;
  deferNextTopfiStatus: () => void;
  finishTopfiStatus: () => void;
  topfiStatusAborted: boolean;
  finishSceneSave: () => void;
  finishEditorAlertSave: () => void;
  finishAlertsRefetch: () => void;
  deferNextAlertsRefetch: () => void;
  finishConfigPut: () => void;
  failNextTopfiStatus: () => void;
  deferAlertDetailRead: (id: number) => void;
  finishAlertDetailRead: () => void;
  detailReadAborted: boolean;
  remoteUpdateConfig: (value: Record<string, unknown>) => void;
  recoverAlerts: () => void;
  failNextAlerts: () => void;
  remoteUpdateTopfi: (value: Record<string, unknown>) => void;
  latestConfig: Record<string, unknown>;
  latestTopfi: Record<string, unknown>;
}

function SceneTestShell({ active, selectedTarget, onOpenTopfiSettings }: {
  active: boolean;
  selectedTarget?: SceneTarget;
  onOpenTopfiSettings?: () => void;
}) {
  const [activeSection, setActiveSection] = useState<"alerts" | "scene">(selectedTarget ? "scene" : "alerts");
  const [request, setRequest] = useState<SceneRequest | undefined>(
    selectedTarget === undefined ? undefined : { id: 1, target: selectedTarget });
  return <>
    <nav role="tablist" aria-label="Einstellungsbereiche">
      <button type="button" role="tab" data-section="alerts" aria-selected={activeSection === "alerts"}
        onClick={() => setActiveSection("alerts")}>Alerts</button>
      <button type="button" role="tab" data-section="scene" aria-selected={activeSection === "scene"}
        onClick={() => setActiveSection("scene")}>Szene</button>
    </nav>
    <AlertsSection channelId="scene-channel" active={active} editorActive={active && activeSection === "alerts"}
      activeSection={active ? activeSection : "inactive"} sceneRequest={request}
      onOpenScene={(target) => {
        if (target !== undefined) setRequest((current) => ({ id: (current?.id ?? 0) + 1, target }));
        setActiveSection("scene");
      }}
      onOpenAlerts={() => setActiveSection("alerts")} onOpenTopfiSettings={onOpenTopfiSettings} />
    <SaveBar activeSection={activeSection} />
  </>;
}

export function renderSceneSection(alert = sceneAlert(), options: {
  media?: unknown[];
  sceneBg?: unknown;
  topfiEnabled?: boolean;
  topfiStatusReady?: boolean;
  topfiStatus?: Record<string, unknown>;
  topfiStatusUnchecked?: boolean;
  topfiStatusReason?: "busy" | "no_widget" | "budget_exhausted" | null;
  topfiStatusError?: "topfi_not_configured";
  topfiPreviewMediaId?: number | null;
  onOpenTopfiSettings?: () => void;
  topfiPlace?: { x: number; y: number; sw: number };
  selectedTarget?: SceneTarget;
  sceneSize?: { w: number; h: number };
  /** Beim Speichern der Szene war jemand anderes schneller. */
  sceneConflict?: boolean;
  deferAlerts?: boolean;
  deferConfig?: boolean;
  deferTopfi?: boolean;
  deferSceneSave?: boolean;
  deferEditorAlertSave?: boolean;
  deferFirstConfigPut?: boolean;
  failFirstAlerts?: boolean;
  failFirstConfig?: boolean;
  failFirstTopfi?: boolean;
  /** Mit Adresse kennt `GET /overlays` die erste Szene. */
  sceneUrl?: string;
} = {}) {
  const calls: SceneTestHarness["calls"] = [];
  let latestAlert = structuredClone(alert);
  let latestAlerts = [latestAlert];
  let latestConfig: Record<string, unknown> = {
    config: { alert_box: { preset: options.sceneSize ? "custom" : "16:9",
      ...(options.sceneSize ?? { w: 1920, h: 1080 }) }, ...(options.sceneBg ? { scene_bg: options.sceneBg } : {}) },
    block_terms: [], revision: 1
  };
  let latestTopfi: Record<string, unknown> = {
    enabled: options.topfiEnabled ?? false, embed: { x: 1245, foot: 818, size: 510, subtitles: true },
    preview_media_id: options.topfiPreviewMediaId ?? null,
    scene_place: { scene: { w: 1920, h: 1080 }, ...(options.topfiPlace ?? { x: 64.84, y: 28.52, sw: 26.56 }) }
  };
  const releaseAlerts: Array<() => void> = [];
  let isHoldingAlerts = options.deferAlerts === true;
  const releaseAlertsRefetch: Array<() => void> = [];
  const releaseConfig: Array<() => void> = [];
  const releaseConfigPut: Array<() => void> = [];
  const releaseTopfi: Array<() => void> = [];
  const releaseSceneSave: Array<() => void> = [];
  const releaseEditorAlertSave: Array<() => void> = [];
  const releaseAlertDetailRead: Array<() => void> = [];
  let deferredAlertDetailId: number | undefined;
  let detailReadAborted = false;
  let deferNextAlertsRefetch = false;
  let deferredConfigPut = false;
  let deferredEditorAlertSave = false;
  let alertsFailureCount = options.failFirstAlerts ? 1 : 0;
  let configFailureCount = options.failFirstConfig ? 1 : 0;
  let topfiFailureCount = options.failFirstTopfi ? 1 : 0;
  let topfiStatusFailureCount = 0;
  const releaseTopfiGet: Array<() => void> = [];
  const releaseTopfiStatus: Array<() => void> = [];
  let deferNextTopfiGet = false;
  let deferNextTopfiStatus = false;
  let topfiStatusAborted = false;
  const holdResponse = (resolvers: Array<() => void>, response: () => Response, signal?: AbortSignal | null,
    onAbort?: () => void): Promise<Response> => {
    const pending = new Promise<Response>((resolve) => {
      const release = (): void => {
        pendingResponseReleases.delete(release);
        resolve(response());
      };
      resolvers.push(release);
      pendingResponseReleases.add(release);
    });
    return waitForAbortableGate(pending, signal, onAbort);
  };
  const releaseAll = (resolvers: Array<() => void>): void => {
    for (const release of resolvers.splice(0)) release();
  };
  /** Jemand anderes war schneller; der Alert steht danach woanders. */
  const conflictAt = (alertRecord: SceneTestAlert): Response => {
    latestAlert = { ...latestAlert, revision: Math.max(latestAlert.revision, alertRecord.revision) + 1,
      doc: { ...latestAlert.doc, frame: { w: 1920, h: 1080, x: 4, y: 7, sw: 80 } } };
    latestAlerts = latestAlerts.map((item) => item.id === latestAlert.id ? latestAlert : item);
    return Response.json({ error: "revision_conflict" }, { status: 409 });
  };
  const fetcher = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input), "https://alertwerk.test");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    calls.push({ url: url.pathname, method, body });
    if (url.pathname.endsWith("/alerts") && method === "GET") {
      if (alertsFailureCount > 0) {
        alertsFailureCount -= 1;
        return Response.json({ error: "network_error" }, { status: 500 });
      }
      if (isHoldingAlerts) return holdResponse(releaseAlerts, () => Response.json({ alerts: latestAlerts }), init.signal);
      if (deferNextAlertsRefetch) {
        deferNextAlertsRefetch = false;
        const staleAlerts = structuredClone(latestAlerts);
        return holdResponse(releaseAlertsRefetch, () => Response.json({ alerts: staleAlerts }), init.signal);
      }
      return Response.json({ alerts: latestAlerts });
    }
    if (url.pathname.endsWith("/overlays") && options.sceneUrl) {
      return Response.json({ overlays: [{ key: "main", record_id: null, revision: null, name: "Erste Szene", w: 1920, h: 1080,
        url: options.sceneUrl, alerts: 1, widgets: 0, topfi: true, connected: 0 }] });
    }
    if (url.pathname.endsWith("/usage")) {
      const id = Number(url.pathname.split("/").at(-2));
      const used = latestAlerts.find((item) => item.id === id)!;
      return Response.json({ alert: { id, revision: used.revision, record_id: used.record_id }, rules: [], events: [] });
    }
    const alertId = Number(url.pathname.split("/").at(-1));
    const alertRecord = latestAlerts.find((item) => item.id === alertId);
    if (url.pathname.includes("/alerts/") && method === "DELETE" && alertRecord) {
      latestAlerts = latestAlerts.filter((item) => item.id !== alertId);
      return new Response(null, { status: 204 });
    }
    if (url.pathname.includes("/alerts/") && method === "GET" && alertRecord) {
      if (deferredAlertDetailId === alertId) {
        deferredAlertDetailId = undefined;
        return holdResponse(releaseAlertDetailRead, () => Response.json(alertRecord), init.signal,
          () => { detailReadAborted = true; });
      }
      return Response.json(alertRecord);
    }
    if (url.pathname.endsWith("/overlays/main/content") && method === "PUT") {
      const saveScene = (): Response => {
        const { x, y, sw } = latestTopfi.scene_place as { x: number; y: number; sw: number };
        const { w, h } = (latestConfig.config as { alert_box: { w: number; h: number } }).alert_box;
        const saved = options.sceneConflict ? null : applyContent({ scenes: [], alerts: latestAlerts, widgets: [], topfi: { x, y, sw },
          mainSize: { w, h } }, "main", body as SceneContent);
        if (!saved) return conflictAt(latestAlert);
        if (saved instanceof Response) return saved;
        latestAlerts = saved.state.alerts as SceneTestAlert[];
        latestAlert = latestAlerts.find((item) => item.id === latestAlert.id) ?? latestAlert;
        latestTopfi = { ...latestTopfi, scene_place: { ...latestTopfi.scene_place as object, ...saved.state.topfi } };
        if (body?.size) latestConfig = { ...latestConfig, revision: Number(latestConfig.revision) + 1, config: {
          ...(latestConfig.config as object), alert_box: { preset: presetOf(saved.state.mainSize.w, saved.state.mainSize.h), ...saved.state.mainSize } } };
        return saved.answer;
      };
      if (!options.deferSceneSave) return saveScene();
      return holdResponse(releaseSceneSave, saveScene, init.signal);
    }
    if (url.pathname.includes("/alerts/") && method === "PUT" && alertRecord) {
      const saveAlert = (): Response => {
        if (body?.expected_revision !== alertRecord.revision) return conflictAt(alertRecord);
        if (body?.expected_record_id !== alertRecord.record_id) return Response.json({ error: "record_identity_conflict" }, { status: 409 });
        const saved = { ...alertRecord, name: String(body?.name ?? alertRecord.name),
          doc: (body?.doc as AlertDocument | undefined) ?? alertRecord.doc, revision: alertRecord.revision + 1 };
        latestAlerts = latestAlerts.map((item) => item.id === saved.id ? saved : item);
        if (saved.id === latestAlert.id) latestAlert = saved;
        return Response.json(saved);
      };
      if (options.deferEditorAlertSave && !deferredEditorAlertSave) {
        deferredEditorAlertSave = true;
        return holdResponse(releaseEditorAlertSave, saveAlert, init.signal);
      }
      return saveAlert();
    }
    if (url.pathname.endsWith("/media")) return Response.json({ media: options.media ?? [
      { id: 8, kind: "image", name: "Wolken", mime: "image/png", bytes: 42, duration_ms: null, url: "/media/clouds" }
    ] });
    if (url.pathname.endsWith("/config") && method === "PUT") {
      if (body?.expected_revision !== latestConfig.revision) return Response.json({ error: "revision_conflict" }, { status: 409 });
      const updates = Object.fromEntries(Object.entries(body ?? {}).filter(([key]) => key !== "expected_revision"));
      latestConfig = { ...latestConfig, config: { ...(latestConfig.config as object), ...updates }, revision: Number(latestConfig.revision) + 1 };
      if (options.deferFirstConfigPut && !deferredConfigPut) {
        deferredConfigPut = true;
        const saved = structuredClone(latestConfig);
        return holdResponse(releaseConfigPut, () => Response.json(saved), init.signal);
      }
      return Response.json(latestConfig);
    }
    if (url.pathname.endsWith("/config")) {
      if (configFailureCount > 0) {
        configFailureCount -= 1;
        return Response.json({ error: "network_error" }, { status: 500 });
      }
      if (options.deferConfig && method === "GET") {
        return holdResponse(releaseConfig, () => Response.json(latestConfig), init.signal);
      }
      return Response.json(latestConfig);
    }
    if (url.pathname.endsWith("/topfi") && method === "PUT") {
      const embed = { ...(latestTopfi.embed as Record<string, unknown>), ...(body?.embed as Record<string, unknown> ?? {}) };
      const placePatch = body?.scene_place as Partial<{ x: number; y: number; sw: number }> | undefined;
      const place = placePatch ? { ...(latestTopfi.scene_place as { x: number; y: number; sw: number }), ...placePatch } : undefined;
      const expectedPlace = body?.expected_scene_place as { x: number; y: number; sw: number } | undefined;
      const currentPlace = latestTopfi.scene_place as { x: number; y: number; sw: number };
      if (expectedPlace && (expectedPlace.x !== currentPlace.x || expectedPlace.y !== currentPlace.y || expectedPlace.sw !== currentPlace.sw)) {
        return Response.json({ error: "revision_conflict" }, { status: 409 });
      }
      if (place) {
        embed.x = Math.round(place.x / 100 * 1920);
        embed.size = Math.round(place.sw / 100 * 1920);
        embed.foot = Math.round(place.y / 100 * 1080) + Number(embed.size);
      }
      latestTopfi = { ...latestTopfi, ...body, embed, scene_place: { scene: { w: 1920, h: 1080 },
        ...(place ?? latestTopfi.scene_place as object) } };
      return Response.json(latestTopfi);
    }
    if (url.pathname.endsWith("/topfi/status")) {
      if (deferNextTopfiStatus && method === "GET") {
        deferNextTopfiStatus = false;
        return holdResponse(releaseTopfiStatus, () => Response.json({ ready: true, reason: null, busy: false,
          budget: { available: true } }), init.signal, () => { topfiStatusAborted = true; });
      }
      if (options.topfiStatusError === "topfi_not_configured") {
        return Response.json({ error: "topfi_not_configured" }, { status: 503 });
      }
      if (topfiStatusFailureCount > 0) {
        topfiStatusFailureCount -= 1;
        return Response.json({ error: "topfi_status_failed" }, { status: 502 });
      }
      if (options.topfiStatus) return Response.json(options.topfiStatus);
      return Response.json(options.topfiStatusUnchecked ? { configured: true, enabled: true, ready: false,
        reason: null, busy: false, checking: false, budget: { available: false }, last: null } : {
        ready: options.topfiStatusReady ?? options.topfiEnabled ?? false,
        reason: options.topfiStatusReason ?? null, busy: options.topfiStatusReason === "busy",
        budget: { available: options.topfiStatusReason !== "budget_exhausted" }
      });
    }
    if (url.pathname.endsWith("/topfi")) {
      if (topfiFailureCount > 0) {
        topfiFailureCount -= 1;
        return Response.json({ error: "network_error" }, { status: 500 });
      }
      if (deferNextTopfiGet && method === "GET") {
        deferNextTopfiGet = false;
        const staleTopfi = structuredClone(latestTopfi);
        return holdResponse(releaseTopfiGet, () => Response.json(staleTopfi), init.signal);
      }
      if (options.deferTopfi && method === "GET") {
        return holdResponse(releaseTopfi, () => Response.json(latestTopfi), init.signal);
      }
      return Response.json(latestTopfi);
    }
    if (url.pathname.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
    if (url.pathname.endsWith("/links")) return Response.json({ links: { overlay: "https://overlay.test/scene" } });
    if (url.pathname.endsWith("/rules")) return Response.json({ rules: [] });
    return Response.json({});
  };
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  client.setQueryData(keys.rules("scene-channel"), { rules: [] });
  const appView = (active: boolean) => <QueryClientProvider client={client}>
    <Toasts />
    <SceneTestShell active={active} selectedTarget={options.selectedTarget} onOpenTopfiSettings={options.onOpenTopfiSettings} />
  </QueryClientProvider>;
  const view = render(appView(true));
  return {
    ...view,
    client,
    calls,
    setActive(active: boolean) { view.rerender(appView(active)); },
    get latestAlert() { return latestAlert; },
    addAlert(alert: SceneTestAlert) {
      latestAlerts = [...latestAlerts.filter((item) => item.id !== alert.id), structuredClone(alert)];
      client.setQueryData(keys.alerts("scene-channel"), { alerts: latestAlerts });
    },
    refreshAlert(alert: SceneTestAlert) {
      const refreshed = structuredClone(alert);
      if (latestAlert.id === refreshed.id) latestAlert = refreshed;
      latestAlerts = latestAlerts.map((item) => item.id === refreshed.id ? refreshed : item);
      client.setQueryData(keys.alerts("scene-channel"), { alerts: latestAlerts });
    },
    refreshAlertById(alert: SceneTestAlert) {
      const refreshed = structuredClone(alert);
      if (latestAlert.id === refreshed.id) latestAlert = refreshed;
      latestAlerts = latestAlerts.map((item) => item.id === refreshed.id ? refreshed : item);
      client.setQueryData(keys.alerts("scene-channel"), { alerts: latestAlerts });
    },
    finishAlertsLoad() { isHoldingAlerts = false; releaseAll(releaseAlerts); },
    finishConfigLoad() { releaseAll(releaseConfig); },
    finishTopfiLoad() { releaseAll(releaseTopfi); },
    deferNextTopfiGet() { deferNextTopfiGet = true; },
    finishTopfiGet() { releaseAll(releaseTopfiGet); },
    deferNextTopfiStatus() { deferNextTopfiStatus = true; },
    finishTopfiStatus() { releaseAll(releaseTopfiStatus); },
    get topfiStatusAborted() { return topfiStatusAborted; },
    finishSceneSave() { releaseAll(releaseSceneSave); },
    finishEditorAlertSave() { releaseAll(releaseEditorAlertSave); },
    deferNextAlertsRefetch() { deferNextAlertsRefetch = true; },
    finishAlertsRefetch() { releaseAll(releaseAlertsRefetch); },
    finishConfigPut() { releaseAll(releaseConfigPut); },
    failNextTopfiStatus() { topfiStatusFailureCount += 1; },
    deferAlertDetailRead(id: number) { deferredAlertDetailId = id; },
    finishAlertDetailRead() { releaseAll(releaseAlertDetailRead); },
    get detailReadAborted() { return detailReadAborted; },
    failNextAlerts() { alertsFailureCount = 1; },
    recoverAlerts() { alertsFailureCount = 0; client.setQueryData(keys.alerts("scene-channel"), { alerts: latestAlerts }); },
    remoteUpdateTopfi(value: Record<string, unknown>) { latestTopfi = structuredClone(value); },
    remoteUpdateConfig(value: Record<string, unknown>) {
      latestConfig = structuredClone(value);
      client.setQueryData(keys.config("scene-channel"), latestConfig);
    },
    get latestConfig() { return latestConfig; },
    get latestTopfi() { return latestTopfi; }
  } satisfies SceneTestHarness & ReturnType<typeof render>;
}

export function seedSceneQuery(client: QueryClient, channelId: string, alert: SceneTestAlert): void {
  client.setQueryData(keys.alerts(channelId), { alerts: [alert] });
}

/** Aus der Szene in den Alert-Editor oder zu „Widgets“: wählen, dann der Weg rechts. */
export function openFromScene(id: string, heldRecord?: string): void {
  // Zu einem Widget führt der Weg nur, solange „Widgets“ Eingaben dafür hält.
  if (heldRecord !== undefined) act(() => setWidgetHolds({ form: heldRecord }));
  fireEvent.click(document.querySelector(`.scene-list-row[data-target-id="${id}"]`)!);
  fireEvent.click(document.querySelector(`[data-scene-settings] [data-scene-open="${id}"]`)!);
}

const leaveDialog = () => document.querySelector<HTMLElement>("dialog[data-leave-ask][open]");

/** Der Titel des Dialogs beim Verlassen, `null` ohne ihn. */
export const leaveQuestion = (): string | null => leaveDialog()?.querySelector("h2")?.textContent ?? null;

/** Beantwortet den Dialog beim Verlassen. */
export async function answerLeave(name: "Abbrechen" | "Verwerfen" | "Speichern"): Promise<void> {
  const found = [...leaveDialog()?.querySelectorAll("button") ?? []].find((button) => button.textContent === name);
  if (!found) throw new Error(`Kein Dialog mit „${name}“`);
  await act(async () => {
    fireEvent.click(found);
    await new Promise((done) => { setTimeout(done, 30); });
  });
}
