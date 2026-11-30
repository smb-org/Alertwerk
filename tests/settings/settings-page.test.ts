import { describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { renderChannelsPage, renderRulesPage } from "../../src/settings";

describe("settings page shell", () => {
  it("links the settings header to channel selection", () => {
    const markup = renderRulesPage("1234", "fixture_channel");
    const window = new Window({ url: "https://alertwerk.test/settings/1234" });
    window.document.write(markup);

    expect(window.document.querySelector('.global-header a[href="/channels"]')?.textContent).toBe("Kanäle");
  });

  it("keeps fixed feedback from intercepting controls and lets logout retry after failure", async () => {
    const settingsMarkup = renderRulesPage("1234", "fixture_channel");
    const settingsWindow = new Window({ url: "https://alertwerk.test/settings/1234" });
    settingsWindow.document.write(settingsMarkup);
    const settingsToast = settingsWindow.document.querySelector("[data-toast]") as unknown as HTMLElement;
    settingsToast.hidden = false;
    expect(settingsWindow.getComputedStyle(settingsToast as never).pointerEvents).toBe("none");
    const retry = settingsWindow.document.createElement("button");
    settingsToast.appendChild(retry as never);
    expect(settingsWindow.getComputedStyle(retry as never).pointerEvents).toBe("auto");
    await settingsWindow.happyDOM.abort();

    const calls: Array<{ path: string; method: string }> = [];
    const channelsWindow = new Window({ url: "https://alertwerk.test/channels" });
    Object.defineProperty(channelsWindow, "fetch", { value: vi.fn(async (input: RequestInfo | URL,
      init: RequestInit = {}) => {
      calls.push({ path: String(input), method: init.method ?? "GET" });
      return new Response(null, { status: 503 });
    }), configurable: true });
    channelsWindow.document.write(renderChannelsPage([], "1234"));
    const script = channelsWindow.document.querySelector("script")!;
    channelsWindow.eval(script.textContent ?? "");
    const logout = channelsWindow.document.querySelector("[data-logout]") as unknown as HTMLButtonElement;
    logout.click();
    await vi.waitFor(() => expect(channelsWindow.document.querySelector("[data-channel-toast]")?.hasAttribute("hidden")).toBe(false));
    const channelToast = channelsWindow.document.querySelector("[data-channel-toast]")!;
    expect(channelsWindow.getComputedStyle(channelToast as never).pointerEvents).toBe("none");
    logout.click();
    await vi.waitFor(() => expect(calls.filter((call) => call.path === "/auth/logout")).toHaveLength(2));
    expect(calls.every((call) => call.method === "POST")).toBe(true);
    await channelsWindow.happyDOM.abort();
  });

  it("keeps all settings areas, fixed feedback regions, and the editor controls in the rendered page", () => {
    const markup = renderRulesPage("1234", "fixture_channel");
    const window = new Window({ url: "https://alertwerk.test/settings" });
    window.document.write(markup);
    expect(markup).toContain(".canvas-stage .aw-layer.is-invalid");

    expect(window.document.querySelectorAll('[role="tab"]')).toHaveLength(8);
    for (const panel of ["rules", "alerts", "lists", "media", "voice", "topfi", "connection", "event-log"]) {
      expect(window.document.querySelector(`[data-panel="${panel}"]`)).not.toBeNull();
    }
    const statusOptions = [...window.document.querySelectorAll("[data-log-status] option")] as unknown as Array<{ value: string }>;
    expect(statusOptions.map((option) => option.value)).toContain("delegated");
    const eventLogPanel = window.document.querySelector('[data-panel="event-log"]')!;
    expect(eventLogPanel.querySelectorAll("h1")).toHaveLength(1);
    expect(eventLogPanel.querySelector("h1")?.textContent).toBe("Event-Log");
    expect(eventLogPanel.querySelector("[data-event-log-state]")).toBeNull();
    expect(eventLogPanel.querySelector("[data-event-log-list]")?.getAttribute("role")).toBe("region");
    expect(eventLogPanel.querySelector("[data-event-log-detail]")?.getAttribute("aria-live")).toBe("polite");
    const settingsData = JSON.parse(window.document.querySelector("#settings-data")!.textContent!) as {
      logTypes: string[]; eventLabels: Record<string, string>; actionLabels: Record<string, string>;
    };
    expect(settingsData.logTypes).toContain("stream.online");
    expect(settingsData.eventLabels["channel.raid"]).toBe("Raid");
    expect(settingsData.actionLabels.alert).toBe("Alert abspielen");
    for (const selector of ["[data-page-save]", "[data-page-discard]", "[data-toast]", "[data-canvas-stage]",
      "[data-layer-list]", "[data-properties]", "[data-timeline]", "[data-media-upload]", "[data-member-logins]"]) {
      expect(window.document.querySelector(selector)).not.toBeNull();
    }
    expect(window.document.querySelector(".savebar")?.getAttribute("class")).toContain("savebar");
    expect(window.document.querySelector("[data-logout]")?.tagName).toBe("BUTTON");
    expect(window.document.querySelector('a[href="/auth/logout"]')).toBeNull();
    expect((window.document.querySelector("[data-topfi-enabled]") as unknown as { disabled: boolean }).disabled).toBe(true);
    expect(window.document.querySelector("[data-panel='topfi']")?.textContent)
      .toContain("Verfügbar, sobald Topfi verbunden ist");
    expect(markup).toContain(".savebar{position:fixed");
    expect(markup).toContain(".toast-region{position:fixed");
    expect(markup).toContain(".event-log-row:focus-visible");
    expect(markup).not.toContain("window.scrollTo");
  });

  it("uses CSP nonces and keeps growing lists below their controls", () => {
    const markup = renderRulesPage("1234", "fixture_channel");
    const window = new Window({ url: "https://alertwerk.test/settings" });
    window.document.write(markup);
    const nonces = [...window.document.querySelectorAll("script[nonce], style[nonce]")]
      .map((element) => element.getAttribute("nonce"));
    expect(nonces.length).toBeGreaterThan(0);
    expect(new Set(nonces).size).toBe(1);
    expect([...window.document.querySelectorAll("script, style")].every((element) => element.hasAttribute("nonce"))).toBe(true);
    expect(markup).not.toContain("script-src 'unsafe-inline'");
    expect(markup).not.toContain("style-src 'unsafe-inline'");
    const rulesPanel = window.document.querySelector('[data-panel="rules"]')!;
    expect(rulesPanel.contains(window.document.querySelector("#rules")!)).toBe(true);
    const listPanel = window.document.querySelector('[data-panel="lists"]')!;
    const memberItems = listPanel.querySelector("[data-member-items]")!;
    const memberAdd = listPanel.querySelector(".member-add-row")!;
    const blockTerms = listPanel.querySelector("[data-block-terms]")!;
    expect((memberItems.compareDocumentPosition(memberAdd) & window.Node.DOCUMENT_POSITION_FOLLOWING))
      .toBe(window.Node.DOCUMENT_POSITION_FOLLOWING);
    expect((memberAdd.compareDocumentPosition(blockTerms) & window.Node.DOCUMENT_POSITION_FOLLOWING))
      .toBe(window.Node.DOCUMENT_POSITION_FOLLOWING);
    const connectionPanel = window.document.querySelector('[data-panel="connection"]')!;
    expect((connectionPanel.querySelector(".toolbar")!.compareDocumentPosition(connectionPanel.querySelector("[data-connection-details]")!)
      & window.Node.DOCUMENT_POSITION_FOLLOWING)).toBe(window.Node.DOCUMENT_POSITION_FOLLOWING);
    expect(window.document.querySelector("[data-upload-progress]")?.parentElement?.classList.contains("upload-progress-slot")).toBe(true);
  });

  it("changes the active tab and saves the chosen standard voice through the settings API", async () => {
    const window = new Window({ url: "https://alertwerk.test/settings" });
    const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      requests.push({ path: url.pathname, method: init.method ?? "GET", ...(body ? { body } : {}) });
      if (url.pathname.endsWith("/config")) return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: [], revision: 1 });
      if (url.pathname.endsWith("/voices") && init.method === "PUT") return Response.json({ voice: body?.voice });
      if (url.pathname.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
      if (url.pathname.endsWith("/topfi/status")) return Response.json({ ready: true });
      if (url.pathname.endsWith("/topfi")) return Response.json({ enabled: true, embed: { x: 1, foot: 2, size: 3, subtitles: true } });
      if (url.pathname.endsWith("/lists")) return Response.json({ lists: [] });
      if (url.pathname.endsWith("/media")) return Response.json({ media: [] });
      if (url.pathname.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [] });
      if (url.pathname.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] }, sync: { status: "ok" } });
      if (url.pathname.endsWith("/links")) return Response.json({ links: {} });
      if (url.pathname.endsWith("/auth/me")) return Response.json({ channels: [] });
      if (url.pathname.endsWith("/members")) return Response.json({ members: [] });
      return Response.json({});
    });
    Object.defineProperty(window, "fetch", { value: fetchMock, configurable: true });
    window.document.write(renderRulesPage("1234", "fixture_channel"));
    const script = [...window.document.querySelectorAll("script")]
      .find((element) => element.textContent?.includes("initSettingsPage"));
    expect(script).toBeDefined();
    window.eval(script!.textContent!);
    await vi.waitFor(() => expect(requests.some((entry) => entry.path.endsWith("/voices"))).toBe(true));

    const voiceTab = window.document.querySelector('[data-section="voice"]') as unknown as HTMLButtonElement;
    voiceTab.click();
    expect(voiceTab.getAttribute("aria-selected")).toBe("true");
    const select = window.document.querySelector("[data-default-voice]") as unknown as HTMLSelectElement;
    select.value = "de-DE-Neural2-A";
    select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    const save = window.document.querySelector("[data-page-save]") as unknown as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    save.click();
    await vi.waitFor(() => expect(requests.some((entry) => entry.path.endsWith("/voices") && entry.method === "PUT"))
      .toBe(true));
    expect(requests.find((entry) => entry.path.endsWith("/voices") && entry.method === "PUT")?.body)
      .toEqual({ voice: "de-DE-Neural2-A" });
    await window.happyDOM.abort();
  });

  it("loads broadcaster status from the global session route", async () => {
    const window = new Window({ url: "https://alertwerk.test/settings" });
    const paths: string[] = [];
    Object.defineProperty(window, "fetch", { value: vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test"); paths.push(url.pathname);
      if (url.pathname.endsWith("/config")) return Response.json({ config: {}, block_terms: [], revision: 1 });
      if (url.pathname.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
      if (url.pathname.endsWith("/topfi/status")) return Response.json({ ready: true });
      if (url.pathname.endsWith("/topfi")) return Response.json({ enabled: true, embed: { x: 1, foot: 2, size: 3, subtitles: true } });
      if (url.pathname.endsWith("/lists")) return Response.json({ lists: [] });
      if (url.pathname.endsWith("/media")) return Response.json({ media: [] });
      if (url.pathname.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [] });
      if (url.pathname.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] } });
      if (url.pathname.endsWith("/links")) return Response.json({ links: {} });
      if (url.pathname === "/auth/me") return Response.json({ channels: [] });
      if (url.pathname.endsWith("/members")) return Response.json({ members: [] });
      return Response.json({});
    }), configurable: true });
    window.document.write(renderRulesPage("1234", "fixture_channel"));
    const script = [...window.document.querySelectorAll("script")].find((element) => element.textContent?.includes("initSettingsPage"));
    window.eval(script!.textContent!);
    await vi.waitFor(() => expect(paths, `${paths.join(" | ")} :: ${window.document.querySelector("[data-toast]")?.textContent}`)
      .toContain("/auth/me"));
    expect(paths).not.toContain("/api/c/1234/auth/me");
    await window.happyDOM.abort();
  });

  it("keeps config conflicts visible, offers reload, and sends only the captured changed field", async () => {
    const window = new Window({ url: "https://alertwerk.test/settings" });
    const puts: Array<Record<string, unknown>> = [];
    let configReads = 0;
    Object.defineProperty(window, "fetch", { value: vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/config") && init.method === "PUT") {
        puts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Response.json({ error: "revision_conflict", revision: 3 }, { status: 409 });
      }
      if (url.pathname.endsWith("/config")) {
        configReads += 1;
        const blockTerms = configReads > 1 ? ["remote-term"] : ["saved-term"];
        return Response.json({ config: { timezone: "Europe/Berlin", follow_wave: { threshold: 10, window_s: 60 } }, block_terms: blockTerms, revision: 2 });
      }
      if (url.pathname.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
      if (url.pathname.endsWith("/topfi/status")) return Response.json({ ready: true });
      if (url.pathname.endsWith("/topfi")) return Response.json({ enabled: true, embed: { x: 1, foot: 2, size: 3, subtitles: true } });
      if (url.pathname.endsWith("/lists")) return Response.json({ lists: [] });
      if (url.pathname.endsWith("/media")) return Response.json({ media: [] });
      if (url.pathname.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [] });
      if (url.pathname.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] } });
      if (url.pathname.endsWith("/links")) return Response.json({ links: {} });
      if (url.pathname === "/auth/me") return Response.json({ channels: [] });
      if (url.pathname.endsWith("/members")) return Response.json({ members: [] });
      return Response.json({});
    }), configurable: true });
    window.document.write(renderRulesPage("1234", "fixture_channel"));
    const script = [...window.document.querySelectorAll("script")].find((element) => element.textContent?.includes("initSettingsPage"));
    window.eval(script!.textContent!);
    const listsTab = window.document.querySelector('[data-section="lists"]') as unknown as HTMLButtonElement;
    await vi.waitFor(() => expect((window.document.querySelector("[data-block-terms]") as unknown as HTMLTextAreaElement)?.value)
      .toBe("saved-term"));
    listsTab.click();
    const terms = window.document.querySelector("[data-block-terms]") as unknown as HTMLTextAreaElement;
    terms.value = "draft-term";
    terms.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    (window.document.querySelector("[data-page-save]") as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ expected_revision: 2, block_terms: ["draft-term"] });
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Konflikt"));
    const reload = [...window.document.querySelectorAll("[data-toast] button")]
      .find((button) => button.textContent === "Neu laden") as unknown as HTMLButtonElement | undefined;
    expect(reload).toBeDefined();
    reload!.click();
    await vi.waitFor(() => expect(terms.value).toBe("remote-term"));
    expect(puts).toHaveLength(1);
    await window.happyDOM.abort();
  });

  it("discards only the active settings section and restores its saved value", async () => {
    const window = new Window({ url: "https://alertwerk.test/settings" });
    const requests: string[] = [];
    Object.defineProperty(window, "fetch", { value: vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test"); requests.push(url.pathname);
      if (url.pathname.endsWith("/config")) return Response.json({ config: {}, block_terms: ["saved"], revision: 1 });
      if (url.pathname.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
      if (url.pathname.endsWith("/topfi/status")) return Response.json({ ready: true });
      if (url.pathname.endsWith("/topfi")) return Response.json({ enabled: true, embed: { x: 1, foot: 2, size: 3, subtitles: true } });
      if (url.pathname.endsWith("/lists")) return Response.json({ lists: [] });
      if (url.pathname.endsWith("/media")) return Response.json({ media: [] });
      if (url.pathname.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [] });
      if (url.pathname.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] } });
      if (url.pathname.endsWith("/links")) return Response.json({ links: {} });
      if (url.pathname === "/auth/me") return Response.json({ channels: [] });
      if (url.pathname.endsWith("/members")) return Response.json({ members: [] });
      return Response.json({});
    }), configurable: true });
    window.document.write(renderRulesPage("1234", "fixture_channel"));
    const script = [...window.document.querySelectorAll("script")].find((element) => element.textContent?.includes("initSettingsPage"));
    window.eval(script!.textContent!);
    const listsTab = window.document.querySelector('[data-section="lists"]') as unknown as HTMLButtonElement;
    listsTab.click();
    const terms = window.document.querySelector("[data-block-terms]") as unknown as HTMLTextAreaElement;
    terms.value = "unsaved terms"; terms.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    const voiceTab = window.document.querySelector('[data-section="voice"]') as unknown as HTMLButtonElement;
    voiceTab.click();
    const voice = window.document.querySelector("[data-default-voice]") as unknown as HTMLSelectElement;
    voice.value = "de-DE-Neural2-A"; voice.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    (window.document.querySelector("[data-page-discard]") as unknown as HTMLButtonElement).click();
    expect(voice.value).toBe("de-DE-Neural2-B");
    listsTab.click();
    expect(terms.value).toBe("unsaved terms");
    expect((window.document.querySelector("[data-page-save]") as unknown as HTMLButtonElement).disabled).toBe(false);
    expect(requests.some((path) => path.endsWith("/voices"))).toBe(true);
    await window.happyDOM.abort();
  });
});
