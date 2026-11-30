import { describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { validateUpload } from "../../src/editor";
import { initSettingsPage } from "../../src/settings-client";

type Call = { path: string; search: string; method: string; body?: Record<string, unknown> };

function query<T>(document: { querySelector(selector: string): unknown }, selector: string): T {
  return document.querySelector(selector) as T;
}

function settingsFetch(calls: Call[], respond: (call: Call) => Promise<Response> | Response = () => Response.json({}),
  listMembers: (call: Call) => Promise<Response> | Response = () => Response.json({ members: [], total: 0, next_cursor: null })) {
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
    if (url.pathname.endsWith("/media")) return Response.json({ media: [] });
    if (url.pathname.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [] });
    if (url.pathname.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] } });
    if (url.pathname.endsWith("/links")) return Response.json({ links: {} });
    if (url.pathname === "/auth/me") return Response.json({ channels: [] });
    if (url.pathname.endsWith("/members") && !url.pathname.includes("/lists/")) return Response.json({ members: [] });
    return respond(call);
  });
}

async function initializeSettings(fetcher: typeof fetch): Promise<Window> {
  const window = new Window({ url: "https://alertwerk.test/settings" });
  Object.defineProperty(window, "fetch", { value: fetcher, configurable: true });
  window.document.body.innerHTML = `<nav>${["rules", "alerts", "lists", "media", "voice", "topfi", "connection", "event-log"]
    .map((panel) => `<button data-section="${panel}">${panel}</button>`).join("")}</nav>
    <h1 data-current-section></h1><section data-panel="rules"><h2 data-panel-heading="rules">rules</h2></section>
    <section data-panel="alerts"><h2 data-panel-heading="alerts">alerts</h2></section>
    <section data-panel="lists"><h2 data-panel-heading="lists">lists</h2><textarea data-block-terms></textarea><div data-list-items></div>
    <input data-list-name><button data-list-create></button><textarea data-member-logins></textarea>
    <button data-member-add></button><input data-member-search><div data-member-items></div>
    <span data-member-page></span><button data-member-previous></button><button data-member-next></button>
    <div data-list-state></div></section><section data-panel="media"><h2 data-panel-heading="media">media</h2><div data-media-list></div></section>
    <section data-panel="voice"><h2 data-panel-heading="voice">voice</h2><select data-default-voice></select></section><section data-panel="topfi">
    <input type="checkbox" data-topfi-enabled><input data-topfi-x><input data-topfi-foot><input data-topfi-size>
    <input type="checkbox" data-topfi-subtitles><div data-topfi-status></div></section>
    <section data-panel="connection"><div data-connection-status></div><div data-connection-details></div>
    <div data-manager-list></div></section><section data-panel="event-log"><h2 data-panel-heading="event-log">Log</h2>
    <form data-event-log-filters><select data-log-type><option value="">All</option><option value="channel.follow">Follow</option>
    <option value="channel.raid">Raid</option></select><select data-log-status><option value="">All</option></select>
    <select data-log-origin><option value="all">All</option><option value="test">Test</option><option value="real">Real</option></select>
    <input data-log-from><input data-log-to><input data-log-user><button type="submit">Filter</button></form>
    <div data-event-log-state role="status"></div><div class="event-log-layout"><section><h3 id="list-heading">Events</h3>
    <div data-event-log-list role="region" aria-labelledby="list-heading"></div><button data-log-more hidden>Older</button></section>
    <aside data-open="false"><h3 data-event-log-detail-heading tabindex="-1">Details</h3><button data-log-close>Close</button>
    <button data-log-replay disabled>Replay</button><div data-event-log-detail role="region" aria-live="polite" aria-busy="false">
    <p>Choose an event</p></div></aside></div></section><span data-toast></span><button data-page-save disabled></button>
    <button data-page-discard disabled></button><span data-page-save-state></span>`;
  const init = initSettingsPage.toString();
  window.eval(`(${init})(document.body,{channelId:"fixture"},${validateUpload.toString()},[])`);
  await vi.waitFor(() => expect(window.document.querySelector("[data-current-section]")?.textContent).toBe("rules"));
  await vi.waitFor(() => expect(window.document.querySelector("[data-block-terms]")?.textContent).toBeDefined());
  await new Promise((resolve) => setTimeout(resolve, 0));
  return window;
}

describe("settings client race regressions", () => {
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
    await vi.waitFor(() => expect(window.document.querySelector("[data-list-state]")?.textContent).toContain("hinzugefügt"));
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
    query<HTMLFormElement>(window.document, "[data-event-log-filters]")!
      .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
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
    query<HTMLFormElement>(window.document, "[data-event-log-filters]")!
      .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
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
        blocked: false }, trace: { rules: [] }, playback: { scene: {} }, history: [], actions: [] });
      return Response.json({});
    }));
    query<HTMLButtonElement>(window.document, '[data-section="event-log"]')!.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-event-seq="41"]')).not.toBeNull());
    const list = query<HTMLElement>(window.document, "[data-event-log-list]")!;
    expect(list.getAttribute("role")).toBe("region");
    expect(list.querySelectorAll("thead th")).toHaveLength(5);
    expect(list.querySelector("tbody tr")?.children).toHaveLength(5);
    expect(window.document.querySelector("[data-event-log-detail]")?.getAttribute("aria-live")).toBe("polite");

    query<HTMLButtonElement>(window.document, '[data-event-seq="41"]')!.click();
    await vi.waitFor(() => expect(query<HTMLButtonElement>(window.document, "[data-log-replay]")!.disabled).toBe(false));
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
});
