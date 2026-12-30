import { waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { releasePendingAbortableGates, waitForAbortableGate } from "../abort-aware-gate";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { keys } from "../../src/dashboard/data/keys";
import { renderDashboard } from "./test-utils";

export type Call = { path: string; method: string; body?: Record<string, unknown> };
const pendingTopfiReleases = new Set<() => void>();

function holdTopfiResponse(releases: Array<() => void>, response: () => Response,
  signal?: AbortSignal | null): Promise<Response> {
  const pending = new Promise<Response>((resolve) => {
    const release = (): void => {
      pendingTopfiReleases.delete(release);
      resolve(response());
    };
    releases.push(release);
    pendingTopfiReleases.add(release);
  });
  return waitForAbortableGate(pending, signal);
}

/** Stellt die ganze Einstellungsseite gegen eine nachgebaute API dar. */
export async function setup(options: {
  path?: string;
  status?: Record<string, unknown>;
  statusCode?: number;
  topfiStatus?: Record<string, unknown>;
  subscriptions?: Record<string, unknown>;
  links?: Record<string, unknown>;
  linksFailure?: boolean;
  /** Antwort von `GET /overlays`. */
  overlays?: Array<Record<string, unknown>>;
  topfi?: Record<string, unknown>;
  deferTopfi?: boolean;
  deferTopfiPut?: boolean;
  topfiStatusFailure?: boolean;
  topfiLoadFailure?: boolean;
  topfiNotConfigured?: boolean;
  topfiCheckFailure?: "rate_limited" | "network";
  topfiSecretsFailure?: string;
  deferTopfiSecrets?: boolean;
  deferTopfiCheck?: boolean;
  deferConfig?: boolean;
  deferTopfiStatus?: boolean;
  deferVoicePreview?: boolean;
  voicePreviewFailure?: string;
  config?: Record<string, unknown>;
  members?: Array<{ userId: string; login: string; role: string }>;
  me?: Record<string, unknown>;
  role?: string;
  channelStatus?: string;
  /** Das angemeldete Konto; ohne Angabe ist offen, ob der Kanal der eigene ist. */
  userId?: string;
} = {}) {
  const calls: Call[] = [];
  let latestTopfi = options.topfi ?? {
    enabled: false, preview_media_id: null, embed: { x: 100, foot: 200, size: 300, subtitles: true },
    scene_place: { scene: { w: 1920, h: 1080 }, x: 64.84, y: 28.52, sw: 26.56 }
  };
  let latestTopfiStatus = options.topfiStatus ?? {
    configured: true, enabled: options.topfi?.enabled !== false, ready: true, checking: false,
    last: { at: 1, ready: true, reason: null, busy: false, budget: { available: true } }
  };
  let latestVoice = "de-DE-Neural2-B";
  let topfiStatusFailure = options.topfiStatusFailure === true;
  let topfiLoadFailure = options.topfiLoadFailure === true;
  let topfiNotConfigured = options.topfiNotConfigured === true;
  let topfiSecretsFailure = options.topfiSecretsFailure;
  const releaseTopfiSecrets: Array<() => void> = [];
  const releaseTopfiCheck: Array<() => void> = [];
  const releaseTopfiLoad: Array<() => void> = [];
  const releaseTopfiPut: Array<() => void> = [];
  const releaseVoicePreview: Array<() => void> = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const method = init.method ?? "GET";
    const call: Call = { path: url.pathname, method,
      ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) };
    calls.push(call);
    if (url.pathname === "/api/channels") return Response.json({ user_id: options.userId, channels: [
      { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: options.channelStatus ?? "active",
        role: options.role ?? "owner" }
    ] });
    if (url.pathname === "/auth/me") return Response.json(options.me ?? { channels: [
      { channel_id: "1234", login: "fixture_channel", oauth: { status: "authorized", scopes: ["channel:read:subscriptions"] } }
    ] });
    if (url.pathname.endsWith("/voices/preview")) {
      if (options.voicePreviewFailure) return Response.json({ error: options.voicePreviewFailure }, { status: 400 });
      const sample = () => Response.json({ url: "/audio/sample.mp3" });
      return options.deferVoicePreview ? holdTopfiResponse(releaseVoicePreview, sample, init.signal) : sample();
    }
    if (url.pathname.endsWith("/voices")) {
      if (method === "PUT") latestVoice = String(call.body?.voice);
      return Response.json({ voice: latestVoice });
    }
    if (url.pathname.endsWith("/topfi/status")) {
      if (options.deferTopfiStatus) return holdTopfiResponse([], () => Response.json(latestTopfiStatus), init.signal);
      if (topfiStatusFailure) throw new Error("offline");
      if (topfiNotConfigured) {
        return Response.json({ ...(options.topfiStatus ? latestTopfiStatus : {}), error: "topfi_not_configured" }, { status: 503 });
      }
      return Response.json(latestTopfiStatus);
    }
    if (url.pathname.endsWith("/topfi/secrets")) {
      const saveSecrets = () => {
        if (topfiSecretsFailure) return Response.json({ error: topfiSecretsFailure }, { status: 400 });
        if (method === "DELETE") {
          topfiNotConfigured = true;
          latestTopfi = { ...latestTopfi, enabled: false };
          latestTopfiStatus = { ...latestTopfiStatus, configured: false, credentials_stored: false,
            enabled: false, checking: false, last: null };
          return new Response(null, { status: 204 });
        }
        topfiNotConfigured = false;
        latestTopfiStatus = { ...latestTopfiStatus, last: null };
        return Response.json({ ok: true });
      };
      return options.deferTopfiSecrets ? holdTopfiResponse(releaseTopfiSecrets, saveSecrets, init.signal) : saveSecrets();
    }
    if (url.pathname.endsWith("/topfi/check")) {
      if (options.topfiCheckFailure === "network") throw new Error("offline");
      if (options.deferTopfiCheck) return holdTopfiResponse(releaseTopfiCheck,
        () => Response.json({ error: "rate_limited" }, { status: 429 }), init.signal);
      if (options.topfiCheckFailure === "rate_limited") return Response.json({ error: "rate_limited" }, { status: 429 });
      latestTopfiStatus = { ...latestTopfiStatus, checking: true };
      return Response.json({ accepted: true, requested_at: Date.now() });
    }
    if (url.pathname.endsWith("/topfi")) {
      if (method === "PUT") {
        const saveTopfi = () => {
          const embed = { ...(latestTopfi.embed as Record<string, unknown>), ...(call.body?.embed as Record<string, unknown> ?? {}) };
          const requestedPlace = call.body?.scene_place as { x: number; y: number; sw: number } | undefined;
          const expectedPlace = call.body?.expected_scene_place as { x: number; y: number; sw: number } | undefined;
          const currentPlace = latestTopfi.scene_place as { x: number; y: number; sw: number };
          const applyRequestedPlace = requestedPlace && (!expectedPlace ||
            (expectedPlace.x === currentPlace.x && expectedPlace.y === currentPlace.y && expectedPlace.sw === currentPlace.sw));
          if (applyRequestedPlace && requestedPlace) {
            embed.x = Math.round(requestedPlace.x / 100 * 1920);
            embed.size = Math.round(requestedPlace.sw / 100 * 1920);
            embed.foot = Math.round(requestedPlace.y / 100 * 1080) + Number(embed.size);
          }
          const scene_place = applyRequestedPlace && requestedPlace ? requestedPlace : { x: Number(embed.x) / 1920 * 100,
            y: (Number(embed.foot) - Number(embed.size)) / 1080 * 100, sw: Number(embed.size) / 1920 * 100 };
          if (call.body?.enabled === true && topfiNotConfigured) {
            return Response.json({ error: "topfi_not_configured" }, { status: 409 });
          }
          latestTopfi = { ...latestTopfi, ...call.body, embed, scene_place };
          return Response.json(latestTopfi);
        };
        if (options.deferTopfiPut) return holdTopfiResponse(releaseTopfiPut, saveTopfi, init.signal);
        return saveTopfi();
      }
      if (topfiLoadFailure) return Response.json({ error: "internal" }, { status: 500 });
      if (options.deferTopfi) return holdTopfiResponse(releaseTopfiLoad, () => Response.json(latestTopfi), init.signal);
      return Response.json(latestTopfi);
    }
    if (url.pathname.endsWith("/status")) return Response.json(options.status ?? { configured: {}, unconfigured: [] }, { status: options.statusCode ?? 200 });
    if (url.pathname.endsWith("/subscriptions")) return Response.json(options.subscriptions ?? { subscriptions: { ids: [] } });
    if (url.pathname.endsWith("/links") && options.linksFailure) return Response.json({ error: "internal" }, { status: 500 });
    if (url.pathname.endsWith("/links")) return Response.json(options.links ?? { links: {} });
    if (url.pathname.endsWith("/overlays")) return Response.json({ overlays: options.overlays ?? [] });
    if (url.pathname.endsWith("/members")) return Response.json({ members: options.members ?? [] });
    if (url.pathname.endsWith("/config") && options.deferConfig) {
      return holdTopfiResponse([], () => Response.json({ config: {} }), init.signal);
    }
    if (url.pathname.endsWith("/config")) return Response.json(options.config ?? { config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: [], revision: 1 });
    if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [] });
    if (url.pathname.endsWith("/rules/counts")) return Response.json({ counts: {} });
    if (url.pathname.endsWith("/rules")) return Response.json({ rules: [] });
    if (url.pathname.endsWith("/media")) return Response.json({ media: [
      { id: 8, kind: "image", name: "Wolken", mime: "image/png", bytes: 42, duration_ms: null, url: "/media/clouds" }
    ] });
    if (url.pathname.endsWith("/events")) return Response.json({ events: [
      { seq: 40, received_at: 1_735_811_000_000, type: "channel.follow", user_name: "Viewer", summary: "followed", status: "done" }
    ], next_before: null });
    const eventSeq = /\/events\/(\d+)$/u.exec(url.pathname)?.[1];
    if (eventSeq) return Response.json({ event: { seq: Number(eventSeq), type: "channel.raid", user_name: `Raider ${eventSeq}` },
      trace: { rules: [] }, playback: {}, history: [], actions: [] });
    if (url.pathname.endsWith("/lists")) return Response.json({ lists: [] });
    return Response.json({ accepted: true });
  });
  vi.stubGlobal("fetch", fetcher);
  window.history.replaceState(null, "", options.path ?? "/settings/1234#regeln");
  const view = renderDashboard(<SettingsPage channelId="1234" />);
  await waitFor(() => expect(document.querySelector('[data-section="rules"]')).toBeInTheDocument());
  if (!options.deferTopfi && !options.deferConfig && !options.topfiLoadFailure) await waitFor(() => {
    expect(view.client.getQueryData(keys.alerts("1234"))).toBeDefined();
    expect(view.client.getQueryData(keys.config("1234"))).toBeDefined();
    expect(view.client.getQueryData(keys.topfi("1234"))).toBeDefined();
  });
  return { ...view, calls, fetcher, get latestTopfi() { return latestTopfi; },
    refreshTopfi(value: Record<string, unknown>) {
      latestTopfi = structuredClone(value);
      view.client.setQueryData(keys.topfi("1234"), latestTopfi);
    },
    remoteMoveTopfi(value: Record<string, unknown>) { latestTopfi = structuredClone(value); },
    finishTopfiLoad() { for (const release of releaseTopfiLoad.splice(0)) release(); },
    /** Beantwortet die älteste wartende Vorhör-Anfrage. */
    finishVoicePreview() { releaseVoicePreview.shift()?.(); },
    finishTopfiPut() { for (const release of releaseTopfiPut.splice(0)) release(); },
    failTopfiLoad(value: boolean) { topfiLoadFailure = value; },
    failTopfiStatus(value: boolean) { topfiStatusFailure = value; },
    failTopfiSecrets(value: string | undefined) { topfiSecretsFailure = value; },
    finishTopfiSecrets() { for (const release of releaseTopfiSecrets.splice(0)) release(); },
    finishTopfiCheck() { for (const release of releaseTopfiCheck.splice(0)) release(); },
    setTopfiStatus(value: Record<string, unknown>, configured = true) {
      latestTopfiStatus = value;
      topfiNotConfigured = !configured;
    },
    completeTopfiCheck(at: number) {
      latestTopfiStatus = { ...latestTopfiStatus, checking: false,
        last: { at, ready: true, reason: null, busy: false, budget: { available: true } } };
    }
  };
}

export function releasePendingSettingsResponses(): void {
  releasePendingAbortableGates();
  for (const release of pendingTopfiReleases) release();
  pendingTopfiReleases.clear();
}
