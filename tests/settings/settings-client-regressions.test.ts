import { describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { validateUpload } from "../../src/editor";
import { initSettingsPage } from "../../src/settings-client";

type Call = { path: string; search: string; method: string; body?: Record<string, unknown> };

function query<T>(document: { querySelector(selector: string): unknown }, selector: string): T {
  return document.querySelector(selector) as T;
}

function settingsFetch(calls: Call[], respond: (call: Call) => Promise<Response> | Response = () => Response.json({}),
  listMembers: (call: Call) => Promise<Response> | Response = () => Response.json({ members: [], total: 0, next_cursor: null }),
  managerMembers: Array<{ userId: string; login: string; role: string }> = [], mediaItems: unknown[] = [],
  subscriptions: Record<string, unknown> = { subscriptions: { ids: [] } },
  authMe: Record<string, unknown> = { channels: [] }) {
  return vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const call: Call = { path: url.pathname, search: url.search, method: init.method ?? "GET",
      ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) };
    calls.push(call);
    if (url.pathname.endsWith("/config") && call.method === "GET") return Response.json({
      config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: ["saved-term"], revision: 1
    });
    if (url.pathname.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
    if (url.pathname.endsWith("/topfi/status")) return Response.json({ ready: false });
    if (url.pathname.endsWith("/topfi")) return Response.json({ enabled: false,
      embed: { x: 100, foot: 200, size: 300, subtitles: true } });
    if (url.pathname.endsWith("/lists") && call.method === "GET") return Response.json({ lists: [
      { id: 1, record_id: "list-a", name: "List A", system: false, revision: 1 },
      { id: 2, record_id: "list-b", name: "List B", system: false, revision: 1 }
    ] });
    if (url.pathname.includes("/lists/") && url.pathname.endsWith("/members") && call.method === "GET") {
      return listMembers(call);
    }
    if (url.pathname.endsWith("/media")) return Response.json({ media: mediaItems });
    if (url.pathname.endsWith("/status") || url.pathname.endsWith("/links")) return respond(call);
    if (url.pathname.endsWith("/subscriptions")) return Response.json(subscriptions);
    if (url.pathname === "/auth/me") return Response.json(authMe);
    if (url.pathname.endsWith("/members") && !url.pathname.includes("/lists/")) {
      return Response.json({ members: call.method === "GET" ? managerMembers : [] });
    }
    return respond(call);
  });
}

async function initializeSettings(fetcher: typeof fetch, url = "https://alertwerk.test/settings",
  beforeInitialize?: (window: Window) => void): Promise<Window> {
  const window = new Window({ url });
  Object.defineProperty(window, "fetch", { value: fetcher, configurable: true });
  window.document.body.innerHTML = `<nav>${["rules", "alerts", "lists", "media", "voice", "topfi", "connection", "event-log"]
    .map((panel) => `<button data-section="${panel}">${panel}</button>`).join("")}</nav>
    <h1 data-current-section></h1><span data-shell-status></span><span data-aside-queue></span><span data-aside-last-alert></span><button data-logout>Abmelden</button><section data-panel="rules"><h2 data-panel-heading="rules">rules</h2></section>
    <section data-panel="alerts"><h2 data-panel-heading="alerts">alerts</h2><select data-preview-type><option value="channel.follow">follow</option></select>
    <button data-editor-test-send>Test senden</button></section>
    <section data-panel="lists"><h2 data-panel-heading="lists">lists</h2><textarea data-block-terms></textarea><div data-list-items></div>
    <input data-list-name><button data-list-create></button><textarea data-member-logins></textarea>
    <button data-member-add></button><input data-member-search><div data-member-items></div>
    <span data-member-page></span><button data-member-previous></button><button data-member-next></button>
    <div data-list-state></div><div data-member-state></div></section><section data-panel="media"><h2 data-panel-heading="media">media</h2><div data-media-status hidden></div><div data-media-list></div></section>
    <section data-panel="voice"><h2 data-panel-heading="voice">voice</h2><select data-default-voice></select></section><section data-panel="topfi">
    <input type="checkbox" data-topfi-enabled><input data-topfi-x><input data-topfi-foot><input data-topfi-size>
    <input type="checkbox" data-topfi-subtitles><div data-topfi-status></div></section>
    <section data-panel="connection"><div data-connection-status></div><div data-connection-details></div>
    <div data-manager-list></div></section><section data-panel="event-log"><h2 data-panel-heading="event-log">Log</h2>
    <form data-event-log-filters><select data-log-type><option value="">All</option><option value="channel.follow">Follow</option>
    <option value="channel.raid">Raid</option></select><select data-log-status><option value="">All</option></select>
    <select data-log-origin><option value="all">All</option><option value="test">Test</option><option value="real">Real</option></select>
    <select data-log-period><option value="today">Today</option><option value="24h">24h</option><option value="7d">7d</option>
    <option value="custom">Custom</option></select><details data-log-custom-range><input data-log-from><input data-log-to></details>
    <input data-log-user><button type="button" data-log-reset>Reset</button></form>
    <div class="event-log-layout"><section><h3 id="list-heading">Events</h3><span data-log-count></span>
    <div data-event-log-list role="region" aria-labelledby="list-heading"></div><button data-log-more hidden>Older</button></section>
    <aside data-open="false"><h3 data-event-log-detail-heading tabindex="-1">Details</h3><button data-log-close>Close</button>
    <button data-log-replay disabled>Replay</button><div data-event-log-detail role="region" aria-live="polite" aria-busy="false">
    <p>Choose an event</p></div></aside></div></section><span data-toast hidden></span><button data-page-save disabled></button>
    <button data-page-discard disabled></button><span data-page-save-state></span>`;
  const init = initSettingsPage.toString();
  beforeInitialize?.(window);
  window.eval(`(${init})(document.body,{channelId:"fixture",eventLabels:{"channel.follow":"Neuer Follower"},actionLabels:{alert:"Alert abspielen"},catalog:{"channel.follow":[]}},${validateUpload.toString()},[])`);
  await vi.waitFor(() => expect(window.document.querySelector("[data-current-section]")?.textContent).toBe("rules"));
  await vi.waitFor(() => expect(window.document.querySelector("[data-block-terms]")?.textContent).toBeDefined());
  await new Promise((resolve) => setTimeout(resolve, 0));
  return window;
}

