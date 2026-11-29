import { describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { validateUpload } from "../../src/editor";
import { initSettingsPage } from "../../src/settings-client";

type Call = { path: string; method: string; body?: Record<string, unknown> };

function query<T>(document: { querySelector(selector: string): unknown }, selector: string): T {
  return document.querySelector(selector) as T;
}

function settingsFetch(calls: Call[], respond: (call: Call) => Promise<Response> | Response = () => Response.json({}),
  listMembers: (call: Call) => Promise<Response> | Response = () => Response.json({ members: [], total: 0, next_cursor: null })) {
  return vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const call: Call = { path: url.pathname, method: init.method ?? "GET",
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
  window.document.body.innerHTML = `<nav>${["rules", "alerts", "lists", "media", "voice", "topfi", "connection"]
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
    <div data-manager-list></div></section><span data-toast></span><button data-page-save disabled></button>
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
});
