import { afterEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { renderRulesPage } from "../../src/settings";

const roundTripRule = {
  id: 77, record_id: "rule-record-77", event_type: "channel.raid", position: 0, enabled: false,
  name: "Round trip", conditions: { v: 1, all: [
    { field: "twitch.viewers", op: "gte", value: 5 },
    { field: "twitch.from_broadcaster_user_login", op: "eq", value: "[]" }
  ] },
  text_override: "Saved override", cooldown_s: 0, cooldown_scope: "rule", priority: 0,
  is_fallback: false, always_actions: [{ type: "ignore", count_as: null }],
  choices: [{ weight_pct: 70, actions: [{ type: "alert", alert_id: 3 }] },
    { weight_pct: 30, actions: [{ type: "alert", alert_id: 4 }] }],
  needs_remote: false, tts_user_text: null, updated_at: 100, revision: 4
};

async function mountRules(fetchMock: ReturnType<typeof vi.fn>) {
  const window = new Window({ url: "https://alertwerk.test/settings" });
  Object.defineProperty(window, "fetch", { value: fetchMock, configurable: true });
  Object.defineProperty(window, "scrollTo", { value: vi.fn(), configurable: true });
  Object.defineProperty(window, "structuredClone", { value: structuredClone, configurable: true });
  window.document.write(renderRulesPage("1234", "fixture_channel"));
  const script = [...window.document.querySelectorAll("script")]
    .find((element) => element.textContent?.includes("function updateWeights"));
  expect(script).toBeDefined();
  window.eval(script!.textContent!);
  return window;
}

describe("rules page editor", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows catalog labels and saves weighted variants through the fixed save event", async () => {
    const window = new Window({ url: "https://alertwerk.test/settings" });
    const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    let savedRule: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      requests.push({ path: url.pathname + url.search, method: init.method ?? "GET", ...(body ? { body } : {}) });
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Standard" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        savedRule = { ...body, id: 8, record_id: "created-rule", revision: 1 };
        return Response.json(savedRule, { status: 201 });
      }
      if (url.pathname.endsWith("/rules") && init.method !== "POST") {
        return Response.json({ rules: savedRule ? [savedRule] : [] });
      }
      return Response.json({ rules: savedRule ? [savedRule] : [] });
    });
    Object.defineProperty(window, "fetch", { value: fetchMock, configurable: true });
    Object.defineProperty(window, "structuredClone", { value: structuredClone, configurable: true });
    window.document.write(renderRulesPage("fixture", "Fixture Channel"));
    const script = [...window.document.querySelectorAll("script")]
      .find((element) => element.textContent?.includes("function updateWeights"));
    expect(script).toBeDefined();
    window.eval(script!.textContent!);

    await vi.waitFor(() => expect(window.document.querySelectorAll("[data-choice-row]")).toHaveLength(1));
    expect(window.document.querySelector('[data-event="channel.raid"]')?.textContent).toContain("Raid");
    expect(window.document.querySelector('[data-event="channel.raid"]')?.textContent).not.toContain("channel.raid");

    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "Weighted Raid";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    (window.document.querySelector("[data-add-choice]") as unknown as HTMLButtonElement).click();
    const weights = [...window.document.querySelectorAll("[data-choice-weight]")] as unknown as HTMLInputElement[];
    expect(weights).toHaveLength(2);
    weights[0]!.value = "60";
    weights[0]!.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    weights[1]!.value = "40";
    weights[1]!.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    expect(window.document.querySelector("[data-weight-sum]")?.textContent).toBe("60 + 40 = 100");
    expect(window.document.querySelector("[data-weight-status]")?.getAttribute("data-valid")).toBe("true");

    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(requests.some((request) => request.method === "POST" && request.path.endsWith("/rules"))).toBe(true));
    const body = requests.find((request) => request.method === "POST")?.body;
    expect(body?.choices).toEqual([
      { weight_pct: 60, actions: [{ type: "alert", alert_id: 3 }] },
      { weight_pct: 40, actions: [{ type: "alert", alert_id: 3 }] }
    ]);
    expect(body?.always_actions).toEqual([{ type: "ignore", count_as: null }]);
    expect(window.document.querySelector('#rule-form button[type="submit"]')).toBeNull();
  });

  it("keeps the selected operator and round-trips fields the form does not expose", async () => {
    const writes: Array<{ method: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (init.method === "PUT") {
        writes.push({ method: "PUT", body });
        return Response.json({ ...roundTripRule, ...body, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());

    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const row = window.document.querySelector(".condition")!;
    expect((row.querySelector('[aria-label="Operator"]') as unknown as HTMLSelectElement).value).toBe("gte");
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "Round trip updated";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(writes).toHaveLength(1));

    expect(writes[0]!.body).toMatchObject({
      enabled: false,
      text_override: "Saved override",
      choices: roundTripRule.choices,
      always_actions: roundTripRule.always_actions,
      expected_record_id: "rule-record-77"
    });
    expect(writes[0]!.body!.conditions).toEqual(roundTripRule.conditions);
    await window.happyDOM.abort();
  });

  it("ignores an older list load after switching event types", async () => {
    let releaseRaid: ((response: Response) => void) | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.searchParams.get("event_type") === "channel.raid") {
        return new Promise<Response>((resolve) => { releaseRaid = resolve; });
      }
      return Response.json({ rules: [{ ...roundTripRule, event_type: "channel.follow", name: "Follow row" }] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(releaseRaid).not.toBeNull());

    (window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as unknown as HTMLButtonElement).click();
    expect(window.document.querySelector("#rules [data-rule-id='77']")).toBeNull();
    await vi.waitFor(() => expect(window.document.querySelector("#rules strong")?.textContent).toBe("Follow row"));
    releaseRaid!(Response.json({ rules: [roundTripRule] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.document.querySelectorAll("#rules strong")).toHaveLength(1);
    expect(window.document.querySelector("#rules strong")?.textContent).toBe("Follow row");
    await window.happyDOM.abort();
  });

  it("removes the previous event's interactive rule rows while the next list is loading", async () => {
    let releaseFollow!: (response: Response) => void;
    const followList = new Promise<Response>((resolve) => { releaseFollow = resolve; });
    let followRowsPending = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.searchParams.get("event_type") === "channel.follow" && followRowsPending) {
        followRowsPending = false;
        return followList;
      }
      if (url.searchParams.get("event_type") === "channel.follow") {
        return Response.json({ rules: [{ ...roundTripRule, event_type: "channel.follow", name: "Follow" }] });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    (window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as unknown as HTMLButtonElement).click();
    expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(0);
    releaseFollow(Response.json({ rules: [{ ...roundTripRule, event_type: "channel.follow", name: "Follow" }] }));
    await vi.waitFor(() => expect(window.document.querySelector("#rules strong")?.textContent).toBe("Follow"));
    await window.happyDOM.abort();
  });

  it("serializes condition values from both the selected operator and field type", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        writes.push(body ?? {});
        return Response.json({ ...body, id: 78, record_id: "created-78", revision: 1 }, { status: 201 });
      }
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    (window.document.getElementById("name") as unknown as HTMLInputElement).value = "Typed conditions";

    const addCondition = window.document.getElementById("add-condition") as unknown as HTMLButtonElement;
    addCondition.click(); addCondition.click();
    const rows = [...window.document.querySelectorAll(".condition")];
    const set = (row: Element, fieldName: string, operatorName: string, valueText: string) => {
      const selects = row.querySelectorAll("select");
      const field = selects[0] as unknown as HTMLSelectElement;
      field.value = fieldName;
      field.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
      const operator = row.querySelectorAll("select")[1] as unknown as HTMLSelectElement;
      operator.value = operatorName;
      operator.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
      (row.querySelector("input") as unknown as HTMLInputElement).value = valueText;
    };
    set(rows[0]! as unknown as Element, "twitch.viewers", "in", "1, 2");
    set(rows[1]! as unknown as Element, "ctx.combo", "gte", '{"n":3,"minutes":5,"scope":"any"}');

    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect((writes[0]!.conditions as { all: Array<{ field: string; op: string; value: unknown }> }).all).toEqual([
      { field: "twitch.viewers", op: "in", value: [1, 2] },
      { field: "ctx.combo", op: "gte", value: { n: 3, minutes: 5, scope: "any" } }
    ]);
    await window.happyDOM.abort();
  });

  it("restores condition controls when a new rule is created from Sonst", async () => {
    const fallback = { ...roundTripRule, name: "Sonst", is_fallback: true,
      conditions: { v: 1, all: [] }, choices: [] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [fallback] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules .fallback-row")).not.toBeNull());

    (window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement).click();
    expect(window.document.querySelector("#conditions")?.closest(".rule-section")?.hasAttribute("hidden")).toBe(false);
    (window.document.getElementById("add-condition") as unknown as HTMLButtonElement).click();
    expect(window.document.querySelectorAll("#conditions .condition")).toHaveLength(1);
    await window.happyDOM.abort();
  });

  it("saves edited action parameters and retains the hidden fields on that action", async () => {
    const chatRule = { ...roundTripRule, event_type: "channel.chat.message", name: "Chat action",
      conditions: { v: 1, all: [] }, always_actions: [{ type: "chat_reply", mode: "fixed", text: "old reply",
        reply_to_trigger: true, fallback_text: "safe fallback", max_chars: 200 }], choices: [] };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (init.method === "PUT") { submitted = body; return Response.json({ ...chatRule, ...body, revision: 5 }); }
      return Response.json({ rules: [chatRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const reply = window.document.querySelector("[data-action-text]") as unknown as HTMLInputElement;
    reply.value = "new reply";
    reply.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(submitted).toBeDefined());

    expect((submitted!.always_actions as Array<Record<string, unknown>>)[0]).toEqual({ type: "chat_reply", mode: "fixed",
      text: "new reply", reply_to_trigger: true, fallback_text: "safe fallback", max_chars: 200 });
    await window.happyDOM.abort();
  });

  it("persists a changed alert dropdown on an existing rule", async () => {
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (init.method === "PUT") { submitted = body; return Response.json({ ...roundTripRule, ...body, revision: 5 }); }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const alert = window.document.querySelector("[data-choice-actions] [data-action-alert]") as unknown as HTMLSelectElement;
    alert.value = "4";
    alert.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect((submitted!.choices as Array<{ actions: Array<{ alert_id: number }> }>)[0]!.actions[0]!.alert_id).toBe(4);
    await window.happyDOM.abort();
  });

  it("keeps newer edits and the selected draft when a save response arrives", async () => {
    let finishSave!: (response: Response) => void;
    let saveStarted!: () => void;
    const started = new Promise<void>((resolve) => { saveStarted = resolve; });
    const gate = new Promise<Response>((resolve) => { finishSave = resolve; });
    const otherRule = { ...roundTripRule, id: 78, name: "Other draft", revision: 2 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (init.method === "PUT") { saveStarted(); return gate; }
      return Response.json({ rules: [roundTripRule, otherRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "Submitted name";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await started;
    name.value = "Newer unsaved name";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    finishSave(Response.json({ ...roundTripRule, name: "Submitted name", revision: 5 }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
    expect((window.document.getElementById("name") as unknown as HTMLInputElement).value).toBe("Newer unsaved name");
    expect((window.document.getElementById("revision") as unknown as HTMLInputElement).value).toBe("5");
    expect((window.document.querySelector("[data-page-save]") as unknown as HTMLButtonElement | null)?.disabled).not.toBe(false);
    await window.happyDOM.abort();
  });

  it("does not install a pending save response into a different selected draft", async () => {
    let finishSave!: (response: Response) => void;
    let saveStarted!: () => void;
    const started = new Promise<void>((resolve) => { saveStarted = resolve; });
    const gate = new Promise<Response>((resolve) => { finishSave = resolve; });
    const otherRule = { ...roundTripRule, id: 78, name: "Other draft", revision: 2 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (init.method === "PUT") { saveStarted(); return gate; }
      return Response.json({ rules: [roundTripRule, otherRule] });
    });
    const window = await mountRules(fetchMock);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "Submitted name";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await started;
    (window.document.querySelector("#rules [data-rule-id='78'] .rule-info") as unknown as HTMLButtonElement).click();
    expect((window.document.getElementById("rule-id") as unknown as HTMLInputElement).value).toBe("78");
    finishSave(Response.json({ ...roundTripRule, name: "Submitted name", revision: 5 }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
    expect((window.document.getElementById("rule-id") as unknown as HTMLInputElement).value).toBe("78");
    expect((window.document.getElementById("revision") as unknown as HTMLInputElement).value).toBe("2");
    expect((window.document.getElementById("name") as unknown as HTMLInputElement).value).toBe("Other draft");
    await window.happyDOM.abort();
  });

  it("requires a saved rule and matching saved variants before sending a rule test", async () => {
    const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      requests.push({ path: url.pathname, method: init.method ?? "GET", ...(body ? { body } : {}) });
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    (window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement).click();
    const send = window.document.querySelector("[data-rule-test-send]") as unknown as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    expect(send.disabled).toBe(false);
    (window.document.querySelector("[data-choice-weight]") as unknown as HTMLInputElement).value = "50";
    (window.document.querySelector("[data-choice-weight]") as unknown as HTMLInputElement)
      .dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    expect(send.disabled).toBe(true);
    await window.happyDOM.abort();
  });

  it("refreshes alert choices and rule summaries after alerts change", async () => {
    let alertReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) {
        alertReads += 1;
        return Response.json({ alerts: [{ id: 3, name: alertReads === 1 ? "Alert 3" : "Fresh alert" }] });
      }
      return Response.json({ rules: [{ ...roundTripRule, always_actions: [{ type: "alert", alert_id: 3 }], choices: [] }] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules .rule-sentence")?.textContent).toContain("Alert 3"));
    const initialAlertReads = alertReads;
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:alerts-changed"));
    await vi.waitFor(() => expect(alertReads).toBeGreaterThan(initialAlertReads));
    await vi.waitFor(() => expect(window.document.querySelector("#rules .rule-sentence")?.textContent).toContain("Fresh alert"));
    expect(window.document.querySelector("#rules .rule-sentence")?.textContent).toContain("Fresh alert");
    expect((window.document.querySelector("[data-action-alert]") as unknown as HTMLSelectElement)?.selectedOptions[0]?.textContent)
      .toBe("Fresh alert");
    await window.happyDOM.abort();
  });

  it("preserves an edited rule draft when the list is reordered", async () => {
    const second = { ...roundTripRule, id: 78, name: "Second rule", revision: 1 };
    let reordered = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (url.pathname.endsWith("/rules/reorder")) {
        reordered = true;
        return Response.json({ rules: [{ ...second, position: 0, revision: 2 }, { ...roundTripRule, position: 1, revision: 5 }] });
      }
      return Response.json({ rules: reordered
        ? [{ ...second, position: 0, revision: 2 }, { ...roundTripRule, position: 1, revision: 5 }]
        : [roundTripRule, second] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "Unsaved while moving";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    (window.document.querySelector("#rules [data-rule-id='78'] [aria-label='Nach oben verschieben']") as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(reordered).toBe(true));
    await vi.waitFor(() => expect((window.document.getElementById("revision") as unknown as HTMLInputElement).value).toBe("5"));
    expect((window.document.getElementById("name") as unknown as HTMLInputElement).value).toBe("Unsaved while moving");
    await window.happyDOM.abort();
  });

  it("lets a variant add a supported second action and saves both actions", async () => {
    const chatRule = { ...roundTripRule, event_type: "channel.chat.message", name: "Chat variants",
      conditions: { v: 1, all: [] }, always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }] };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") { saved = body; return Response.json({ ...chatRule, ...body, revision: 5 }); }
      return Response.json({ rules: [chatRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    (window.document.querySelector('[data-rule-tabs] [data-event="channel.chat.message"]') as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77'] strong")?.textContent).toBe("Chat variants"));
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    (window.document.querySelector("[data-choice-row] [data-add-action]") as unknown as HTMLButtonElement).click();
    const actions = window.document.querySelectorAll("[data-choice-actions] [data-action-row]");
    expect(actions).toHaveLength(2);
    const kind = actions[1]!.querySelector('[aria-label="Aktion"]') as unknown as HTMLSelectElement;
    expect([...kind.options].map((item) => item.value)).toContain("chat_reply");
    kind.value = "chat_reply";
    kind.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    const text = actions[1]!.querySelector("[data-action-text]") as unknown as HTMLInputElement;
    text.value = "Willkommen im Chat";
    text.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    (window.document.querySelector("[data-choice-weight]") as unknown as HTMLInputElement).value = "100";
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.choices as Array<{ actions: unknown[] }>)[0]!.actions).toEqual([
      { type: "alert", alert_id: 3 }, { type: "chat_reply", mode: "fixed", text: "Willkommen im Chat" }
    ]);
    await window.happyDOM.abort();
  });

  it("does not offer unavailable Topfi actions and disables event-incompatible templates", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    (window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]')?.getAttribute("aria-selected")).toBe("true"));
    (window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement).click();
    (window.document.querySelector("[data-add-always]") as unknown as HTMLButtonElement).click();
    const action = window.document.querySelector("[data-always-actions] [aria-label='Aktion']") as unknown as HTMLSelectElement;
    expect([...action.options].map((item) => item.value)).not.toContain("topfi");
    expect((window.document.querySelector('[data-template-kind="Stammraider"]') as unknown as HTMLButtonElement).disabled).toBe(true);
    expect((window.document.querySelector('[data-template-kind="Erster Sub"]') as unknown as HTMLButtonElement).disabled).toBe(true);
    const follow = window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as unknown as HTMLButtonElement;
    follow.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]')?.getAttribute("aria-selected")).toBe("true"));
    expect((window.document.querySelector('[data-template-kind="Stammraider"]') as unknown as HTMLButtonElement).disabled).toBe(true);
    const sub = window.document.querySelector('[data-rule-tabs] [data-event="channel.subscribe"]') as unknown as HTMLButtonElement;
    sub.click();
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.subscribe"]')?.getAttribute("aria-selected")).toBe("true"));
    expect((window.document.querySelector('[data-template-kind="Erster Sub"]') as unknown as HTMLButtonElement).disabled).toBe(false);
    await window.happyDOM.abort();
  });

  it("keeps a saved no-action variant empty when only the rule name changes", async () => {
    const noOpVariant = { ...roundTripRule, always_actions: [{ type: "ignore", count_as: null }],
      choices: [{ weight_pct: 100, actions: [] }] };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") { submitted = body; return Response.json({ ...noOpVariant, ...body, revision: 5 }); }
      return Response.json({ rules: [noOpVariant] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "No-op retained";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.choices).toEqual([{ weight_pct: 100, actions: [] }]);
    await window.happyDOM.abort();
  });

  it("sends only one create request while a new rule save is pending and keeps editing enabled", async () => {
    let finishSave!: (response: Response) => void;
    let saveStarted!: () => void;
    const started = new Promise<void>((resolve) => { saveStarted = resolve; });
    const gate = new Promise<Response>((resolve) => { finishSave = resolve; });
    const requests: Array<{ method: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        requests.push({ method: "POST", body }); saveStarted(); return gate;
      }
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    (window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement).click();
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "One new rule";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await started;
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    name.value = "Edited while saving";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    expect(requests).toHaveLength(1);
    expect(name.value).toBe("Edited while saving");
    finishSave(Response.json({ id: 88, record_id: "created-88", event_type: "channel.raid", revision: 1,
      enabled: true, name: "One new rule", priority: 0, conditions: { v: 1, all: [] }, always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }], cooldown_s: 0,
      cooldown_scope: "rule", text_override: null, tts_user_text: null }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
    await window.happyDOM.abort();
  });

  it("restores the saved rule through the explicit discard action", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "Unsaved rename";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:discard-rules"));
    expect(name.value).toBe(roundTripRule.name);
    expect(window.document.querySelector("#rule-form")?.getAttribute("data-dirty")).toBe("false");
    await window.happyDOM.abort();
  });

  it("discards the edited draft and prevents duplicate toggle requests while pending", async () => {
    let releaseToggle!: (response: Response) => void;
    const pendingToggle = new Promise<Response>((resolve) => { releaseToggle = resolve; });
    let toggleRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT" && url.pathname.endsWith("/rules/77")) {
        toggleRequests++;
        return pendingToggle;
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    Object.defineProperty(window, "confirm", { value: vi.fn(() => true), configurable: true });
    const name = window.document.querySelector("#name") as unknown as HTMLInputElement;
    name.value = "Unsaved name";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    const toggle = window.document.querySelector("#rules [role='switch']") as unknown as HTMLButtonElement;
    toggle.click();
    await vi.waitFor(() => expect(toggleRequests).toBe(1));
    expect(name.value).toBe("Round trip");
    expect(window.document.querySelector("#rule-form")?.getAttribute("data-dirty")).toBe("false");
    toggle.click();
    expect(toggleRequests).toBe(1);
    releaseToggle(Response.json({ ok: true }));
    await window.happyDOM.abort();
  });

  it("disables real-action tests while any rule edit is unsaved", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const alwaysAction = window.document.querySelector("[data-always-actions] [data-action-row]")!;
    (alwaysAction.querySelector('[aria-label="Aktion entfernen"]') as unknown as HTMLButtonElement).click();
    (window.document.querySelector("[data-run-actions]") as unknown as HTMLInputElement).checked = true;
    expect((window.document.querySelector("[data-rule-test-send]") as unknown as HTMLButtonElement).disabled).toBe(true);
    await window.happyDOM.abort();
  });

  it("uses valid integer raid fixtures at inclusive range endpoints and zero", async () => {
    const rangeRule = { ...roundTripRule, conditions: { v: 1, all: [
      { field: "twitch.viewers", op: "between", value: [5, 6] }
    ] } };
    const requests: Array<{ path: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "POST") {
        requests.push({ path: url.pathname, body });
        if (url.pathname.endsWith("/test")) return Response.json({ error: "fixture_complete" }, { status: 500 });
      }
      return Response.json({ rules: [rangeRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    const rangeSend = window.document.querySelector("[data-rule-test-send]") as unknown as HTMLButtonElement;
    (window.document.querySelector("[data-run-actions]") as unknown as HTMLInputElement).checked = false;
    Object.defineProperty(window, "confirm", { value: vi.fn(() => true), configurable: true });
    expect(rangeSend.disabled).toBe(false);
    rangeSend.click();
    await vi.waitFor(() => expect(requests.some((request) => request.path.endsWith("/test"))).toBe(true));
    expect((requests.find((request) => request.path.endsWith("/test"))?.body?.fields as { viewers: number }).viewers)
      .toBeGreaterThanOrEqual(5);
    expect((requests.find((request) => request.path.endsWith("/test"))?.body?.fields as { viewers: number }).viewers)
      .toBeLessThanOrEqual(6);
    expect(Number.isInteger((requests.find((request) => request.path.endsWith("/test"))?.body?.fields as { viewers: number }).viewers)).toBe(true);
    await window.happyDOM.abort();

    const zeroRule = { ...roundTripRule, conditions: { v: 1, all: [
      { field: "twitch.viewers", op: "lte", value: 0 }
    ] } };
    const zeroRequests: Array<Record<string, unknown>> = [];
    const zeroWindow = await mountRules(vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "POST" && url.pathname.endsWith("/test")) {
        zeroRequests.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Response.json({ error: "fixture_complete" }, { status: 500 });
      }
      return Response.json({ rules: [zeroRule] });
    }));
    await vi.waitFor(() => expect(zeroWindow.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    const zeroSend = zeroWindow.document.querySelector("[data-rule-test-send]") as unknown as HTMLButtonElement;
    (zeroWindow.document.querySelector("[data-run-actions]") as unknown as HTMLInputElement).checked = false;
    expect(zeroSend.disabled).toBe(false);
    zeroSend.click();
    await vi.waitFor(() => expect(zeroRequests).toHaveLength(1));
    expect((zeroRequests[0]!.fields as { viewers: number }).viewers).toBe(0);
    await zeroWindow.happyDOM.abort();
  });

  it("keeps counter amount mode visible and preserves it when another counter field changes", async () => {
    const counterRule = { ...roundTripRule, always_actions: [{ type: "counter", counter: "Bits", delta: "{amount}" }], choices: [] };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") { submitted = body; return Response.json({ ...counterRule, ...body, revision: 5 }); }
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    (window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement).click();
    const delta = window.document.querySelector("[data-action-delta]") as unknown as HTMLInputElement;
    expect(delta.value).toBe("{amount}");
    expect(delta.type).toBe("text");
    const name = window.document.querySelector("[data-action-counter]") as unknown as HTMLInputElement;
    name.value = "Bits total";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect((submitted!.always_actions as Array<Record<string, unknown>>)[0]).toEqual({
      type: "counter", counter: "Bits total", delta: "{amount}"
    });
    await window.happyDOM.abort();
  });

  it("clears rule-check results and ignores a late response after selecting another rule", async () => {
    let finishPreview!: (response: Response) => void;
    const previewGate = new Promise<Response>((resolve) => { finishPreview = resolve; });
    const secondRule = { ...roundTripRule, id: 78, name: "Second rule", revision: 1 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/77/preview")) return previewGate;
      if (url.pathname.endsWith("/78/preview")) return Response.json({ matched: true,
        conditions: [{ field: "twitch.viewers", matched: true }], text: "Second rule result" });
      return Response.json({ rules: [roundTripRule, secondRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    (window.document.querySelector("[data-rule-check]") as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/77/preview"))).toBe(true));
    (window.document.querySelector("#rules [data-rule-id='78'] .rule-info") as unknown as HTMLButtonElement).click();
    expect(window.document.querySelector("[data-rule-results]")?.children).toHaveLength(0);
    finishPreview(Response.json({ matched: true, conditions: [{ field: "twitch.viewers", matched: true }], text: "Old rule result" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.document.querySelector("[data-rule-results]")?.textContent).not.toContain("wahr");
    expect(window.document.querySelector("[data-sidebar-caption]")?.textContent).not.toBe("Old rule result");
    await window.happyDOM.abort();
  });

  it("disables rule checking and reserves save-first guidance while the draft is dirty", async () => {
    let previews = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/preview")) { previews++; return Response.json({ matched: true, conditions: [], text: "Preview" }); }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    const check = window.document.querySelector("[data-rule-check]") as unknown as HTMLButtonElement;
    const hint = window.document.querySelector("[data-rule-check-hint]") as HTMLElement | null;
    expect(check.disabled).toBe(false);
    expect(hint).not.toBeNull();
    expect(hint!.textContent).toBe("");
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "Unsaved draft";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    expect(check.disabled).toBe(true);
    expect(hint!.textContent).toContain("zuerst");
    check.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(previews).toBe(0);
    expect(window.document.querySelector("[data-rule-check-hint]")).not.toBeNull();
    await window.happyDOM.abort();
  });

  it("reconciles saved rule order, active counts, and tile references from the server", async () => {
    const fallback = { ...roundTripRule, id: 99, name: "Sonst", is_fallback: true, position: 99,
      conditions: { v: 1, all: [] }, choices: [] };
    let created: Record<string, unknown> | undefined;
    let savedList = [fallback];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        created = { ...body, id: 88, record_id: "created-88", revision: 1, position: 0, is_fallback: false };
        savedList = [created as typeof fallback, fallback];
        return Response.json(created, { status: 201 });
      }
      if (url.pathname.endsWith("/rules")) return Response.json({ rules: savedList });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='99']")).not.toBeNull());
    let changes = 0;
    window.document.addEventListener("alertwerk:rules-changed", () => { changes += 1; });
    (window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement).click();
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "Before fallback";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='88']")).not.toBeNull());
    const ids = [...window.document.querySelectorAll("#rules [data-rule-id]")].map((row) => row.getAttribute("data-rule-id"));
    expect(ids).toEqual(["88", "99"]);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.raid"] .mono')?.textContent).toBe("1"));
    expect(changes).toBeGreaterThan(0);
    expect(created).toBeDefined();
    await window.happyDOM.abort();
  });

  it("blocks a second save for the same event type while the first save is in flight", async () => {
    let finishFirstSave!: (response: Response) => void;
    const firstSave = new Promise<Response>((resolve) => { finishFirstSave = resolve; });
    const secondRule = { ...roundTripRule, id: 78, record_id: "rule-record-78", name: "Second rule", revision: 1 };
    let puts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") {
        puts++;
        return puts === 1 ? firstSave : Response.json({ ...secondRule, revision: 2 });
      }
      return Response.json({ rules: [roundTripRule, secondRule] });
    });
    const window = await mountRules(fetchMock);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "First edited";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await vi.waitFor(() => expect(puts).toBe(1));
    (window.document.querySelector("#rules [data-rule-id='78'] .rule-info") as unknown as HTMLButtonElement).click();
    name.value = "Second edited";
    name.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    window.document.dispatchEvent(new window.CustomEvent("alertwerk:save-rules"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const attemptedPuts = puts;
    finishFirstSave(Response.json({ ...roundTripRule, name: "First edited", revision: 5 }));
    try {
      expect(attemptedPuts).toBe(1);
    } finally {
      await window.happyDOM.abort();
    }
  });
});
