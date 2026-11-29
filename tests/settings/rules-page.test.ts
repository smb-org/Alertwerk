import { afterEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { renderRulesPage } from "../../src/settings";

const originalRule = {
  id: 77,
  record_id: "rule-record-77",
  event_type: "channel.raid",
  position: 0,
  enabled: false,
  name: "Round trip",
  conditions: { v: 1, all: [
    { field: "twitch.viewers", op: "gte", value: 5 },
    { field: "twitch.from_broadcaster_user_login", op: "eq", value: "[]" },
    { field: "twitch.from_broadcaster_user_login", op: "in", value: ["alpha,beta", " edge "] }
  ] },
  text_override: "Saved override",
  cooldown_s: 0,
  cooldown_scope: "rule",
  priority: 0,
  is_fallback: false,
  always_actions: [{ type: "ignore", count_as: null }],
  choices: [
    { weight_pct: 70, actions: [{ type: "alert", alert_id: 3 }] },
    { weight_pct: 30, actions: [{ type: "alert", alert_id: 4 }] }
  ],
  needs_remote: false,
  tts_user_text: null,
  updated_at: 100,
  revision: 4
};

describe("rules page editor DOM regressions", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps the selected operator and round-trips fields the form does not expose", async () => {
    const window = new Window({ url: "https://alertwerk.test/settings" });
    const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    let holdNextPut = false;
    let releasePendingPut: ((response: Response) => void) | null = null;
    let holdNextPost = false;
    let releasePendingPost: ((response: Response) => void) | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      requests.push({ path: url.pathname + url.search, method: init.method ?? "GET", ...(body ? { body } : {}) });
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        if (holdNextPost) {
          holdNextPost = false;
          return new Promise<Response>((resolve) => { releasePendingPost = resolve; });
        }
        return Response.json({ ...originalRule, ...body, id: 78, record_id: "created-78", revision: 1 }, { status: 201 });
      }
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        if (holdNextPut) {
          holdNextPut = false;
          return new Promise<Response>((resolve) => { releasePendingPut = resolve; });
        }
        return Response.json({ ...originalRule, ...body, revision: 5 });
      }
      return Response.json({ rules: [originalRule] });
    });
    Object.defineProperty(window, "fetch", { value: fetchMock, configurable: true });
    Object.defineProperty(window, "scrollTo", { value: vi.fn(), configurable: true });
    Object.defineProperty(window, "structuredClone", { value: structuredClone, configurable: true });
    window.document.write(renderRulesPage("1234", "fixture_channel"));
    const script = [...window.document.querySelectorAll("script")]
      .find((element) => element.textContent?.includes("draftToken"));
    expect(script).toBeDefined();
    window.eval(script!.textContent!);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const edit = [...window.document.querySelectorAll("button")].find((button) => button.textContent === "Bearbeiten");
    expect(edit).toBeDefined();
    edit!.click();
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    name.value = "Edited name";
    const form = window.document.getElementById("rule-form")!;
    (form.querySelector('button[type="submit"]') as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(requests.some((entry) => entry.method === "PUT"), JSON.stringify({
      requests, status: window.document.getElementById("status")?.textContent,
      valid: (form as unknown as HTMLFormElement).checkValidity()
    })).toBe(true));

    const save = requests.find((entry) => entry.method === "PUT")?.body;
    expect(save).toMatchObject({
      enabled: false,
      text_override: "Saved override",
      choices: originalRule.choices,
      always_actions: originalRule.always_actions,
      expected_record_id: "rule-record-77"
    });
    expect(save!.conditions).toEqual(originalRule.conditions);

    await vi.waitFor(() => expect(requests.filter((entry) => entry.path.includes("/rules?event_type=")).length)
      .toBeGreaterThan(1));
    const editAction = [...window.document.querySelectorAll("button")]
      .find((button) => button.textContent === "Bearbeiten");
    editAction!.click();
    const actionType = window.document.getElementById("action-type") as unknown as HTMLSelectElement;
    actionType.value = "alert";
    actionType.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    const alertId = window.document.getElementById("alert-id") as unknown as HTMLSelectElement;
    alertId.value = "3";
    alertId.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    (window.document.querySelector('#rule-form button[type="submit"]') as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(requests.filter((entry) => entry.method === "PUT")).toHaveLength(2));
    expect(requests.filter((entry) => entry.method === "PUT")[1]!.body?.always_actions)
      .toEqual([{ type: "alert", alert_id: 3 }]);
    await vi.waitFor(() => expect(requests.filter((entry) => entry.path.includes("/rules?event_type=")).length)
      .toBeGreaterThan(2));
    const editAgain = [...window.document.querySelectorAll("button")]
      .find((button) => button.textContent === "Bearbeiten");
    editAgain!.click();
    (window.document.getElementById("name") as unknown as HTMLInputElement).value = "Delayed rename";
    holdNextPut = true;
    (window.document.querySelector('#rule-form button[type="submit"]') as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(releasePendingPut).not.toBeNull());
    (window.document.getElementById("new-rule") as unknown as HTMLButtonElement).click();
    releasePendingPut!(Response.json({ ...originalRule, name: "Delayed rename", revision: 6 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((window.document.getElementById("rule-id") as unknown as HTMLInputElement).value).toBe("");
    (window.document.getElementById("add-condition") as unknown as HTMLButtonElement).click();
    const row = window.document.querySelector(".condition")!;
    const [field, operator] = row.querySelectorAll("select");
    field!.value = "twitch.viewers";
    field!.dispatchEvent(new window.Event("change", { bubbles: true }));
    operator!.value = "gte";
    operator!.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(operator!.value).toBe("gte");
    operator!.value = "between";
    operator!.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect((row.querySelector("input") as unknown as HTMLInputElement).type).toBe("text");
    field!.value = "ctx.combo";
    field!.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect((row.querySelector("input") as unknown as HTMLInputElement).type).toBe("text");

    (window.document.getElementById("new-rule") as unknown as HTMLButtonElement).click();
    (window.document.getElementById("name") as unknown as HTMLInputElement).value = "Create once";
    holdNextPost = true;
    const submit = window.document.querySelector('#rule-form button[type="submit"]') as unknown as HTMLButtonElement;
    submit.click();
    submit.click();
    await vi.waitFor(() => expect(releasePendingPost).not.toBeNull());
    expect(requests.filter((entry) => entry.method === "POST" && entry.path.endsWith("/rules"))).toHaveLength(1);
    releasePendingPost!(Response.json({ ...originalRule, id: 78, record_id: "created-78", revision: 1 }, { status: 201 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await window.happyDOM.abort();
  });

  it("ignores an older list load after switching event types", async () => {
    const window = new Window({ url: "https://alertwerk.test/settings" });
    let releaseRaid: ((response: Response) => void) | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.searchParams.get("event_type") === "channel.raid") {
        return new Promise<Response>((resolve) => { releaseRaid = resolve; });
      }
      const followRule = { ...originalRule, event_type: "channel.follow", name: "Follow row" };
      return Response.json({ rules: [followRule] });
    });
    Object.defineProperty(window, "fetch", { value: fetchMock, configurable: true });
    Object.defineProperty(window, "scrollTo", { value: vi.fn(), configurable: true });
    Object.defineProperty(window, "structuredClone", { value: structuredClone, configurable: true });
    window.document.write(renderRulesPage("1234", "fixture_channel"));
    const script = [...window.document.querySelectorAll("script")]
      .find((element) => element.textContent?.includes("draftToken"));
    window.eval(script!.textContent!);
    await vi.waitFor(() => expect(releaseRaid).not.toBeNull());
    const eventType = window.document.getElementById("event-type") as unknown as HTMLSelectElement;
    eventType.value = "channel.follow";
    eventType.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    await vi.waitFor(() => expect(window.document.querySelector("#rules strong")?.textContent).toBe("Follow row"));
    releaseRaid!(Response.json({ rules: [originalRule] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.document.querySelectorAll("#rules strong")).toHaveLength(1);
    expect(window.document.querySelector("#rules strong")?.textContent).toBe("Follow row");
    await window.happyDOM.abort();
  });

  it("serializes condition values from both the selected operator and field type", async () => {
    const window = new Window({ url: "https://alertwerk.test/settings" });
    const writes: Array<{ method: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method !== "POST") return Response.json({ rules: [] });
      if (init.method === "POST" || init.method === "PUT") {
        writes.push({ method: init.method, ...(body ? { body } : {}) });
        return Response.json({ ...(body ?? {}), id: 78, record_id: "created-78", revision: writes.length }, {
          status: init.method === "POST" ? 201 : 200
        });
      }
      return Response.json({ rules: [] });
    });
    Object.defineProperty(window, "fetch", { value: fetchMock, configurable: true });
    Object.defineProperty(window, "scrollTo", { value: vi.fn(), configurable: true });
    Object.defineProperty(window, "structuredClone", { value: structuredClone, configurable: true });
    window.document.write(renderRulesPage("1234", "fixture_channel"));
    const script = [...window.document.querySelectorAll("script")]
      .find((element) => element.textContent?.includes("draftToken"));
    window.eval(script!.textContent!);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(window.document.querySelector("style")?.textContent).toContain(".reserved{height:3.5rem;overflow:auto");
    expect(window.document.querySelector("style")?.textContent).not.toContain("max-height:5rem");

    (window.document.getElementById("name") as unknown as HTMLInputElement).value = "Between viewers";
    (window.document.getElementById("add-condition") as unknown as HTMLButtonElement).click();
    const row = window.document.querySelector(".condition")!;
    const [field, operator] = row.querySelectorAll("select");
    field!.value = "twitch.viewers";
    field!.dispatchEvent(new window.Event("change", { bubbles: true }));
    operator!.value = "between";
    operator!.dispatchEvent(new window.Event("change", { bubbles: true }));
    const value = row.querySelector("input") as unknown as HTMLInputElement;
    expect(value.type).toBe("text");
    value.value = "4, 9";
    (window.document.querySelector('#rule-form button[type="submit"]') as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect((writes[0]!.body!.conditions as { all: Array<{ value: unknown }> }).all[0]!.value).toEqual([4, 9]);

    await vi.waitFor(() => expect(window.document.getElementById("status")?.textContent).toBe("Regel gespeichert."));
    const eventType = window.document.getElementById("event-type") as unknown as HTMLSelectElement;
    eventType.value = "channel.raid";
    eventType.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([input]) =>
      new URL(String(input), "https://alertwerk.test").searchParams.get("event_type") === "channel.raid")).toBe(true));
    (window.document.getElementById("new-rule") as unknown as HTMLButtonElement).click();
    (window.document.getElementById("name") as unknown as HTMLInputElement).value = "Combo threshold";
    (window.document.getElementById("add-condition") as unknown as HTMLButtonElement).click();
    const comboRow = window.document.querySelector(".condition")!;
    const comboField = comboRow.querySelector("select")!;
    comboField.value = "ctx.combo";
    comboField.dispatchEvent(new window.Event("change", { bubbles: true }));
    (comboRow.querySelector("input") as unknown as HTMLInputElement).value = '{"n":3,"minutes":5,"scope":"any"}';
    for (let index = 0; index < 3; index += 1) {
      (window.document.getElementById("add-condition") as unknown as HTMLButtonElement).click();
    }
    const rows = [...window.document.querySelectorAll(".condition")];
    const setFieldAndOperator = (row: Element, fieldValue: string, operatorValue: string, inputValue: string) => {
      const selects = row.querySelectorAll("select");
      const field = selects[0] as unknown as HTMLSelectElement;
      field.value = fieldValue;
      field.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
      const operator = row.querySelectorAll("select")[1] as unknown as HTMLSelectElement;
      operator.value = operatorValue;
      operator.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
      (row.querySelector("input") as unknown as HTMLInputElement).value = inputValue;
    };
    setFieldAndOperator(rows[1] as unknown as Element, "twitch.viewers", "in", "1, 2");
    setFieldAndOperator(rows[2] as unknown as Element, "twitch.viewers", "nin", "4, 5");
    setFieldAndOperator(rows[3] as unknown as Element, "twitch.viewers", "gte", "");
    (window.document.querySelector('#rule-form button[type="submit"]') as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    const conditions = (writes[1]!.body!.conditions as { all: Array<{ field: string; op: string; value: unknown }> }).all;
    expect(conditions[0])
      .toEqual({ field: "ctx.combo", op: "gte", value: { n: 3, minutes: 5, scope: "any" } });
    expect(conditions[1]).toEqual({ field: "twitch.viewers", op: "in", value: [1, 2] });
    expect(conditions[2]).toEqual({ field: "twitch.viewers", op: "nin", value: [4, 5] });
    expect(conditions[3]).toEqual({ field: "twitch.viewers", op: "gte", value: null });
    await vi.waitFor(() => expect(window.document.getElementById("status")?.textContent).toBe("Regel gespeichert."));
    eventType.value = "channel.follow";
    eventType.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([input]) =>
      new URL(String(input), "https://alertwerk.test").searchParams.get("event_type") === "channel.follow")).toBe(true));
    (window.document.getElementById("new-rule") as unknown as HTMLButtonElement).click();
    (window.document.getElementById("name") as unknown as HTMLInputElement).value = "Follow time range";
    (window.document.getElementById("add-condition") as unknown as HTMLButtonElement).click();
    const timeRow = window.document.querySelector(".condition")!;
    setFieldAndOperator(timeRow as unknown as Element, "twitch.followed_at", "between",
      "2025-01-01T00:00:00Z, 2025-02-01T00:00:00Z");
    (window.document.querySelector('#rule-form button[type="submit"]') as unknown as HTMLButtonElement).click();
    await vi.waitFor(() => expect(writes).toHaveLength(3));
    expect((writes[2]!.body!.conditions as { all: Array<{ field: string; op: string; value: unknown }> }).all[0])
      .toEqual({ field: "twitch.followed_at", op: "between",
        value: ["2025-01-01T00:00:00Z", "2025-02-01T00:00:00Z"] });
    await window.happyDOM.abort();
  });
});