describe("settings client race regressions", () => {
  it("shows the EventSub result toast once and removes its query parameter", async () => {
    const calls: Call[] = [];
    let replaceState: ReturnType<typeof vi.spyOn> | undefined;
    const window = await initializeSettings(settingsFetch(calls, undefined, undefined, undefined, [],
      { subscriptions: { ids: [] }, sync: { status: "partial", updatedAt: Date.now() } },
      { channels: [{ channel_id: "fixture", oauth: { status: "authorized" } }] }),
      "https://alertwerk.test/settings/123?eventsub=partial&keep=1",
      (browserWindow) => { replaceState = vi.spyOn(browserWindow.history, "replaceState"); });
    const toast = window.document.querySelector("[data-toast]")!;

    expect(toast.textContent).toContain("einige EventSub-Abos");
    expect(toast.getAttribute("data-kind")).toBe("error");
    expect(toast.getAttribute("aria-live")).toBe("assertive");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/settings/123?keep=1");
    expect(window.location.search).toBe("?keep=1");
    await window.happyDOM.abort();
  });

  it.each([
    { name: "stored status does not match", status: "partial", updatedAt: Date.now(), oauth: "authorized" },
    { name: "stored status is older than ten minutes", status: "ok", updatedAt: Date.now() - 10 * 60 * 1_000 - 1, oauth: "authorized" },
    { name: "channel is not authorized", status: "ok", updatedAt: Date.now(), oauth: "not_authorized" }
  ])("silently drops an EventSub result when $name", async ({ status, updatedAt, oauth }) => {
    const calls: Call[] = [];
    let replaceState: ReturnType<typeof vi.spyOn> | undefined;
    const window = await initializeSettings(settingsFetch(calls, undefined, undefined, undefined, [],
      { subscriptions: { ids: [] }, sync: { status, updatedAt } },
      { channels: [{ channel_id: "fixture", oauth: { status: oauth } }] }),
      "https://alertwerk.test/settings/123?eventsub=ok&keep=1",
      (browserWindow) => { replaceState = vi.spyOn(browserWindow.history, "replaceState"); });

    expect(window.document.querySelector("[data-toast]")?.hasAttribute("hidden")).toBe(true);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/settings/123?keep=1");
    expect(window.location.search).toBe("?keep=1");
    await window.happyDOM.abort();
  });

  it("maps the reconcile failure result to the stored failed sync status", async () => {
    const calls: Call[] = [];
    const window = await initializeSettings(settingsFetch(calls, undefined, undefined, undefined, [],
      { subscriptions: { ids: [] }, sync: { status: "failed", updatedAt: Date.now() } },
      { channels: [{ channel_id: "fixture", oauth: { status: "authorized" } }] }),
      "https://alertwerk.test/settings/123?eventsub=reconcile_failed");

    expect(window.document.querySelector("[data-toast]")?.textContent)
      .toContain("Abos konnten nicht abgeglichen werden");
    await window.happyDOM.abort();
  });

  it("ignores unknown EventSub result values", async () => {
    const calls: Call[] = [];
    let replaceState: ReturnType<typeof vi.spyOn> | undefined;
    const window = await initializeSettings(settingsFetch(calls),
      "https://alertwerk.test/settings?eventsub=constructor",
      (browserWindow) => { replaceState = vi.spyOn(browserWindow.history, "replaceState"); });

    expect(window.document.querySelector("[data-toast]")?.hasAttribute("hidden")).toBe(true);
    expect(replaceState).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?eventsub=constructor");
    await window.happyDOM.abort();
  });

  it("renders each manager role as a localized chip", async () => {
    const calls: Call[] = [];
    const window = await initializeSettings(settingsFetch(calls, undefined, undefined, [
      { userId: "fixture-owner", login: "fixture_owner", role: "owner" }
    ]));
    await vi.waitFor(() => expect(calls.some((call) => call.path.endsWith("/members"))).toBe(true));
    await vi.waitFor(() => expect(window.document.querySelector("[data-manager-list] .member-row .chip")).not.toBeNull());
    const row = window.document.querySelector("[data-manager-list] .member-row")!;
    expect(row.firstElementChild?.textContent).toBe("@fixture_owner");
    expect(row.querySelector(".chip")?.textContent).toBe("Besitzer");
    await window.happyDOM.abort();
  });

  it("keeps a changed block-term draft conflicted when an alert reload brings a newer revision", async () => {
    const calls: Call[] = [];
    const fetcher = settingsFetch(calls, (call) => call.method === "PUT" && call.path.endsWith("/config")
      ? Response.json({ block_terms: call.body?.block_terms, revision: 3 }) : Response.json({}));
    const window = await initializeSettings(fetcher);
    const terms = query<HTMLTextAreaElement>(window.document, "[data-block-terms]")!;
    terms.value = "local-term";
    terms.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:config-revision", { detail: {
      revision: 2, config: { alert_box: { preset: "9:16", w: 1080, h: 1920 } }, block_terms: ["remote-term"]
    } }));
    query<HTMLButtonElement>(window.document, "[data-page-save]")!.click();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(terms.value).toBe("local-term");
    expect(calls.filter((call) => call.method === "PUT" && call.path.endsWith("/config"))).toHaveLength(0);
    expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Konflikt");
    await window.happyDOM.abort();
  });

  it("updates the captured list revision after a member write finishes on another list", async () => {
    const calls: Call[] = [];
    let finishWrite!: () => void;
    let writeStarted!: () => void;
    const gate = new Promise<void>((resolve) => { finishWrite = resolve; });
    const started = new Promise<void>((resolve) => { writeStarted = resolve; });
    const fetcher = settingsFetch(calls, async (call) => {
      if (call.method === "POST" && call.path.endsWith("/lists/1/members")) {
        writeStarted(); await gate; return Response.json({ added: 1, revision: 7 });
      }
      if (call.method === "POST" && call.path.endsWith("/lists/2/members")) return Response.json({ added: 1, revision: 2 });
      return Response.json({});
    });
    const window = await initializeSettings(fetcher);
    query<HTMLButtonElement>(window.document, '[data-section="lists"]')!.click();
    const listButtons = () => window.document.querySelectorAll("[data-list-items] .list-row > button:first-child");
    await vi.waitFor(() => expect(listButtons()).toHaveLength(2));
    query<HTMLTextAreaElement>(window.document, "[data-member-logins]")!.value = "first_viewer";
    query<HTMLButtonElement>(window.document, "[data-member-add]")!.click();
    await vi.waitFor(() => expect(calls.some((call) => call.method === "POST" && call.path.endsWith("/lists/1/members")))
      .toBe(true));
    await started;
    query<HTMLButtonElement>(window.document, '[data-list-items] .list-row:nth-child(2) > button:first-child')!.click();
    finishWrite();
    await vi.waitFor(() => expect(calls.some((call) => call.path.endsWith("/lists/1/members") && call.method === "POST" &&
      call.body?.expected_revision === 1)).toBe(true));
    await vi.waitFor(() => expect(window.document.querySelector("[data-member-state]")?.textContent).toContain("hinzugefügt"));
    query<HTMLButtonElement>(window.document, '[data-list-items] .list-row:first-child > button:first-child')!.click();
    query<HTMLTextAreaElement>(window.document, "[data-member-logins]")!.value = "second_viewer";
    query<HTMLButtonElement>(window.document, "[data-member-add]")!.click();
    await vi.waitFor(() => expect(calls.filter((call) => call.path.endsWith("/lists/1/members") && call.method === "POST"))
      .toHaveLength(2));

    expect(calls.filter((call) => call.path.endsWith("/lists/1/members") && call.method === "POST")[1]?.body?.expected_revision)
      .toBe(7);
    await window.happyDOM.abort();
  });

  it("applies a removal revision to its captured list after switching away", async () => {
    const calls: Call[] = [];
    let finishRemoval!: () => void;
    let removalStarted!: () => void;
    const gate = new Promise<void>((resolve) => { finishRemoval = resolve; });
    const started = new Promise<void>((resolve) => { removalStarted = resolve; });
    const fetcher = settingsFetch(calls, async (call) => {
      if (call.method === "DELETE" && call.path.includes("/lists/1/members/")) {
        removalStarted(); await gate; return Response.json({ revision: 9 });
      }
      if (call.method === "POST" && call.path.endsWith("/lists/1/members")) return Response.json({ added: 1, revision: 10 });
      return Response.json({});
    }, (call) => call.path.endsWith("/lists/1/members") ? Response.json({ members: [
      { user_id: "user-one", login: "first_viewer", display_name: "First Viewer" }
    ], total: 1, next_cursor: null }) : Response.json({ members: [], total: 0, next_cursor: null }));
    const window = await initializeSettings(fetcher);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    query<HTMLButtonElement>(window.document, '[data-section="lists"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-member-items] .member-row button"))
      .not.toBeNull());
    query<HTMLButtonElement>(window.document, "[data-member-items] .member-row button")!.click();
    await started;
    query<HTMLButtonElement>(window.document, '[data-list-items] .list-row:nth-child(2) > button:first-child')!.click();
    finishRemoval();
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("entfernt"));
    query<HTMLButtonElement>(window.document, '[data-list-items] .list-row:first-child > button:first-child')!.click();
    query<HTMLTextAreaElement>(window.document, "[data-member-logins]")!.value = "second_viewer";
    query<HTMLButtonElement>(window.document, "[data-member-add]")!.click();
    await vi.waitFor(() => expect(calls.some((call) => call.method === "POST" && call.path.endsWith("/lists/1/members") &&
      call.body?.expected_revision === 9)).toBe(true));
    await window.happyDOM.abort();
  });

  it("refreshes media references after alerts change and when opening Media", async () => {
    const calls: Call[] = [];
    const window = await initializeSettings(settingsFetch(calls));
    const mediaReads = () => calls.filter((call) => call.path.endsWith("/media") && call.method === "GET").length;
    await vi.waitFor(() => expect(mediaReads()).toBe(1));
    query<HTMLButtonElement>(window.document, '[data-section="media"]')!.click();
    await vi.waitFor(() => expect(mediaReads()).toBe(2));
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:alerts-changed"));
    await vi.waitFor(() => expect(mediaReads()).toBe(3));
    await window.happyDOM.abort();
  });

  it("recomputes the shared save bar when returning to Alerts", async () => {
    const window = await initializeSettings(settingsFetch([]));
    const save = query<HTMLButtonElement>(window.document, "[data-page-save]")!;
    const discard = query<HTMLButtonElement>(window.document, "[data-page-discard]")!;
    save.dataset.editorDirty = "true";
    query<HTMLButtonElement>(window.document, '[data-section="alerts"]')!.click();
    expect(save.disabled).toBe(false);
    expect(discard.disabled).toBe(false);
    await window.happyDOM.abort();
  });

  it("keeps older-page requests on the applied filters and includes the whole end minute", async () => {
    const calls: Call[] = [];
    let eventListNumber = 0;
    const window = await initializeSettings(settingsFetch(calls, (call) => {
      if (call.path.endsWith("/events")) {
        eventListNumber += 1;
        return Response.json({ events: [], next_before: 50 });
      }
      return Response.json({});
    }));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(eventListNumber).toBe(1));

    const type = query<HTMLSelectElement>(window.document, "[data-log-type]")!;
    const origin = query<HTMLSelectElement>(window.document, "[data-log-origin]")!;
    const to = query<HTMLInputElement>(window.document, "[data-log-to]")!;
    const user = query<HTMLInputElement>(window.document, "[data-log-user]")!;
    type.value = "channel.follow"; origin.value = "test"; to.value = "2025-01-02T12:30";
    query<HTMLSelectElement>(window.document, "[data-log-period]")!.value = "custom";
    query<HTMLSelectElement>(window.document, "[data-log-period]")!
      .dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    await vi.waitFor(() => expect(eventListNumber).toBe(2));
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-log-more]")!.hidden).toBe(false));
    const appliedCalls = calls.filter((call) => call.path.endsWith("/events"));
    const applied = new URL(appliedCalls[1]!.path + appliedCalls[1]!.search, "https://alertwerk.test");
    expect(applied.searchParams.get("type")).toBe("channel.follow");
    expect(applied.searchParams.get("test")).toBe("test");
    expect(applied.searchParams.get("to")).toBe(String(Date.parse(to.value) + 59_999));

    type.value = "channel.raid"; origin.value = "real"; user.value = "changed_filter";
    query<HTMLButtonElement>(window.document, "[data-log-more]")!.click();
    await vi.waitFor(() => expect(eventListNumber).toBe(3));
    const olderCall = calls.filter((call) => call.path.endsWith("/events"))[2]!;
    const older = new URL(olderCall.path + olderCall.search, "https://alertwerk.test");
    expect(older.searchParams.get("type")).toBe("channel.follow");
    expect(older.searchParams.get("test")).toBe("test");
    expect(older.searchParams.get("to")).toBe(applied.searchParams.get("to"));
    expect(older.searchParams.get("user")).toBeNull();
    expect(older.searchParams.get("before")).toBe("50");
    await window.happyDOM.abort();
  });

  it("keeps draft filters unapplied after replay refresh and when reopening the log", async () => {
    const calls: Call[] = [];
    let eventListNumber = 0;
    const event = { seq: 41, received_at: 1_735_812_000_000, type: "channel.follow", user_name: "Viewer",
      summary: "followed", status: "done", is_test: true };
    const window = await initializeSettings(settingsFetch(calls, (call) => {
      if (call.path.endsWith("/events")) {
        eventListNumber += 1;
        return Response.json({ events: [event], next_before: null });
      }
      if (call.path.endsWith("/events/41/replay")) return Response.json({ seq: 91 }, { status: 202 });
      if (call.path.endsWith("/events/41") || call.path.endsWith("/events/91")) {
        return Response.json({ event: { ...event, version: "2", payload: {}, blocked: false },
          trace: { rules: [] }, playback: { scene: {} }, history: [], actions: [] });
      }
      return Response.json({});
    }));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(eventListNumber).toBe(1));

    const type = query<HTMLSelectElement>(window.document, "[data-log-type]")!;
    const user = query<HTMLInputElement>(window.document, "[data-log-user]")!;
    type.value = "channel.follow"; user.value = "applied_viewer";
    type.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    await vi.waitFor(() => expect(eventListNumber).toBe(2));
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, '[data-event-seq="41"]')).not.toBeNull());
    query<HTMLButtonElement>(window.document, '[data-event-seq="41"]')!.click();
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-log-replay]")!.disabled).toBe(false));

    type.value = "channel.raid"; user.value = "draft_viewer";
    query<HTMLButtonElement>(window.document, "[data-log-replay]")!.click();
    await vi.waitFor(() => expect(eventListNumber).toBe(3));
    const replayRefresh = calls.filter((call) => call.path.endsWith("/events"))[2]!;
    const replayRefreshParams = new URLSearchParams(replayRefresh.search);
    expect(replayRefreshParams.get("type")).toBe("channel.follow");
    expect(replayRefreshParams.get("user")).toBe("applied_viewer");

    query<HTMLButtonElement>(window.document, '[data-section="alerts"]')!.click();
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(eventListNumber).toBe(4));
    const reopen = calls.filter((call) => call.path.endsWith("/events"))[3]!;
    const reopenParams = new URLSearchParams(reopen.search);
    expect(reopenParams.get("type")).toBe("channel.follow");
    expect(reopenParams.get("user")).toBe("applied_viewer");
    await window.happyDOM.abort();
  });

  it("uses semantic event-log cells and returns focus when closing announced details", async () => {
    const calls: Call[] = [];
    const event = { seq: 41, received_at: 1_735_812_000_000, type: "channel.follow", user_name: "Viewer",
      summary: "followed", status: "done", is_test: true };
    const window = await initializeSettings(settingsFetch(calls, (call) => {
      if (call.path.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.path.endsWith("/events/41")) return Response.json({ event: { ...event, version: "2", payload: {},
        blocked: false }, trace: { reason: "no_rule", rules: [] }, playback: { scene: {} },
        history: [{ at: event.received_at, status: "done", state: "done" }],
        actions: [{ type: "alert", state: "done", reason: null, at: event.received_at }] });
      return Response.json({});
    }));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-event-seq="41"]')).not.toBeNull());
    const list = query<HTMLElement>(window.document, "[data-event-log-list]")!;
    expect(list.getAttribute("role")).toBe("region");
    expect(list.querySelectorAll("thead th")).toHaveLength(5);
    expect(list.querySelector("tbody tr")?.children).toHaveLength(5);
    expect(list.textContent).toContain("Neuer Follower");
    expect(list.textContent).toContain("Abgeschlossen");
    expect(list.textContent).not.toContain("channel.follow");
    expect(list.textContent).not.toContain("done");
    expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Ereignisse geladen");
    expect(window.document.querySelector("[data-event-log-detail]")?.getAttribute("aria-live")).toBe("polite");

    query<HTMLButtonElement>(window.document, '[data-event-seq="41"]')!.click();
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-log-replay]")!.disabled).toBe(false));
    const detail = query<HTMLElement>(window.document, "[data-event-log-detail]")!;
    expect(detail.textContent).toContain("Keine passende Regel");
    expect(detail.textContent).toContain("Alert abspielen");
    expect(detail.textContent).toContain("Erledigt");
    expect(detail.textContent).not.toContain("no_rule");
    expect(detail.textContent).not.toContain("channel.follow");
    expect(detail.textContent).not.toContain("not_authorized");
    const detailsHeading = query<HTMLElement>(window.document, "[data-event-log-detail-heading]")!;
    expect(window.document.activeElement).toBe(detailsHeading);
    const aside = window.document.querySelector("aside")!;
    expect(aside.getAttribute("data-open")).toBe("true");
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as never);
    expect(aside.getAttribute("data-open")).toBe("false");
    expect(query<HTMLButtonElement>(window.document, "[data-log-replay]")!.disabled).toBe(true);
    expect(window.document.activeElement).toBe(query<HTMLButtonElement>(window.document, '[data-event-seq="41"]'));
    await window.happyDOM.abort();
  });

  it("keeps event detail payloads collapsed and shows readable routing, IDs, and playback metadata", async () => {
    const calls: Call[] = [];
    const event = { seq: 52, message_id: "abcdefghijklmnop", received_at: Date.UTC(2025, 10, 30, 9, 46, 0),
      type: "channel.raid", version: "1", user_name: "Mara", summary: "raid", status: "done", is_test: true };
    const window = await initializeSettings(settingsFetch(calls, (call) => {
      if (call.path.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.path.endsWith("/events/52")) return Response.json({ event: { ...event, payload: { viewers: 24 },
        blocked: false, rule_id: 7 }, trace: { reason: "matched", rules: [
        { id: 7, position: 0, name: "Mara willkommen heißen", outcome: "matched", conditions: [] }
      ] }, playback: { scene: { layers: [] }, delivery_id: "delivery-52" },
      history: [{ at: event.received_at, status: "done", state: "done" }],
      actions: [{ type: "alert", state: "done", reason: null, at: event.received_at }] });
      return Response.json({});
    }));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-event-seq="52"]')).not.toBeNull());
    expect(query<HTMLElement>(window.document, "[data-log-count]")!.textContent).toBe("1 Ereignis");
    query<HTMLButtonElement>(window.document, '[data-event-seq="52"]')!.click();
    await vi.waitFor(() => expect(query<HTMLElement>(window.document, "[data-event-log-detail]")?.textContent)
      .toContain("Schritt 1 · Mara willkommen heißen"));

    const detail = query<HTMLElement>(window.document, "[data-event-log-detail]")!;
    expect(detail.textContent).toContain("Test · 1");
    expect(detail.textContent).toContain("abcd…mnop");
    expect(detail.querySelector("[data-message-id-copy]")?.getAttribute("aria-label")).toBe("Nachrichten-ID kopieren");
    expect(detail.querySelector<HTMLDetailsElement>(".event-json")?.open).toBe(false);
    expect(detail.querySelector(".event-json summary")?.textContent).toBe("Payload anzeigen");
    expect(detail.textContent).toContain("Abgespielt um");
    expect(detail.textContent).toContain("Nur Overlay: Chat, Webhook, OBS und Zähler laufen nicht erneut.");
    expect([...detail.querySelectorAll("dt")].map((label) => label.textContent)).not.toContain("Regel");
    expect(detail.textContent).not.toContain("0. Mara willkommen heißen");
    await window.happyDOM.abort();
  });

  it("clears selected details on refresh and ignores a stale detail response", async () => {
    const calls: Call[] = [];
    let finishDetail!: (response: Response) => void;
    const detailResponse = new Promise<Response>((resolve) => { finishDetail = resolve; });
    const event = { seq: 52, received_at: 1_735_812_000_000, type: "channel.follow", user_name: "Viewer",
      summary: "followed", status: "done", is_test: true };
    const window = await initializeSettings(settingsFetch(calls, (call) => {
      if (call.path.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.path.endsWith("/events/52")) return detailResponse;
      return Response.json({});
    }));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-event-seq="52"]')).not.toBeNull());
    query<HTMLButtonElement>(window.document, '[data-event-seq="52"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-event-log-detail]")?.textContent)
      .toContain("werden geladen"));
    query<HTMLFormElement>(window.document, "[data-event-log-filters]")!
      .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    await vi.waitFor(() => expect(calls.filter((call) => call.path.endsWith("/events")).length).toBe(2));
    expect(window.document.querySelector("aside")?.getAttribute("data-open")).toBe("false");
    expect(query<HTMLButtonElement>(window.document, "[data-log-replay]")!.disabled).toBe(true);
    finishDetail(Response.json({ event: { ...event, version: "2", payload: {} }, trace: { rules: [] },
      playback: { scene: {} }, history: [], actions: [] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.document.querySelector("[data-event-log-detail]")?.textContent).toContain("Wähle ein Ereignis");
    await window.happyDOM.abort();
  });

  it("localizes replay rate-limit errors", async () => {
    const calls: Call[] = [];
    const event = { seq: 63, received_at: 1_735_812_000_000, type: "channel.follow", user_name: "Viewer",
      summary: "followed", status: "done", is_test: true };
    const window = await initializeSettings(settingsFetch(calls, (call) => {
      if (call.path.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.path.endsWith("/events/63")) return Response.json({ event: { ...event, version: "2", payload: {} },
        trace: { rules: [] }, playback: { scene: {} }, history: [], actions: [] });
      if (call.path.endsWith("/events/63/replay")) return Response.json({ error: "replay_rate_limited" }, { status: 429 });
      return Response.json({});
    }));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-event-seq="63"]')).not.toBeNull());
    query<HTMLButtonElement>(window.document, '[data-event-seq="63"]')!.click();
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-log-replay]")!.disabled).toBe(false));
    query<HTMLButtonElement>(window.document, "[data-log-replay]")!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Minute"));
    expect(window.document.querySelector("[data-toast]")?.textContent).not.toContain("replay_rate_limited");
    await window.happyDOM.abort();
  });

  it("sends the composition editor test using its selected event type", async () => {
    const calls: Call[] = [];
    const window = await initializeSettings(settingsFetch(calls));
    query<HTMLButtonElement>(window.document, "[data-editor-test-send]")!.click();
    await vi.waitFor(() => expect(calls.some((call) => call.path.endsWith("/test"))).toBe(true));
    expect(calls.find((call) => call.path.endsWith("/test"))?.body).toEqual({ event_type: "channel.follow" });
    await window.happyDOM.abort();
  });

  it("recomputes relative Event-Log ranges on refresh but keeps pagination fixed", async () => {
    const calls: Call[] = [];
    let now = 2_000_000_000_000;
    const window = await initializeSettings(settingsFetch(calls, (call) => call.path.endsWith("/events")
      ? Response.json({ events: [], next_before: 80 }) : Response.json({})));
    const originalDateNow = window.Date.now;
    window.Date.now = () => now;
    const events = () => calls.filter((call) => call.path.endsWith("/events"));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(events()).toHaveLength(1));
    const period = query<HTMLSelectElement>(window.document, "[data-log-period]")!;
    period.value = "24h";
    period.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    await vi.waitFor(() => expect(events()).toHaveLength(2));
    const initialCutoff = events()[1]!.search && new URLSearchParams(events()[1]!.search).get("from");
    expect(initialCutoff).toBe(String(now - 24 * 60 * 60 * 1_000));

    now += 24 * 60 * 60 * 1_000;
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-log-more]")!.hidden).toBe(false));
    query<HTMLButtonElement>(window.document, "[data-log-more]")!.click();
    await vi.waitFor(() => expect(events()).toHaveLength(3));
    expect(new URLSearchParams(events()[2]!.search).get("from")).toBe(initialCutoff);
    expect(new URLSearchParams(events()[2]!.search).get("before")).toBe("80");

    query<HTMLButtonElement>(window.document, '[data-section="rules"]')!.click();
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(events()).toHaveLength(4));
    expect(new URLSearchParams(events()[3]!.search).get("from")).toBe(String(now - 24 * 60 * 60 * 1_000));
    window.Date.now = originalDateNow;
    await window.happyDOM.abort();
  });

  it("leaves payload strings and observed condition values verbatim", async () => {
    const calls: Call[] = [];
    const event = { seq: 71, received_at: 1_735_812_000_000, type: "channel.follow", user_name: "Viewer",
      summary: "done", status: "done", is_test: true };
    const window = await initializeSettings(settingsFetch(calls, (call) => {
      if (call.path.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.path.endsWith("/events/71")) return Response.json({ event: { ...event,
        payload: { type: "live", event_type: "channel.follow", status: "done", message: "done" }, blocked: false },
        trace: { reason: "matched", rules: [{ id: 1, name: "Verbatim", outcome: "pending", conditions: [
          { field: "twitch.message", op: "eq", actual: "done", result: "pending" }
        ] }] }, playback: { scene: {} }, history: [], actions: [] });
      return Response.json({});
    }));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-event-seq="71"]')).not.toBeNull());
    query<HTMLButtonElement>(window.document, '[data-event-seq="71"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-event-log-detail]")?.textContent).toContain("done"));
    const detail = query<HTMLElement>(window.document, "[data-event-log-detail]")!;
    expect(detail.querySelector("pre")?.textContent).toContain('"type": "live"');
    expect(detail.querySelector("pre")?.textContent).toContain('"message": "done"');
    expect(detail.querySelector("pre")?.textContent).toContain('"status": "done"');
    expect(detail.textContent).toContain("Ausstehend · done");
    expect(detail.textContent).not.toContain("Abgeschlossen · Abgeschlossen");
    await window.happyDOM.abort();
  });

  it("reports EventSub reconciliation independently and leaves unknown overlay socket status unclaimed", async () => {
    const calls: Call[] = [];
    const fallback = settingsFetch(calls);
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path.endsWith("/status")) return Response.json({ configured: { chat: false }, unconfigured: ["chat"] });
      if (path.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] }, sync: { status: "ok" } });
      return fallback(input, init);
    });
    const window = await initializeSettings(fetcher);
    query<HTMLButtonElement>(window.document, '[data-section="connection"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-connection-details]")?.textContent).toContain("Aktuell"));
    expect(window.document.querySelector("[data-shell-status]")?.textContent).toBe("Overlay-Status nicht verfügbar");
    expect(window.document.querySelector("[data-shell-status]")?.getAttribute("data-state")).toBe("muted");
    await window.happyDOM.abort();
  });

  it("renders overlay socket count, queue size, and the latest alert type and time", async () => {
    const calls: Call[] = [];
    const at = Date.UTC(2026, 10, 30, 9, 15, 0);
    const window = await initializeSettings(settingsFetch(calls, (call) => call.path.endsWith("/status")
      ? Response.json({ configured: {}, unconfigured: [], overlay_socket: { connected: true, count: 2 }, queue_size: 3,
        last_alert: { at, type: "channel.follow" } }) : Response.json({})));
    await vi.waitFor(() => expect(window.document.querySelector("[data-shell-status]")?.textContent).toContain("2"));
    expect(query<HTMLElement>(window.document, "[data-aside-queue]").textContent).toBe("3");
    expect(query<HTMLElement>(window.document, "[data-aside-last-alert]").textContent).toContain("Neuer Follower");
    expect(query<HTMLElement>(window.document, "[data-aside-last-alert]").textContent).toContain("10:15");
    await window.happyDOM.abort();
  });

  it("shows Stage and Goal browser-source URLs alongside the overlay URL", async () => {
    const calls: Call[] = [];
    const fetcher = settingsFetch(calls, (call) => call.path.endsWith("/links") ? Response.json({ links: {
      overlay: "https://alertwerk.test/overlay?signed=o", stage: "https://alertwerk.test/stage?signed=s",
      goal: "https://alertwerk.test/goal?signed=g"
    } }) : Response.json({}));
    const window = await initializeSettings(fetcher);
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText }, configurable: true });
    query<HTMLButtonElement>(window.document, '[data-section="connection"]')!.click();
    await vi.waitFor(() => expect(query<HTMLInputElement>(window.document, "[data-stage-url]")?.value)
      .toBe("https://alertwerk.test/stage?signed=s"));
    const overlay = query<HTMLInputElement>(window.document, "[data-connection-overlay-url]");
    expect(overlay).not.toBeNull();
    expect(overlay!.value).toBe("https://alertwerk.test/overlay?signed=o");
    expect(query<HTMLInputElement>(window.document, "[data-goal-url]")!.value).toBe("https://alertwerk.test/goal?signed=g");
    expect(window.document.querySelector("[data-copy-stage-url]")).not.toBeNull();
    expect(window.document.querySelector("[data-copy-goal-url]")).not.toBeNull();
    expect(window.document.querySelector("[data-copy-connection-overlay-url]")).not.toBeNull();
    (window.document.querySelector("[data-copy-connection-overlay-url]") as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("https://alertwerk.test/overlay?signed=o"));
    await window.happyDOM.abort();
  });

  it("keeps diagnostic reason codes when a reason is not localized", async () => {
    const calls: Call[] = [];
    const event = { seq: 91, received_at: 1_735_812_000_000, type: "channel.follow", user_name: "Viewer",
      summary: "followed", status: "done", is_test: true };
    const window = await initializeSettings(settingsFetch(calls, (call) => {
      if (call.path.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.path.endsWith("/events/91")) return Response.json({ event: { ...event, version: "2", payload: {} },
        trace: { reason: "safe_unmapped_reason", rules: [] }, playback: { scene: {} }, history: [],
        actions: [{ type: "tts", state: "failed", reason: "unconfigured", at: event.received_at },
          { type: "tts", state: "failed", reason: "policy", at: event.received_at },
          { type: "tts", state: "failed", reason: "unavailable", at: event.received_at }] });
      return Response.json({});
    }));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-event-seq="91"]')).not.toBeNull());
    query<HTMLButtonElement>(window.document, '[data-event-seq="91"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector("[data-event-log-detail]")?.textContent)
      .toContain("safe_unmapped_reason"));
    const detail = window.document.querySelector("[data-event-log-detail]")!.textContent ?? "";
    expect(detail).toContain("Nicht konfiguriert");
    expect(detail).toContain("Durch Richtlinie blockiert");
    expect(detail).toContain("Nicht verfügbar");
    expect(detail).toContain("Weitere Information (safe_unmapped_reason)");
    await window.happyDOM.abort();
  });

  it("shows a media-delete retry action after prior status feedback hid its slot", async () => {
    const calls: Call[] = [];
    const fetcher = settingsFetch(calls, (call) => {
      if (call.path.endsWith("/media/14") && call.method === "DELETE") {
        return Response.json({ error: "media_delete_failed" }, { status: 500 });
      }
      return Response.json({});
    }, undefined, undefined, [{ id: 14, name: "Clip.mp4", kind: "video", mime: "video/mp4", bytes: 100,
      duration_ms: 1_000, url: "/clip" }]);
    const window = await initializeSettings(fetcher);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    const status = query<HTMLElement>(window.document, "[data-media-status]");
    status.hidden = true;
    query<HTMLButtonElement>(window.document, '[aria-label="Medium Clip.mp4 löschen"]')!.click();
    await vi.waitFor(() => expect(status.querySelector("button")?.textContent).toBe("Erneut versuchen"));
    expect(status.hidden).toBe(false);
    expect(status.textContent).toContain("Medium konnte nicht gelöscht werden.");
    await window.happyDOM.abort();
  });

  it("posts logout and waits for success before leaving settings", async () => {
    const calls: Call[] = [];
    let finishLogout!: (response: Response) => void;
    const gate = new Promise<Response>((resolve) => { finishLogout = resolve; });
    const fetcher = settingsFetch(calls, (call) => call.path === "/auth/logout" ? gate : Response.json({}));
    const window = await initializeSettings(fetcher);
    const navigate = vi.fn();
    Object.defineProperty(window.location, "assign", { value: navigate, configurable: true });
    query<HTMLButtonElement>(window.document, "[data-logout]")!.click();
    await vi.waitFor(() => expect(calls.some((call) => call.path === "/auth/logout")).toBe(true));
    expect(calls.find((call) => call.path === "/auth/logout")?.method).toBe("POST");
    expect(navigate).not.toHaveBeenCalled();
    finishLogout(Response.json({ ok: true }));
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(window.location.pathname));
    await window.happyDOM.abort();
  });
});
