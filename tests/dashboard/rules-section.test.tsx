import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { releasePendingAbortableGates, waitForAbortableGate } from "../abort-aware-gate";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { RulesSection } from "../../src/dashboard/rules/RulesSection";
import { validateRule } from "../../src/rules";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { keys } from "../../src/dashboard/data/keys";
import { HeaderOverlayStatus } from "../../src/dashboard/shell/OverlayStatus";
import type { RuleEventType } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";
import { sceneAlert } from "./scene-test-utils";
import { openRuleCheck, ruleAnswer, ruleAnswered, testSetting } from "./test-setting";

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

let queryClient: ReturnType<typeof renderDashboard>["client"];

function mountRules(fetchMock: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>, client?: QueryClient) {
  const queryFetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const response = await fetchMock(input, init) as Response;
    const url = new URL(String(input), "https://alertwerk.test");
    if (url.pathname.endsWith("/media") && response.ok) {
      const { media = [] } = await response.clone().json() as { media?: unknown[] };
      return Response.json({ media });
    }
    if (!url.pathname.endsWith("/rules/counts")) return response;
    const data = await response.clone().json() as { counts?: Record<string, number>; rules?: Array<{ event_type?: string; enabled?: boolean }> };
    if (data.counts) return response;
    const counts: Record<string, number> = {};
    for (const rule of data.rules ?? []) {
      if (rule.event_type && rule.enabled) counts[rule.event_type] = (counts[rule.event_type] ?? 0) + 1;
    }
    return Response.json({ counts });
  };
  vi.stubGlobal("fetch", queryFetch);
  function RulesFixture() {
    return <>
      <header className="global-status">
        <HeaderOverlayStatus channelId="1234" onOpenConnection={() => true} onOpenScenes={() => true} />
        <span data-live-status hidden />
      </header>
      <div className="section-layout" data-active-panel="rules">
        <div className="sections">
          <section className="panel" id="panel-rules" role="tabpanel" data-panel="rules">
          <RulesSection channelId="1234" active />
          </section>
        </div>
      </div>
      <SaveBar activeSection="rules" />
      <Toasts />
    </>;
  }
  const rendered = renderDashboard(<RulesFixture />, client);
  queryClient = rendered.client;
  // Die Seite beginnt auf dem Linienplan; diese Fälle prüfen die Linie „Raid“.
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-open-line="channel.raid"]')!);
  return window;
}

function saveRules(target: Document = document) {
  fireEvent.click(target.querySelector("[data-page-save]") as HTMLButtonElement);
}

function discardRules(target: Document = document) {
  fireEvent.click(target.querySelector("[data-page-discard]") as HTMLButtonElement);
}

/** Cheer ist ein Gleis der Bits-Linie: erst die Linie, dann die Art. */
function openCheer(window: { document: Document }): void {
  fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="channel.bits.use"]') as HTMLButtonElement);
  fireEvent.click(window.document.querySelector('[data-kind="channel.cheer"]') as HTMLButtonElement);
}

describe("rules page editor", () => {
  afterEach(() => {
    cleanup();
    releasePendingAbortableGates();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("offers one combined Sub rule tab", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]'))
      .not.toBeNull());

    expect(window.document.querySelectorAll('[data-rule-tabs] [data-event="alertwerk.sub"]')).toHaveLength(1);
    expect(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]')).toHaveTextContent("Sub");
    expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.subscribe"]')).toBeNull();
    expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.subscription.message"]')).toBeNull();
  });

  it("shows a migrated renewal fallback directly above Sonst with its migration note", async () => {
    const migratedRenewal = { ...roundTripRule, event_type: "alertwerk.sub", enabled: true,
      name: "Sonst resub", position: 0, is_fallback: false, is_legacy_fallback: true,
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }] } };
    const fallback = { ...roundTripRule, id: 78, event_type: "alertwerk.sub", enabled: true,
      name: "Sonst", position: 1, is_fallback: true, conditions: { v: 1, all: [] }, choices: [] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub"
        ? [migratedRenewal, fallback] : [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules .rule-row")).toHaveLength(2));

    const rows = [...window.document.querySelectorAll<HTMLElement>("#rules .rule-row")];
    expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual(["Alle Verlängerungen", "Sonst"]);
    expect(rows[0]!.querySelector(".rule-sentence")).toHaveTextContent("Aus der Umstellung: alle Verlängerungen");
    expect(rows[0]!.querySelector("[aria-label='Nach oben verschieben']")).toBeNull();
  });

  it("reserves the rules list while three loading skeleton rows are replaced by rules", async () => {
    let resolveRules!: (response: Response) => void;
    const rulesResponse = new Promise<Response>((resolve) => { resolveRules = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/rules") && !url.pathname.endsWith("/rules/counts")) {
        return waitForAbortableGate(rulesResponse, init.signal);
      }
      if (url.pathname.endsWith("/rules/counts")) return Response.json({ counts: {} });
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [] });
      return Response.json({ rules: [] });
    });
    const window = mountRules(fetchMock);

    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/rules?event_type="))).toBe(true));
    const list = window.document.getElementById("rules")!;
    expect(list).toHaveAttribute("aria-busy", "false");
    expect(list.querySelectorAll(".rules-skeleton-row")).toHaveLength(3);
    expect(list.querySelectorAll(".rules-skeleton-row[aria-hidden='true']")).toHaveLength(3);
    const loadingStatus = list.querySelector('[role="status"]');
    expect(loadingStatus).toBeTruthy();
    expect(loadingStatus).toHaveClass("sr-only");
    expect(loadingStatus).toHaveAttribute("role", "status");
    await vi.waitFor(() => expect(loadingStatus).toHaveTextContent("Regeln werden geladen …"));
    expect(loadingStatus?.closest(".rule-row")).toBeNull();
    expect(list).toHaveClass("rules-reserved");

    resolveRules(Response.json({ rules: [roundTripRule] }));
    await vi.waitFor(() => expect(list.querySelector("[data-rule-id='77']")).not.toBeNull());
    expect(list).toHaveClass("rules-reserved");
  });

  it("shows the overlay status in the header and no status card in the rules sidebar", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/status")) return Response.json({
        overlay_socket: { connected: false, count: 0 }, live_since: null, queue_size: 0,
        last_alert: { at: Date.UTC(2024, 0, 2, 12, 34), type: "channel.raid" }
      });
      if (url.pathname.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: ["one", "two"] } });
      return Response.json({ rules: [] });
    });
    const window = mountRules(fetchMock);

    await vi.waitFor(() => expect(window.document.querySelector("[data-shell-status]")?.textContent).toBe("Keine Szene verbunden"));
    expect(window.document.querySelector("[data-rule-test-bar]")).toBeInTheDocument();
    for (const value of ["eventsub", "queue", "last-alert"]) {
      expect(window.document.querySelector(`[data-aside-${value}]`)).toBeNull();
    }
  });

  it("shows catalog labels and saves weighted variants through the fixed save event", async () => {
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
    const window = mountRules(fetchMock);

    await vi.waitFor(() => expect(window.document.querySelectorAll("[data-choice-row]")).toHaveLength(1));
    expect(window.document.querySelector("[data-choice-weight-fixed]")?.textContent).toBe("100 %");
    expect(window.document.querySelector("[data-choice-weight]")).toBeNull();
    await vi.waitFor(() => expect(window.document.querySelector('[data-action-alert] option[value="3"]')).not.toBeNull());
    expect(window.document.querySelector('[data-event="channel.raid"]')?.textContent).toContain("Raid");
    expect(window.document.querySelector('[data-event="channel.raid"]')?.textContent).not.toContain("channel.raid");

    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Weighted Raid" } });
    fireEvent.click(window.document.querySelector("[data-add-choice]") as unknown as HTMLButtonElement);
    const weights = [...window.document.querySelectorAll("[data-choice-weight]")] as unknown as HTMLInputElement[];
    expect(weights).toHaveLength(2);
    fireEvent.change(weights[0]!, { target: { value: "60" } });
    fireEvent.change(weights[1]!, { target: { value: "40" } });
    expect(window.document.querySelector("[data-weight-status]")?.textContent).toBe("");
    expect(window.document.querySelector("[data-weight-status]")?.getAttribute("data-valid")).toBe("true");

    saveRules(window.document);
    await vi.waitFor(() => expect(requests.some((request) => request.method === "POST" && request.path.endsWith("/rules"))).toBe(true));
    const body = requests.find((request) => request.method === "POST")?.body;
    expect(body?.choices).toEqual([
      { weight_pct: 60, actions: [{ type: "alert", alert_id: 3 }] },
      { weight_pct: 40, actions: [{ type: "alert", alert_id: 3 }] }
    ]);
    expect(body?.always_actions).toEqual([]);
    expect(window.document.querySelector('#rule-form button[type="submit"]')).toBeNull();
  });

  it("labels variant weights and keeps variant actions together in the shared action style", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [roundTripRule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);

    const variantList = window.document.querySelector("[data-choices]")!;
    const variantRow = variantList.querySelector("[data-choice-row]")!;
    expect(variantRow).toHaveClass("satz-choice");
    expect(variantRow.querySelector(".satz-choice-hint")).toBeNull();
    expect(variantRow.querySelector("[data-choice-title]")).toHaveTextContent("Variante 1");
    const weight = variantRow.querySelector("[data-choice-weight]") as unknown as HTMLInputElement;
    expect(weight).toHaveAccessibleName("Anteil Zeile 1 in Prozent");
    expect(weight.closest("label")).toHaveTextContent("%");
    expect(weight.closest("label")).toHaveAttribute("data-choice-weight-group");
    expect(within(variantRow as HTMLElement).getByRole("spinbutton", { name: "Anteil Zeile 1 in Prozent" })).toBe(weight);
    expect(variantRow.querySelector("[aria-label='Variante 1 entfernen']")).toHaveClass("satz-remove");

    const alwaysActions = window.document.querySelector("[data-always-actions]")!;
    const variantActions = variantRow.querySelector("[data-choice-actions]")!;
    expect(alwaysActions).toHaveClass("action-list");
    expect(variantActions).toHaveClass("action-list");
    expect(variantActions.querySelector("[data-action-row]")).not.toBeNull();
    expect(variantRow.querySelector("[aria-label='Variante entfernen']")).toBeNull();
    expect(alwaysActions).not.toHaveTextContent("Keine weitere Aktion");

    const weightStatus = window.document.querySelector("[data-weight-status]")!;
    expect(variantList.nextElementSibling).toBe(weightStatus);
    expect(weightStatus.nextElementSibling).toHaveClass("satz-links");
  });

  it("describes the playback limit when an always action conflicts with a variant", async () => {
    const rule = {
      ...roundTripRule,
      always_actions: [{ type: "counter", counter: "subs", delta: 1 }],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }]
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [rule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    const alwaysActions = within(window.document.querySelector("[data-always-actions]")!);
    const extraKind = alwaysActions.getByLabelText("Zusatzaktion");
    expect(within(extraKind).queryByRole("option", { name: "Alert abspielen" })).toBeNull();
    expect(within(extraKind).queryByRole("option", { name: "An Topfi geben" })).toBeNull();
    expect(window.document.querySelector("[data-always-actions] [data-action-alert]")).toBeNull();
    expect(window.document.querySelectorAll("[data-choice-actions] [aria-label='Aktion']")).toHaveLength(1);
    expect(window.document.querySelector("[data-choice-actions] [data-action-alert]")).toHaveValue("3");
  });

  it("describes the playback limit when a variant action conflicts with an always action", async () => {
    const rule = {
      ...roundTripRule,
      always_actions: [{ type: "ignore", count_as: null }],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }, { type: "ignore", count_as: null }] }]
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [rule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    expect(window.document.querySelector("[data-always-actions] [data-action-alert]")).toBeNull();
    const playbackControls = window.document.querySelectorAll("[data-choice-actions] [aria-label='Aktion']");
    expect(playbackControls).toHaveLength(1);
    expect(playbackControls[0]).toHaveValue("alert");
    const variantKind = window.document.querySelector("[data-variant-kind]") as unknown as HTMLSelectElement;
    expect(within(variantKind as unknown as HTMLElement).queryByRole("option", { name: "Alert abspielen" })).toBeNull();
    expect(within(variantKind as unknown as HTMLElement).queryByRole("option", { name: "An Topfi geben" })).toBeNull();
  });

  it("disables Topfi when another playback action already exists", async () => {
    const rule = {
      ...roundTripRule,
      event_type: "alertwerk.sub",
      conditions: { v: 1, all: [] },
      always_actions: [{ type: "ignore", count_as: null }],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }, { type: "ignore", count_as: null }] }]
    };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") {
        submitted = body;
        return Response.json({ ...rule, ...body, revision: 5 });
      }
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub" ? [rule] : [] });
    });
    const window = mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]')
      ?.getAttribute("aria-selected")).toBe("true"));
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    const playbackControls = window.document.querySelectorAll("[data-choice-actions] [aria-label='Aktion']");
    expect(playbackControls).toHaveLength(1);
    expect(playbackControls[0]).toHaveValue("alert");
    expect(within(playbackControls[0] as unknown as HTMLElement).getByRole("option", { name: "Topfi spricht" })).toBeEnabled();
    fireEvent.change(playbackControls[0] as unknown as HTMLSelectElement, { target: { value: "topfi" } });
    expect(window.document.querySelectorAll("[data-choice-actions] [aria-label='Aktion']")).toHaveLength(1);
    expect(window.document.querySelector("[data-choice-actions] [data-variant-kind]")).toHaveValue("ignore");
    saveRules(window.document);
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect((submitted!.choices as Array<{ actions: Array<Record<string, unknown>> }>)[0]!.actions)
      .toEqual([{ type: "topfi", fallback_alert_id: 3, after_busy: "fallback" }, { type: "ignore", count_as: null }]);
    expect(validateRule(submitted, "alertwerk.sub")).toEqual([]);
  });

  it("renders Ignorieren as an action row without extra config copy", async () => {
    const ignoreRule = { ...roundTripRule, choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [ignoreRule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    expect(window.document.querySelector("[data-choice-row] [aria-label='Aktion']")).toHaveValue("ignore");
    expect(window.document.querySelector("[data-choice-actions]")).not.toHaveTextContent("Keine weitere Aktion");
    expect(window.document.querySelector("[data-choice-actions] [data-action-alert]")).toBeNull();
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

    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const row = window.document.querySelector(".condition")!;
    expect((row.querySelector('[aria-label="Operator"]') as unknown as HTMLSelectElement).value).toBe("gte");
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Round trip updated" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(writes).toHaveLength(1));

    expect(writes[0]!.body).toMatchObject({
      enabled: false,
      text_override: "Saved override",
      choices: roundTripRule.choices,
      always_actions: [{ type: "ignore", count_as: null }],
      expected_record_id: "rule-record-77"
    });
    expect(writes[0]!.body!.conditions).toEqual(roundTripRule.conditions);
  });

  it("ignores an older list load after switching event types", async () => {
    const releaseRaid: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.searchParams.get("event_type") === "channel.raid") {
        const pending = new Promise<Response>((resolve) => { releaseRaid.push(resolve); });
        return waitForAbortableGate(pending, init.signal);
      }
      return Response.json({ rules: [{ ...roundTripRule, event_type: "channel.follow", name: "Follow row" }] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(releaseRaid.length).toBeGreaterThan(0));

    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as unknown as HTMLButtonElement);
    expect(window.document.querySelector("#rules [data-rule-id='77']")).toBeNull();
    await vi.waitFor(() => expect(window.document.querySelector("#rules strong")?.textContent).toBe("Follow row"));
    for (const release of releaseRaid.splice(0)) release(Response.json({ rules: [roundTripRule] }));
    await act(async () => { await Promise.resolve(); });
    expect(window.document.querySelectorAll("#rules strong")).toHaveLength(1);
    expect(window.document.querySelector("#rules strong")?.textContent).toBe("Follow row");
  });

  it("removes the previous event's interactive rule rows while the next list is loading", async () => {
    const releaseFollow: Array<(response: Response) => void> = [];
    const followList = new Promise<Response>((resolve) => { releaseFollow.push(resolve); });
    let followRowsPending = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.searchParams.get("event_type") === "channel.follow" && followRowsPending) {
        followRowsPending = false;
        return waitForAbortableGate(followList, init.signal);
      }
      if (url.searchParams.get("event_type") === "channel.follow") {
        return Response.json({ rules: [{ ...roundTripRule, event_type: "channel.follow", name: "Follow" }] });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as unknown as HTMLButtonElement);
    expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(0);
    for (const release of releaseFollow.splice(0)) {
      release(Response.json({ rules: [{ ...roundTripRule, event_type: "channel.follow", name: "Follow" }] }));
    }
    await vi.waitFor(() => expect(window.document.querySelector("#rules strong")?.textContent).toBe("Follow"));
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
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "Typed conditions" } });

    const addCondition = window.document.getElementById("add-condition") as unknown as HTMLButtonElement;
    fireEvent.click(addCondition); fireEvent.click(addCondition);
    const rows = [...window.document.querySelectorAll(".condition")];
    const set = (row: Element, fieldName: string, operatorName: string, valueText: string) => {
      const selects = row.querySelectorAll("select");
      const field = selects[0] as unknown as HTMLSelectElement;
      fireEvent.change(field, { target: { value: fieldName } });
      const operator = row.querySelectorAll("select")[1] as unknown as HTMLSelectElement;
      fireEvent.change(operator, { target: { value: operatorName } });
      if (fieldName === "ctx.combo") {
        const parsed = JSON.parse(valueText) as { n: number; minutes: number; scope: string };
        fireEvent.change(row.querySelector("[aria-label='Anzahl']") as HTMLInputElement,
          { target: { value: String(parsed.n) } });
        fireEvent.change(row.querySelector("[aria-label='Minuten']") as HTMLInputElement,
          { target: { value: String(parsed.minutes) } });
        fireEvent.change(row.querySelector("[aria-label='Bereich']") as unknown as HTMLSelectElement,
          { target: { value: parsed.scope } });
      } else fireEvent.change(row.querySelector("input") as HTMLInputElement, { target: { value: valueText } });
    };
    set(rows[0]! as unknown as Element, "twitch.viewers", "in", "1, 2");
    set(rows[1]! as unknown as Element, "ctx.combo", "gte", '{"n":3,"minutes":5,"scope":"any"}');

    saveRules(window.document);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect((writes[0]!.conditions as { all: Array<{ field: string; op: string; value: unknown }> }).all).toEqual([
      { field: "twitch.viewers", op: "in", value: [1, 2] },
      { field: "ctx.combo", op: "gte", value: { n: 3, minutes: 5, scope: "any" } }
    ]);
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

    fireEvent.click(window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement);
    expect(window.document.querySelector("#conditions")?.closest(".satz-section")?.hasAttribute("hidden")).toBe(false);
    fireEvent.click(window.document.getElementById("add-condition") as unknown as HTMLButtonElement);
    expect(window.document.querySelectorAll("#conditions .condition")).toHaveLength(1);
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
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="channel.chat.message"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const reply = window.document.querySelector("[data-action-text]") as unknown as HTMLInputElement;
    fireEvent.change(reply, { target: { value: "new reply" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(submitted).toBeDefined());

    expect((submitted!.always_actions as Array<Record<string, unknown>>)[0]).toEqual({ type: "chat_reply", mode: "fixed",
      text: "new reply", reply_to_trigger: true, fallback_text: "safe fallback", max_chars: 200 });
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
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const alert = window.document.querySelector("[data-choice-actions] [data-action-alert]") as unknown as HTMLSelectElement;
    fireEvent.change(alert, { target: { value: "4" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect((submitted!.choices as Array<{ actions: Array<{ alert_id: number }> }>)[0]!.actions[0]!.alert_id).toBe(4);
  });

  it("keeps newer edits and the selected draft when a save response arrives", async () => {
    let finishSave!: (response: Response) => void;
    let saveStarted!: () => void;
    const started = new Promise<void>((resolve) => { saveStarted = resolve; });
    const gate = new Promise<Response>((resolve) => { finishSave = resolve; });
    const otherRule = { ...roundTripRule, id: 78, record_id: "rule-record-78", name: "Other draft", revision: 2 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (init.method === "PUT") { saveStarted(); return waitForAbortableGate(gate, init.signal); }
      return Response.json({ rules: [roundTripRule, otherRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Submitted name" } });
    saveRules(window.document);
    await started;
    fireEvent.change(name, { target: { value: "Newer unsaved name" } });
    finishSave(Response.json({ ...roundTripRule, name: "Submitted name", revision: 5 }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
    expect((window.document.getElementById("name") as unknown as HTMLInputElement).value).toBe("Newer unsaved name");
    expect((window.document.getElementById("revision") as unknown as HTMLInputElement).value).toBe("5");
    const save = window.document.querySelector("[data-page-save]") as HTMLButtonElement;
    expect(save.dataset.settingsDirty).toBe("true");
    expect(save.disabled).toBe(false);
  });

  it("does not install a pending save response into a different selected draft", async () => {
    let finishSave!: (response: Response) => void;
    let saveStarted!: () => void;
    const started = new Promise<void>((resolve) => { saveStarted = resolve; });
    const gate = new Promise<Response>((resolve) => { finishSave = resolve; });
    const otherRule = { ...roundTripRule, id: 78, record_id: "rule-record-78", name: "Other draft", revision: 2 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (init.method === "PUT") { saveStarted(); return waitForAbortableGate(gate, init.signal); }
      return Response.json({ rules: [roundTripRule, otherRule] });
    });
    const window = await mountRules(fetchMock);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Submitted name" } });
    saveRules(window.document);
    await started;
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='78'] .rule-info") as unknown as HTMLButtonElement);
    expect((window.document.getElementById("rule-id") as unknown as HTMLInputElement).value).toBe("78");
    finishSave(Response.json({ ...roundTripRule, name: "Submitted name", revision: 5 }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
    expect((window.document.getElementById("rule-id") as unknown as HTMLInputElement).value).toBe("78");
    expect((window.document.getElementById("revision") as unknown as HTMLInputElement).value).toBe("2");
    expect((window.document.getElementById("name") as unknown as HTMLInputElement).value).toBe("Other draft");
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
    fireEvent.click(window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement);
    const send = window.document.querySelector("[data-rule-test-send]") as unknown as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    expect(send.disabled).toBe(false);
    fireEvent.change(window.document.querySelector("[data-choice-weight]") as HTMLInputElement,
      { target: { value: "50" } });
    expect(send.disabled).toBe(true);
  });

  it("allows sending a clean rule whose saved choices array is empty", async () => {
    const emptyChoices = { ...roundTripRule, always_actions: [{ type: "ignore", count_as: null }], choices: [] };
    let savedRule = emptyChoices;
    const testBodies: Array<Record<string, unknown> | undefined> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/test") && init.method === "POST") { testBodies.push(body); return Response.json({ ok: true }); }
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        savedRule = { ...emptyChoices, ...body, revision: 5 };
        return Response.json(savedRule);
      }
      return Response.json({ rules: [savedRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const send = window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement;
    await vi.waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await vi.waitFor(() => expect(testBodies).toHaveLength(1));
    expect(testBodies[0]).toMatchObject({ force_rule_id: 77, type: "channel.raid" });
    expect(testBodies[0]).not.toHaveProperty("force_choice");
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement,
      { target: { value: "Leere Auswahl gespeichert" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(window.document.querySelector("[data-rule-test-send]")).toBeEnabled());
    fireEvent.click(window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement);
    await vi.waitFor(() => expect(testBodies).toHaveLength(2));
  });

  it("refreshes alert choices and rule summaries after alerts change", async () => {
    let alertReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) {
        alertReads += 1;
        return Response.json({ alerts: [{ id: 3, name: alertReads === 1 ? "Alert 3" : "Fresh alert" }] });
      }
      return Response.json({ rules: [{ ...roundTripRule, always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }] }] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules .rule-info")?.textContent).toContain("Alert 3"));
    const initialAlertReads = alertReads;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: keys.alerts("1234") });
    });
    await vi.waitFor(() => expect(alertReads).toBeGreaterThan(initialAlertReads));
    await vi.waitFor(() => expect(window.document.querySelector("#rules .rule-info")?.textContent).toContain("Fresh alert"));
    expect(window.document.querySelector("#rules .rule-info")?.textContent).toContain("Fresh alert");
    expect((window.document.querySelector("[data-choice-actions] [data-action-alert]") as unknown as HTMLSelectElement)?.selectedOptions[0]?.textContent)
      .toBe("Fresh alert");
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
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Unsaved while moving" } });
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='78'] [aria-label='Nach oben verschieben']") as unknown as HTMLButtonElement);
    await vi.waitFor(() => expect(reordered).toBe(true));
    await vi.waitFor(() => expect((window.document.getElementById("revision") as unknown as HTMLInputElement).value).toBe("5"));
    expect((window.document.getElementById("name") as unknown as HTMLInputElement).value).toBe("Unsaved while moving");
  });

  it("moves a rule during a running stream only after the live question", async () => {
    const second = { ...roundTripRule, id: 78, name: "Second rule", revision: 1 };
    let reorders = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (path.endsWith("/status")) return Response.json({ live_since: Date.now() - 60_000 });
      if (path.endsWith("/rules/reorder")) reorders += 1;
      return Response.json({ rules: [roundTripRule, second] });
    });
    const window = await mountRules(fetchMock);
    renderDashboard(<LiveAsk channelId="1234" channelName="Beispielkanal" />, queryClient);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    await vi.waitFor(() => expect(queryClient.getQueryData(keys.status("1234"))).toBeDefined());
    const up = () => fireEvent.click(window.document.querySelector("#rules [data-rule-id='78'] [aria-label='Nach oben verschieben']") as HTMLButtonElement);
    const answer = (name: string) => act(async () => { fireEvent.click(within(window.document.body).getByRole("button", { name })); });
    up();
    await answer("Abbrechen");
    expect(reorders).toBe(0);
    up();
    await answer("Trotzdem speichern");
    await vi.waitFor(() => expect(reorders).toBe(1));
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
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="channel.chat.message"]') as unknown as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77'] strong")?.textContent).toBe("Chat variants"));
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-add-always]") as unknown as HTMLButtonElement);
    const kind = window.document.querySelector("[data-extra-kind]") as unknown as HTMLSelectElement;
    expect([...kind.options].map((item) => item.value)).toContain("chat_reply");
    fireEvent.change(kind, { target: { value: "chat_reply" } });
    const text = window.document.querySelector("[data-action-text]") as unknown as HTMLInputElement;
    fireEvent.change(text, { target: { value: "Willkommen im Chat" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.choices as Array<{ actions: unknown[] }>)[0]!.actions).toEqual([{ type: "alert", alert_id: 3 }]);
    expect(saved!.always_actions).toEqual([{ type: "chat_reply", mode: "fixed", text: "Willkommen im Chat" }]);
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
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as unknown as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]')?.getAttribute("aria-selected")).toBe("true"));
    fireEvent.click(window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-add-always]") as unknown as HTMLButtonElement);
    const action = window.document.querySelector("[data-always-actions] [data-extra-kind]") as unknown as HTMLSelectElement;
    expect([...action.options].map((item) => item.value)).not.toContain("topfi");
    expect((window.document.querySelector('[data-template-kind="Stammraider"]') as unknown as HTMLButtonElement).disabled).toBe(true);
    expect((window.document.querySelector('[data-template-kind="Erster Sub"]') as unknown as HTMLButtonElement).disabled).toBe(true);
    const follow = window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as unknown as HTMLButtonElement;
    fireEvent.click(follow);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]')?.getAttribute("aria-selected")).toBe("true"));
    expect((window.document.querySelector('[data-template-kind="Stammraider"]') as unknown as HTMLButtonElement).disabled).toBe(true);
    const sub = window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as unknown as HTMLButtonElement;
    fireEvent.click(sub);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]')?.getAttribute("aria-selected")).toBe("true"));
    expect((window.document.querySelector('[data-template-kind="Erster Sub"]') as unknown as HTMLButtonElement).disabled).toBe(false);
    expect((window.document.querySelector('[data-template-kind="Upgrade"]') as unknown as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-add-always]") as unknown as HTMLButtonElement);
    const alwaysSelect = window.document.querySelector("[data-always-actions] [data-extra-kind]") as unknown as HTMLSelectElement;
    expect([...alwaysSelect.options].map((item) => item.value)).not.toContain("topfi");
    const subAction = window.document.querySelector("[data-choice-actions] [aria-label='Aktion']") as unknown as HTMLSelectElement;
    expect([...subAction.options].map((item) => item.value)).toContain("topfi");
    fireEvent.change(subAction, { target: { value: "topfi" } });
    const fallbackAlert = within(window.document.querySelector("[data-choice-actions]")!)
      .getByRole("combobox", { name: "Ersatz-Alert" });
    expect(fallbackAlert).toBeVisible();
    expect([...fallbackAlert.querySelectorAll("option")].map((option) => option.textContent))
      .toContain("Ersatz: Alert 3");
    const afterBusy = window.document.querySelector('[data-choice-actions] [data-topfi-after-busy]') as unknown as HTMLSelectElement;
    expect(within(window.document.querySelector("[data-choice-actions]")!)
      .getByRole("combobox", { name: "Wenn Topfi belegt" })).toBe(afterBusy);
    expect([...afterBusy.options].map((option) => option.textContent)).toEqual(["Wenn belegt: Ersatz spielen", "Wenn belegt: später Topfi"]);
    expect(afterBusy).toHaveValue("fallback");
    fireEvent.change(afterBusy, { target: { value: "retopfi" } });
    const topfiHint = window.document.querySelector("[data-topfi-after-busy]")?.closest("[data-choice-row]")
      ?.querySelector(".satz-choice-hint");
    expect(topfiHint).toBeVisible();

    fireEvent.click(window.document.querySelector("[data-rule-template]") as unknown as HTMLButtonElement);
    const topfiTemplate = window.document.querySelector('[data-template-kind="Topfi teilweise"]') as unknown as HTMLButtonElement;
    expect(topfiTemplate).toBeEnabled();
    const templateMenu = window.document.querySelector("[data-rule-template-menu]") as HTMLElement;
    fireEvent.click(topfiTemplate);
    expect(templateMenu.hidden).toBe(true);
    expect([...window.document.querySelectorAll("[data-choice-weight]")].map((item) => (item as HTMLInputElement).value))
      .toEqual(["30", "70"]);
    expect(within(window.document.querySelector("[data-choice-actions]")!)
      .getByRole("combobox", { name: "Ersatz-Alert" })).toBeInTheDocument();
  });

  it.each([
    { name: "Bot-Schutz", eventType: "channel.raid" },
    { name: "Stammraider", eventType: "channel.raid" },
    { name: "Erster Sub", eventType: "alertwerk.sub" },
    { name: "Upgrade", eventType: "alertwerk.sub" },
    { name: "Topfi teilweise", eventType: "alertwerk.sub" }
  ] as const)("saves the $name template as a valid $eventType rule", async ({ name, eventType }) => {
    let submitted: Record<string, unknown> | undefined;
    let saved: Record<string, unknown> | undefined;
    let validationIssues: unknown;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        submitted = body;
        const issues = validateRule(body, body?.event_type as RuleEventType);
        if (issues.length > 0) {
          validationIssues = issues;
          return Response.json({ error: "validation_failed", fields: issues }, { status: 400 });
        }
        saved = { ...body, id: 8, record_id: "created-rule", position: 0, revision: 1,
          needs_remote: false, updated_at: 100, is_fallback: false };
        return Response.json(saved, { status: 201 });
      }
      return Response.json({ rules: saved ? [saved] : [] });
    });
    const window = await mountRules(fetchMock);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    await vi.waitFor(() => expect(window.document.querySelector('[data-action-alert] option[value="3"]')).not.toBeNull());
    await vi.waitFor(() => expect(window.document.querySelector(`[data-rule-tabs] [data-event="${eventType}"]`))
      .not.toBeNull());
    if (eventType !== "channel.raid") {
      fireEvent.click(window.document.querySelector(`[data-rule-tabs] [data-event="${eventType}"]`) as HTMLButtonElement);
      await vi.waitFor(() => expect(window.document.querySelector(`[data-rule-tabs] [data-event="${eventType}"]`)
        ?.getAttribute("aria-selected")).toBe("true"));
    }
    fireEvent.click(window.document.querySelector("[data-rule-template]") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector(`[data-template-kind="${name}"]`) as HTMLButtonElement);
    saveRules(window.document);

    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(saved, JSON.stringify(validationIssues)).toBeDefined();
    expect(submitted?.event_type).toBe(eventType);
    expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert");
    const alwaysActions = submitted?.always_actions as Array<{ type: string }>;
    const choices = submitted?.choices as Array<{ weight_pct: number; actions: Array<{ type: string }> }>;
    expect(alwaysActions.some((action) => action.type === "alert" || action.type === "topfi")).toBe(false);
    expect(choices.reduce((sum, choice) => sum + choice.weight_pct, 0)).toBe(choices.length === 0 ? 0 : 100);
    expect(choices.some((choice) => choice.actions.some((action) => action.type === "alert" || action.type === "topfi")))
      .toBe(name !== "Bot-Schutz");
  });

  it("shows the German subscription-upgrade conditions and their enum values", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]')
      ?.getAttribute("aria-selected")).toBe("true"));
    fireEvent.click(window.document.querySelector("[data-new-rule]") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("#add-condition") as HTMLButtonElement);

    const field = window.document.querySelector("#conditions [aria-label='Feld']") as unknown as HTMLSelectElement;
    const labels = [...field.options].map((option) => option.textContent);
    expect(labels).toEqual(expect.arrayContaining([
      "Art", "Monate dabei", "Monate am Stück", "Ist ein Upgrade", "Upgrade-Art", "Vorherige Stufe", "Monate im Voraus"
    ]));
    fireEvent.change(field, { target: { value: "ctx.sub_kind" } });
    const subKind = window.document.querySelector("#conditions [aria-label='Wert']") as unknown as HTMLSelectElement;
    expect([...subKind.options].map((option) => option.textContent)).toEqual(["neu", "verlängert"]);

    fireEvent.change(field, { target: { value: "ctx.upgrade_kind" } });
    let value = window.document.querySelector("#conditions [aria-label='Wert']") as unknown as HTMLSelectElement;
    expect([...value.options].map((option) => option.textContent)).toEqual([
      "Höhere Stufe", "Prime zu bezahlt", "Geschenk zu bezahlt"
    ]);
    fireEvent.change(field, { target: { value: "ctx.previous_tier" } });
    value = window.document.querySelector("#conditions [aria-label='Wert']") as unknown as HTMLSelectElement;
    expect([...value.options].map((option) => option.textContent)).toEqual(["Stufe 1", "Stufe 2", "Stufe 3"]);
    fireEvent.change(field, { target: { value: "ctx.duration_months" } });
    expect(window.document.querySelector("#conditions [aria-label='Wert']")).toHaveAttribute("type", "number");
  });

  it("adds the Upgrade template only for channel.subscribe", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect((window.document.querySelector('[data-template-kind="Upgrade"]') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]')
      ?.getAttribute("aria-selected")).toBe("true"));
    fireEvent.click(window.document.querySelector("[data-new-rule]") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-rule-template]") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector('[data-template-kind="Upgrade"]') as HTMLButtonElement);

    expect(window.document.querySelectorAll("#conditions [aria-label='Feld']")[0]).toHaveValue("ctx.sub_kind");
    expect(window.document.querySelectorAll("#conditions [aria-label='Wert']")[0]).toHaveValue("new");
    expect(window.document.querySelectorAll("#conditions [aria-label='Feld']")[1]).toHaveValue("ctx.upgrade");
    expect(window.document.querySelectorAll("#conditions [aria-label='Operator']")[1]).toHaveValue("eq");
    expect(window.document.querySelectorAll("#conditions [aria-label='Wert']")[1]).toHaveValue("true");
  });

  it("keeps a saved no-action variant empty when only the rule name changes", async () => {
    const noOpVariant = { ...roundTripRule, always_actions: [{ type: "ignore", count_as: null }],
      choices: [{ weight_pct: 100, actions: [] }] };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") {
        submitted = body;
        const issues = validateRule(body, "channel.raid");
        if (issues.length > 0) return Response.json({ issues }, { status: 400 });
        return Response.json({ ...noOpVariant, ...body, revision: 5 });
      }
      return Response.json({ rules: [noOpVariant] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "No-op retained" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.choices).toEqual([{ weight_pct: 100, actions: [] }]);
    expect(validateRule(submitted, "channel.raid")).toEqual([]);
  });

  it("retains a counted ignore action in its original always-executed scope", async () => {
    const countedIgnore = { ...roundTripRule, event_type: "alertwerk.sub", conditions: { v: 1, all: [] },
      always_actions: [{ type: "ignore", count_as: "sub_goal" }],
      choices: [{ weight_pct: 100, actions: [] }] };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") {
        submitted = body;
        const issues = validateRule(body, "alertwerk.sub");
        if (issues.length > 0) return Response.json({ issues }, { status: 400 });
        return Response.json({ ...countedIgnore, ...body, revision: 5 });
      }
      return Response.json({ rules: [countedIgnore] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "Zähler erhalten" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.always_actions).toEqual([{ type: "ignore", count_as: "sub_goal" }]);
    expect(submitted!.choices).toEqual([{ weight_pct: 100, actions: [] }]);
    expect(validateRule(submitted, "alertwerk.sub")).toEqual([]);
  });

  it.each([["alertwerk.sub", true], ["channel.raid", false]] as const)(
    "sends the gift flag for a new %s rule only where it exists", async (type, sends) => {
    let created: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "POST" && url.pathname.endsWith("/rules")) {
        created = body;
        return Response.json({ ...roundTripRule, ...body, id: 90, event_type: type, include_gifts: false, revision: 1 });
      }
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector(`[data-rule-tabs] [data-event="${type}"]`) as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector(`[data-rule-list-event="${type}"]`)).not.toBeNull());
    fireEvent.click(window.document.querySelector("[data-new-rule]") as HTMLButtonElement);
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "Neu" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(created).toBeDefined());
    if (sends) expect(created).toMatchObject({ include_gifts: false });
    else expect(created).not.toHaveProperty("include_gifts");
  });

  it("does not add an always playback action to a full variant during normalization", async () => {
    const fullVariant = { ...roundTripRule,
      always_actions: [{ type: "alert", alert_id: 3 }],
      choices: [{ weight_pct: 100, actions: Array.from({ length: 8 }, () =>
        ({ type: "counter", counter: "subs", delta: 1 })) }] };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") {
        submitted = body;
        const issues = validateRule(body, "channel.raid");
        if (issues.length > 0) return Response.json({ issues }, { status: 400 });
        return Response.json({ ...fullVariant, ...body, revision: 5 });
      }
      return Response.json({ rules: [fullVariant] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "Acht Aktionen" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.always_actions).toEqual([]);
    expect(submitted!.choices).toEqual([{ weight_pct: 100, actions: [
      ...fullVariant.choices[0]!.actions,
      { type: "alert", alert_id: 3 }
    ] }]);
    expect(validateRule(submitted, "channel.raid")).toEqual([]);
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
        requests.push({ method: "POST", body }); saveStarted(); return waitForAbortableGate(gate, init.signal);
      }
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    fireEvent.click(window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement);
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "One new rule" } });
    saveRules(window.document);
    await started;
    saveRules(window.document);
    fireEvent.change(name, { target: { value: "Edited while saving" } });
    expect(requests).toHaveLength(1);
    expect(name.value).toBe("Edited while saving");
    finishSave(Response.json({ id: 88, record_id: "created-88", event_type: "channel.raid", revision: 1,
      enabled: true, name: "One new rule", priority: 0, conditions: { v: 1, all: [] }, always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }], cooldown_s: 0,
      cooldown_scope: "rule", text_override: null, tts_user_text: null }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
  });

  it("adopts a created rule identity while preserving edits made during the save", async () => {
    let finishCreate!: (response: Response) => void;
    const createGate = new Promise<Response>((resolve) => { finishCreate = resolve; });
    let createdRule: typeof roundTripRule | undefined;
    let creates = 0;
    let updates = 0;
    let updateBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        creates++;
        if (creates === 1) return waitForAbortableGate(createGate, init.signal);
        createdRule = { ...roundTripRule, ...body, id: 89, record_id: "created-89", revision: 1 } as typeof roundTripRule;
        return Response.json(createdRule, { status: 201 });
      }
      if (url.pathname.endsWith("/rules/88") && init.method === "PUT") {
        updates++;
        updateBody = body;
        createdRule = { ...createdRule!, ...body, revision: 2 } as typeof roundTripRule;
        return Response.json(createdRule);
      }
      if (url.pathname.endsWith("/rules")) return Response.json({ rules: createdRule ? [createdRule] : [] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    fireEvent.click(window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement);
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "First name" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(creates).toBe(1));
    fireEvent.change(name, { target: { value: "Typed while save was pending" } });
    createdRule = { ...roundTripRule, id: 88, record_id: "created-88", name: "First name", revision: 1 };
    finishCreate(Response.json(createdRule, { status: 201 }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
    expect(name).toHaveValue("Typed while save was pending");
    expect(window.document.querySelector("[data-page-save]")).toBeEnabled();

    saveRules(window.document);

    await vi.waitFor(() => expect(creates + updates).toBe(2));
    expect(creates).toBe(1);
    expect(updates).toBe(1);
    expect(updateBody?.name).toBe("Typed while save was pending");
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith("/rules/88") && init?.method === "PUT")).toBe(true);
  });

  it("keeps a newly created rule clean when no edits occur during save", async () => {
    let savedRule: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        savedRule = { ...body, id: 90, record_id: "created-90", revision: 1, updated_at: Date.UTC(2024, 0, 1) };
        return Response.json(savedRule, { status: 201 });
      }
      if (url.pathname.endsWith("/rules/90") && init.method === "PUT") {
        savedRule = { ...savedRule, ...body, revision: 2 };
        return Response.json(savedRule);
      }
      return Response.json({ rules: savedRule ? [savedRule] : [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    fireEvent.click(window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement);
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "Clean created rule" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));

    expect(window.document.querySelector("#rule-form")?.getAttribute("data-dirty")).toBe("false");
    expect((window.document.querySelector("[data-page-save]") as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ["a high priority", { priority: 1 }, true],
    ["a changed viewer text setting", { tts_user_text: false }, true],
    ["an own text", { text_override: "Own text" }, true],
    ["an imported empty own text", { text_override: "" }, true],
    ["only default values", {}, false]
  ] as const)("marks the closed advanced toggle for %s", async (_label, change, marked) => {
    const rule = { ...roundTripRule, text_override: null, ...change };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [rule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const toggle = window.document.querySelector("[data-advanced-toggle]") as unknown as HTMLButtonElement;
    const name = marked ? "Erweitert (Einstellungen angepasst)" : "Erweitert";
    const dot = () => toggle.querySelector("[data-advanced-changed]");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe(name);
    expect(dot() !== null).toBe(marked);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Erweitert");
    expect(dot()).toBeNull();
  });

  it("restores the saved rule through the explicit discard action", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Unsaved rename" } });
    discardRules(window.document);
    expect(name.value).toBe(roundTripRule.name);
    expect(window.document.querySelector("#rule-form")?.getAttribute("data-dirty")).toBe("false");
  });

  // Schalten verwirft seit #205 nichts mehr: Der Entwurf bleibt neben dem neuen Schaltstand stehen.
  it("keeps the edited draft and prevents duplicate toggle requests while pending", async () => {
    let releaseToggle!: (response: Response) => void;
    const pendingToggle = new Promise<Response>((resolve) => { releaseToggle = resolve; });
    let toggleRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT" && url.pathname.endsWith("/rules/77")) {
        toggleRequests++;
        return waitForAbortableGate(pendingToggle, init.signal);
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    Object.defineProperty(window, "confirm", { value: vi.fn(() => true), configurable: true });
    const name = window.document.querySelector("#name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Unsaved name" } });
    const toggle = window.document.querySelector("#rules [role='switch']") as unknown as HTMLButtonElement;
    fireEvent.click(toggle);
    await vi.waitFor(() => expect(toggleRequests).toBe(1));
    expect(name.value).toBe("Unsaved name");
    expect(window.document.querySelector("#rule-form")?.getAttribute("data-dirty")).toBe("true");
    fireEvent.click(toggle);
    expect(toggleRequests).toBe(1);
    releaseToggle(Response.json({ ok: true }));
  });

  it("moves stale always playback into variants before toggling a rule", async () => {
    const staleRule = { ...roundTripRule, event_type: "alertwerk.sub", conditions: { v: 1, all: [] },
      always_actions: [{ type: "topfi", fallback_alert_id: 3, after_busy: "fallback" }],
      choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }] };
    let toggled: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") {
        toggled = body;
        const issues = validateRule(body, "alertwerk.sub");
        if (issues.length > 0) return Response.json({ issues }, { status: 400 });
        return Response.json({ ...staleRule, ...body, revision: 5 });
      }
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub" ? [staleRule] : [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [role='switch']") as HTMLButtonElement);
    await vi.waitFor(() => expect(toggled).toBeDefined());
    expect(toggled!.always_actions).toEqual([]);
    expect(toggled!.choices).toEqual([{ weight_pct: 100, actions: [
      { type: "ignore", count_as: null }, { type: "topfi", fallback_alert_id: 3, after_busy: "fallback" }
    ] }]);
    expect(validateRule(toggled, "alertwerk.sub")).toEqual([]);
  });

  it("disables real-action tests while any rule edit is unsaved", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [{ ...roundTripRule, always_actions: [{ type: "counter", counter: "deaths", delta: 1 }] }] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-add-always]") as unknown as HTMLButtonElement);
    testSetting("[data-run-actions]")!.checked = true;
    expect((window.document.querySelector("[data-rule-test-send]") as unknown as HTMLButtonElement).disabled).toBe(true);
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
    expect(testSetting("[data-run-actions]")).toBeNull();
    Object.defineProperty(window, "confirm", { value: vi.fn(() => true), configurable: true });
    expect(rangeSend.disabled).toBe(false);
    fireEvent.click(rangeSend);
    await vi.waitFor(() => expect(requests.some((request) => request.path.endsWith("/test"))).toBe(true));
    expect((requests.find((request) => request.path.endsWith("/test"))?.body?.fields as { viewers: number }).viewers)
      .toBeGreaterThanOrEqual(5);
    expect((requests.find((request) => request.path.endsWith("/test"))?.body?.fields as { viewers: number }).viewers)
      .toBeLessThanOrEqual(6);
    expect(Number.isInteger((requests.find((request) => request.path.endsWith("/test"))?.body?.fields as { viewers: number }).viewers)).toBe(true);

    cleanup();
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
    expect(testSetting("[data-run-actions]")).toBeNull();
    expect(zeroSend.disabled).toBe(false);
    fireEvent.click(zeroSend);
    await vi.waitFor(() => expect(zeroRequests).toHaveLength(1));
    expect((zeroRequests[0]!.fields as { viewers: number }).viewers).toBe(0);
  });

  it("uses supported enum values for neq and nin subscription test fixtures", async () => {
    const enumRules = [
      { ...roundTripRule, event_type: "alertwerk.sub", enabled: true, name: "Different tier", conditions: { v: 1, all: [
        { field: "twitch.tier", op: "neq", value: "1000" }
      ] } },
      { ...roundTripRule, id: 78, record_id: "rule-record-78", event_type: "alertwerk.sub", enabled: true,
        name: "Tier outside list", conditions: { v: 1, all: [
          { field: "twitch.tier", op: "nin", value: ["1000", "2000"] }
        ] } }
    ];
    const submissions: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/test")) {
        submissions.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Response.json({ ok: true });
      }
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub" ? enumRules : [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));

    for (const [index, ruleId] of [77, 78].entries()) {
      fireEvent.click(window.document.querySelector(`#rules [data-rule-id='${ruleId}'] .rule-info`) as HTMLButtonElement);
      const send = window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement;
      await vi.waitFor(() => expect(send.disabled).toBe(false));
      fireEvent.click(send);
      await vi.waitFor(() => expect(submissions).toHaveLength(index + 1));
    }

    expect(submissions.map((submission) => (submission.fields as { tier: string }).tier)).toEqual(["2000", "3000"]);
  });

  it("sends synthetic upgrade fields when testing a saved subscription rule", async () => {
    const primeRule = { ...roundTripRule, event_type: "alertwerk.sub", enabled: true,
      conditions: { v: 1, all: [
        { field: "ctx.upgrade_kind", op: "eq", value: "prime" },
        { field: "ctx.previous_tier", op: "eq", value: "1000" }
      ] } };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/test")) { submitted = body; return Response.json({ ok: true }); }
      return Response.json({ rules: [primeRule] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]')
      ?.getAttribute("aria-selected")).toBe("true"));
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const send = window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.type).toBe("channel.subscribe");
    expect(submitted!.fields).toMatchObject({ "ctx.sub_kind": "new", "ctx.sub_months": 1,
      "ctx.upgrade": true, "ctx.upgrade_kind": "prime",
      "ctx.previous_tier": "1000", "ctx.duration_months": 1 });
  });

  it("sends consistent fields when testing a non-upgrade subscription rule", async () => {
    const nonUpgradeRule = { ...roundTripRule, event_type: "alertwerk.sub", enabled: true,
      conditions: { v: 1, all: [{ field: "ctx.upgrade", op: "eq", value: false }] } };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/test")) { submitted = body; return Response.json({ ok: true }); }
      return Response.json({ rules: [nonUpgradeRule] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]')
      ?.getAttribute("aria-selected")).toBe("true"));
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const send = window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.fields).toMatchObject({ "ctx.upgrade": false, "ctx.upgrade_kind": "none",
      "ctx.previous_tier": null, "ctx.duration_months": 1 });
  });

  it("tests renewal month conditions with the underlying resub event fields", async () => {
    const renewalRule = { ...roundTripRule, event_type: "alertwerk.sub", enabled: true,
      conditions: { v: 1, all: [
        { field: "ctx.sub_kind", op: "eq", value: "renewal" },
        { field: "ctx.sub_months", op: "gte", value: 5 },
        { field: "ctx.sub_streak_months", op: "gte", value: 3 }
      ] } };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/test")) { submitted = body; return Response.json({ ok: true }); }
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub" ? [renewalRule] : [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const send = window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.type).toBe("channel.subscription.message");
    expect(submitted!.fields).toMatchObject({ "ctx.sub_kind": "renewal", cumulative_months: 5, streak_months: 3 });
  });

  it("generates and sends a renewal fixture for a month-only Sub rule", async () => {
    const renewalRule = { ...roundTripRule, event_type: "alertwerk.sub", enabled: true,
      conditions: { v: 1, all: [{ field: "ctx.sub_months", op: "gte", value: 5 }] } };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/test")) { submitted = body; return Response.json({ ok: true }); }
      return Response.json({ rules: [renewalRule] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const send = window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.type).toBe("channel.subscription.message");
    expect(submitted!.fields).toMatchObject({ "ctx.sub_kind": "renewal", "ctx.sub_months": 5,
      cumulative_months: 5 });
  });

  it("keeps an explicit cumulative-month fixture value for a renewal rule", async () => {
    const renewalRule = { ...roundTripRule, event_type: "alertwerk.sub", enabled: true,
      conditions: { v: 1, all: [
        { field: "ctx.sub_kind", op: "eq", value: "renewal" },
        { field: "twitch.cumulative_months", op: "gte", value: 12 }
      ] } };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/test")) { submitted = body; return Response.json({ ok: true }); }
      return Response.json({ rules: [renewalRule] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const send = window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.type).toBe("channel.subscription.message");
    expect(submitted!.fields).toMatchObject({ cumulative_months: 12 });
  });

  it("generates a renewal fixture for a streak-only Sub rule", async () => {
    const renewalRule = { ...roundTripRule, event_type: "alertwerk.sub", enabled: true,
      conditions: { v: 1, all: [{ field: "ctx.sub_streak_months", op: "gte", value: 3 }] } };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/test")) { submitted = body; return Response.json({ ok: true }); }
      return Response.json({ rules: [renewalRule] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const send = window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.type).toBe("channel.subscription.message");
    expect(submitted!.fields).toMatchObject({ "ctx.sub_kind": "renewal", streak_months: 3 });
  });

  it("chooses a renewal value accepted by broad Sub kind conditions", async () => {
    const renewalRule = { ...roundTripRule, event_type: "alertwerk.sub", enabled: true,
      conditions: { v: 1, all: [
        { field: "ctx.sub_streak_months", op: "gte", value: 3 },
        { field: "ctx.sub_kind", op: "in", value: ["new", "renewal"] }
      ] } };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/test")) { submitted = body; return Response.json({ ok: true }); }
      return Response.json({ rules: [renewalRule] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const send = window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.type).toBe("channel.subscription.message");
    expect(submitted!.fields).toMatchObject({ "ctx.sub_kind": "renewal", streak_months: 3 });
  });

  it("keeps counter amount mode visible and preserves it when another counter field changes", async () => {
    const counterRule = { ...roundTripRule, always_actions: [{ type: "counter", counter: "old-bits", delta: "{amount}" }], choices: [] };
    let submitted: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [{
        name: "bits", label: "Bits total", value: 0, goal: null
      }] });
      if (init.method === "PUT") { submitted = body; return Response.json({ ...counterRule, ...body, revision: 5 }); }
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const delta = window.document.querySelector("[data-action-delta]") as unknown as HTMLSelectElement;
    expect(delta.value).toBe("amount");
    expect([...delta.options].map((option) => option.textContent)).toContain("um die Menge des Events");
    const name = window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement;
    expect([...name.options].map((option) => option.textContent)).toContain("Bits total");
    fireEvent.change(name, { target: { value: "bits" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect((submitted!.always_actions as Array<Record<string, unknown>>)[0]).toEqual({
      type: "counter", counter: "bits", delta: "{amount}"
    });
  });

  it("explains when a saved rule refers to a deleted counter", async () => {
    const counterRule = { ...roundTripRule,
      always_actions: [{ type: "counter", counter: "deleted-counter", delta: 1 }], choices: [] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") return Response.json({ error: "validation_failed", fields: [
        { field: "always_actions[0].counter", code: "counter_deleted" }
      ] }, { status: 400 });
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as unknown as HTMLButtonElement);
    const counter = window.document.querySelector("[data-action-counter]") as unknown as HTMLInputElement;
    fireEvent.change(counter, { target: { value: "deleted-counter" } });
    fireEvent.change(window.document.getElementById("name") as unknown as HTMLInputElement,
      { target: { value: "Updated rule" } });
    saveRules(window.document);

    await vi.waitFor(() => expect(window.document.querySelector("[data-toast]")?.textContent)
      .toContain("Diese Regel verweist auf einen gelöschten Zähler. Wähle einen bestehenden Zähler oder entferne die Aktion."));
  });

  it("clears rule-check results and ignores a late response after selecting another rule", async () => {
    let finishPreview!: (response: Response) => void;
    const previewGate = new Promise<Response>((resolve) => { finishPreview = resolve; });
    const secondRule = { ...roundTripRule, id: 78, name: "Second rule", revision: 1 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/77/preview")) return waitForAbortableGate(previewGate, init.signal);
      if (url.pathname.endsWith("/78/preview")) return Response.json({ matched: true,
        conditions: [{ field: "twitch.viewers", matched: true }], text: "Second rule result" });
      return Response.json({ rules: [roundTripRule, secondRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/77/preview"))).toBe(true));
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='78'] .rule-info") as unknown as HTMLButtonElement);
    expect(ruleAnswer()).toBe("wird geprüft …");
    finishPreview(Response.json({ matched: false, conditions: [{ field: "twitch.viewers", matched: false }], text: "Old rule result" }));
    await act(async () => { await Promise.resolve(); });
    expect(ruleAnswer()).toBe("wird geprüft …");
    expect(await ruleAnswered()).toBe("ist aus, würde sonst greifen");
    await openRuleCheck();
    expect(window.document.querySelector("[data-rule-text]")).toHaveTextContent("Second rule result");
  });

  // Geprüft wird auch ein Entwurf, ohne vorher Speichern zu verlangen.
  it("checks the draft and names it while the draft is dirty", async () => {
    let previews = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/preview")) { previews++; return Response.json({ matched: true, conditions: [], text: "Preview" }); }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    await openRuleCheck();
    expect(window.document.querySelector("[data-rule-results]")).toHaveTextContent("Geprüft: gespeicherte Regel");
    // Einmal von selbst, einmal beim Aufklappen.
    expect(previews).toBe(2);
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Unsaved draft" } });
    await vi.waitFor(() => expect(previews).toBe(3));
    await ruleAnswered();
    expect(window.document.querySelector("[data-rule-results]")).toHaveTextContent("Geprüft: ungespeicherter Entwurf");
  });

  it("keeps valid fixture fields for list membership and timestamp range checks", async () => {
    const followRule = { ...roundTripRule, event_type: "channel.follow", enabled: true,
      conditions: { v: 1, all: [
        { field: "twitch.user_id", op: "in_list", value: { list_id: 2 } },
        { field: "twitch.followed_at", op: "between", value: [
          "2025-01-01T00:00:00.000Z", "2025-12-31T23:59:59.000Z"
        ] }
      ] } };
    let previewFields: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/77/preview")) {
        previewFields = (JSON.parse(String(init.body)) as { fields: Record<string, unknown> }).fields;
        return Response.json({ matched: true, conditions: [], text: "Fixture accepted" });
      }
      return Response.json({ rules: url.searchParams.get("event_type") === "channel.follow" ? [followRule] : [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    await vi.waitFor(() => expect(previewFields).toBeDefined());
    expect(previewFields).not.toHaveProperty("user_id");
    expect(previewFields).not.toHaveProperty("followed_at");
  });

  it("shows the Topfi fallback preview and explains that the matching rule delegates", async () => {
    const topfiRule = { ...roundTripRule, event_type: "alertwerk.sub",
      always_actions: [{ type: "ignore", count_as: null }], choices: [{ weight_pct: 100, actions: [
        { type: "topfi", fallback_alert_id: 3, after_busy: "fallback" }
      ] }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Fallback" }] });
      if (url.pathname.endsWith("/rules/counts")) return Response.json({ counts: {} });
      if (url.pathname.endsWith("/77/preview")) return Response.json({ matched: true, conditions: [],
        text: "ALERT: Fixture Viewer", delegated_to_topfi: true });
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub" ? [topfiRule] : [] });
    });
    const window = mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]')?.getAttribute("aria-selected")).toBe("true"));
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());

    await openRuleCheck();
    expect(window.document.querySelector("[data-rule-verdict]")).toHaveTextContent("Die Aktion geht an Topfi.");
    expect(window.document.querySelector("[data-rule-text]")).toHaveTextContent("Text im Ersatz-Alert: „ALERT: Fixture Viewer“");
    expect(window.document.querySelector("[data-sidebar-caption]")).toHaveTextContent("Topfi spielt diesen Alert.");
  });

  it("reconciles saved rule order, active counts, and tile references from the server", async () => {
    const fallback = { ...roundTripRule, id: 99, name: "Sonst", is_fallback: true, position: 99,
      conditions: { v: 1, all: [] }, choices: [] };
    let created: Record<string, unknown> | undefined;
    let alertReads = 0;
    let savedList = [fallback];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) {
        alertReads += 1;
        return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      }
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        created = { ...body, id: 88, record_id: "created-88", revision: 1, position: 0, is_fallback: false };
        savedList = [created as typeof fallback, fallback];
        return Response.json(created, { status: 201 });
      }
      if (url.pathname.endsWith("/rules/counts")) {
        return Response.json({ counts: { "channel.raid": savedList.filter((rule) => rule.enabled && !rule.is_fallback).length } });
      }
      if (url.pathname.endsWith("/rules")) return Response.json({ rules: savedList });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='99']")).not.toBeNull());
    const initialAlertReads = alertReads;
    fireEvent.click(window.document.querySelector("[data-new-rule]") as unknown as HTMLButtonElement);
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Before fallback" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='88']")).not.toBeNull());
    const ids = [...window.document.querySelectorAll("#rules [data-rule-id]")].map((row) => row.getAttribute("data-rule-id"));
    expect(ids).toEqual(["88", "99"]);
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.raid"] .mono')?.textContent).toBe("1"));
    await vi.waitFor(() => expect(alertReads).toBeGreaterThan(initialAlertReads));
    expect(created).toBeDefined();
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
        return puts === 1 ? waitForAbortableGate(firstSave, init.signal) : Response.json({ ...secondRule, revision: 2 });
      }
      return Response.json({ rules: [roundTripRule, secondRule] });
    });
    const window = await mountRules(fetchMock);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    const name = window.document.getElementById("name") as unknown as HTMLInputElement;
    fireEvent.change(name, { target: { value: "First edited" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(puts).toBe(1));
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='78'] .rule-info") as unknown as HTMLButtonElement);
    fireEvent.change(name, { target: { value: "Second edited" } });
    saveRules(window.document);
    const attemptedPuts = puts;
    finishFirstSave(Response.json({ ...roundTripRule, name: "First edited", revision: 5 }));
    expect(attemptedPuts).toBe(1);
  });

  it("ignores a stale rules GET that resolves after a successful write", async () => {
    let staleReadCount = 0;
    let releaseStaleRead!: (response: Response) => void;
    const staleRead = new Promise<Response>((resolve) => { releaseStaleRead = resolve; });
    let currentRules = [roundTripRule];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "DELETE") {
        currentRules = [];
        return new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith("/rules") && url.searchParams.get("event_type") === "channel.raid") {
        staleReadCount += 1;
        if (staleReadCount === 2) return waitForAbortableGate(staleRead, init.signal);
        return Response.json({ rules: currentRules });
      }
      return Response.json({ rules: [] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    act(() => { void queryClient.invalidateQueries({ queryKey: keys.rules("1234", "channel.raid") }); });
    await vi.waitFor(() => expect(staleReadCount).toBe(2));
    Object.defineProperty(window, "confirm", { value: vi.fn(() => true), configurable: true });
    fireEvent.click(window.document.querySelector("#rules [aria-label='Regel löschen']") as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).toBeNull());
    releaseStaleRead(Response.json({ rules: [roundTripRule] }));
    await vi.waitFor(() => expect(queryClient.getQueryData<{ rules: typeof roundTripRule[] }>(
      keys.rules("1234", "channel.raid"))?.rules).toEqual([]));
    expect(window.document.querySelector("#rules [data-rule-id='77']")).toBeNull();
  });

  it("only advances a reordered draft revision when its submitted revision matches", async () => {
    const second = { ...roundTripRule, id: 78, record_id: "rule-record-78", name: "Second", revision: 1 };
    const refreshed = { ...roundTripRule, name: "Changed elsewhere", revision: 8 };
    let listReads = 0;
    let reorderBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/reorder")) {
        reorderBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ rules: [{ ...second, position: 0, revision: 2 }, { ...refreshed, position: 1, revision: 9 }] });
      }
      if (url.pathname.endsWith("/rules") && url.searchParams.get("event_type") === "channel.raid") {
        listReads += 1;
        return Response.json({ rules: listReads === 1 ? [roundTripRule, second] : [refreshed, second] });
      }
      return Response.json({ rules: [] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const name = window.document.getElementById("name") as HTMLInputElement;
    fireEvent.change(name, { target: { value: "My unsaved name" } });
    await act(async () => { await queryClient.invalidateQueries({ queryKey: keys.rules("1234", "channel.raid") }); });
    await vi.waitFor(() => expect(queryClient.getQueryData<{ rules: typeof roundTripRule[] }>(
      keys.rules("1234", "channel.raid"))?.rules[0]?.revision).toBe(8));
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='78'] [aria-label='Nach oben verschieben']") as HTMLButtonElement);
    await vi.waitFor(() => expect(reorderBody).toBeDefined());
    await vi.waitFor(() => expect((window.document.getElementById("revision") as HTMLInputElement).value).toBe("4"));
    expect((reorderBody!.expected_revisions as Record<string, number>)["77"]).toBe(8);
    expect(name.value).toBe("My unsaved name");
  });

  it("reconciles a saved rule list with the server's complete order", async () => {
    const fallback = { ...roundTripRule, id: 99, name: "Sonst", is_fallback: true, position: 99,
      conditions: { v: 1, all: [] }, choices: [] };
    const first = { ...roundTripRule, id: 70, name: "A", position: 0 };
    const external = { ...roundTripRule, id: 71, name: "B", position: 1 };
    let saved: Record<string, unknown> | undefined;
    let list = [first, fallback];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        saved = { ...body, id: 88, record_id: "created-88", revision: 1, position: 2, is_fallback: false };
        list = [first, external, saved as typeof first, fallback];
        return Response.json(saved, { status: 201 });
      }
      if (url.pathname.endsWith("/rules")) return Response.json({ rules: list });
      return Response.json({ rules: [] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='99']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("[data-new-rule]") as HTMLButtonElement);
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "C" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(4));
    expect([...window.document.querySelectorAll("#rules [data-rule-id]")].map((row) => row.getAttribute("data-rule-id")))
      .toEqual(["70", "71", "88", "99"]);
    expect(saved).toBeDefined();
  });

  it("loads the selected rules list while aggregate counts are still pending", async () => {
    let releaseCounts!: (response: Response) => void;
    const countsGate = new Promise<Response>((resolve) => { releaseCounts = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/rules/counts")) return waitForAbortableGate(countsGate, init.signal);
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [] });
      return Response.json({ rules: [roundTripRule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/rules/counts"))).toBe(true);
    expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.raid"] .mono')?.textContent).not.toBe("0");
    releaseCounts(Response.json({ counts: { "channel.raid": 1 } }));
    await vi.waitFor(() => expect(window.document.querySelector('[data-rule-tabs] [data-event="channel.raid"] .mono')?.textContent).toBe("1"));
  });

  it("refreshes the current clean selection after its list is refetched", async () => {
    const second = { ...roundTripRule, id: 78, record_id: "rule-record-78", name: "Second", revision: 2 };
    const refreshed = { ...second, name: "Second refreshed", revision: 7 };
    let listReads = 0;
    let releaseRefresh!: (response: Response) => void;
    const refreshGate = new Promise<Response>((resolve) => { releaseRefresh = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && url.searchParams.get("event_type") === "channel.raid") {
        listReads += 1;
        return listReads === 1 ? Response.json({ rules: [roundTripRule, second] }) : waitForAbortableGate(refreshGate, init.signal);
      }
      return Response.json({ rules: [] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(2));
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='78'] .rule-info") as HTMLButtonElement);
    act(() => { void queryClient.invalidateQueries({ queryKey: keys.rules("1234", "channel.raid") }); });
    await vi.waitFor(() => expect(listReads).toBe(2));
    releaseRefresh(Response.json({ rules: [roundTripRule, refreshed] }));
    await vi.waitFor(() => expect((window.document.getElementById("name") as HTMLInputElement).value).toBe("Second refreshed"));
    expect((window.document.getElementById("revision") as HTMLInputElement).value).toBe("7");
  });

  it("keeps live rule tests disabled until the selected cached rule is confirmed", async () => {
    let releaseRefresh!: (response: Response) => void;
    const refreshGate = new Promise<Response>((resolve) => { releaseRefresh = resolve; });
    let listReads = 0;
    const { testClient } = await import("./test-utils");
    const client = testClient();
    client.setQueryData(keys.rules("1234", "channel.raid"), { rules: [roundTripRule] });
    client.setQueryData(keys.ruleCounts("1234"), { counts: { "channel.raid": 1 } });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (url.pathname.endsWith("/rules") && url.searchParams.get("event_type") === "channel.raid") {
        listReads += 1;
        return listReads === 1 ? waitForAbortableGate(refreshGate, init.signal) : Response.json({ rules: [roundTripRule] });
      }
      return Response.json({ rules: [] });
    });
    const window = mountRules(fetchMock, client);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    expect((window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement).disabled).toBe(true);
    releaseRefresh(Response.json({ rules: [roundTripRule] }));
    await vi.waitFor(() => expect((window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement).disabled).toBe(false));
  });

  it("updates an off-tab rule cache and invalidates alert tiles after a write", async () => {
    const { QueryClient } = await import("@tanstack/react-query");
    let releaseToggle!: (response: Response) => void;
    const toggleGate = new Promise<Response>((resolve) => { releaseToggle = resolve; });
    let alertReads = 0;
    let currentRule = roundTripRule;
    const followRule = { ...roundTripRule, event_type: "channel.follow", name: "Follow row" };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) {
        alertReads += 1;
        return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      }
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        currentRule = { ...currentRule, ...body, enabled: true, revision: 5 } as typeof roundTripRule;
        return waitForAbortableGate(toggleGate, init.signal);
      }
      if (url.pathname.endsWith("/rules") && url.searchParams.get("event_type") === "channel.raid") {
        return Response.json({ rules: [currentRule] });
      }
      if (url.pathname.endsWith("/rules") && url.searchParams.get("event_type") === "channel.follow") {
        return Response.json({ rules: [followRule] });
      }
      return Response.json({ rules: [] });
    });
    const client = new QueryClient({ defaultOptions: {
      queries: { retry: false, gcTime: 60_000 }, mutations: { retry: false }
    } });
    const window = mountRules(fetchMock, client);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    const initialAlertReads = alertReads;
    fireEvent.click(window.document.querySelector("#rules [role='switch']") as HTMLButtonElement);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="channel.follow"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).toBeNull());
    releaseToggle(Response.json(currentRule));
    await vi.waitFor(() => expect(queryClient.getQueryData<{ rules: typeof roundTripRule[] }>(
      keys.rules("1234", "channel.raid"))?.rules[0]?.revision).toBe(5));
    await vi.waitFor(() => expect(alertReads).toBeGreaterThan(initialAlertReads));
    expect(queryClient.getQueryData<{ rules: typeof roundTripRule[] }>(keys.rules("1234", "channel.raid"))?.rules[0]?.enabled)
      .toBe(true);
  });

  it("disables rule tests while a request for that rule is pending", async () => {
    let finishTest!: (response: Response) => void;
    const testGate = new Promise<Response>((resolve) => { finishTest = resolve; });
    let testRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (url.pathname.endsWith("/test")) { testRequests += 1; return waitForAbortableGate(testGate, init.signal); }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = mountRules(fetchMock);
    const button = window.document.querySelector<HTMLButtonElement>("[data-rule-test-send]")!;
    await vi.waitFor(() => expect(button.disabled).toBe(false));

    fireEvent.click(button);
    await vi.waitFor(() => expect(testRequests).toBe(1));
    await vi.waitFor(() => expect(button.disabled).toBe(true));
    fireEvent.click(button);
    expect(testRequests).toBe(1);
    finishTest(Response.json({}));
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });

  it("keeps a dirty rule aside for a template and asks before replacing the new draft", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [roundTripRule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "Unsaved draft" } });
    expect(window.document.querySelector("#rule-form")?.getAttribute("data-dirty")).toBe("true");
    fireEvent.click(window.document.querySelector("[data-rule-template]") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector('[data-template-kind="Bot-Schutz"]') as HTMLButtonElement);

    const name = () => (window.document.getElementById("name") as HTMLInputElement).value;
    expect(confirm).not.toHaveBeenCalled();
    expect(name()).toBe("Bot-Schutz");
    expect(window.document.querySelector("#rules [data-rule-id='77'] .draft-mark")).not.toBeNull();
    fireEvent.click(window.document.querySelector("[data-rule-template]") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector('[data-template-kind="Stammraider"]') as HTMLButtonElement);
    expect(confirm).toHaveBeenCalledWith("Den offenen Entwurf der neuen Regel ersetzen?");
    expect(name()).toBe("Bot-Schutz");
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    expect(name()).toBe("Unsaved draft");
  });

  it("toggles without asking about the unsaved draft", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async (input) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.change(window.document.querySelector("#name") as HTMLInputElement, { target: { value: "Ungesichert" } });
    fireEvent.click(window.document.querySelector("#rules [role='switch']") as HTMLButtonElement);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    expect(confirm).not.toHaveBeenCalled();
    expect((window.document.querySelector("#name") as HTMLInputElement).value).toBe("Ungesichert");
  });

  describe("switching away from a new rule", () => {
    function mountWithRule(confirm: ReturnType<typeof vi.fn>) {
      vi.stubGlobal("confirm", confirm);
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "https://alertwerk.test");
        if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
        return Response.json({ rules: [roundTripRule] });
      });
      return mountRules(fetchMock);
    }
    const nameInput = (window: Window) => window.document.getElementById("name") as HTMLInputElement;
    const ruleInfo = (window: Window) => window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement;

    it("keeps the new draft without asking and brings it back", async () => {
      const confirm = vi.fn(() => false);
      const window = mountWithRule(confirm);
      await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
      fireEvent.click(window.document.querySelector("[data-new-rule]") as HTMLButtonElement);
      fireEvent.change(nameInput(window), { target: { value: "Neuer Entwurf" } });
      fireEvent.click(ruleInfo(window));
      expect(nameInput(window).value).toBe("Round trip");
      expect(window.document.querySelector("#rules [data-draft]")?.textContent).toContain("Neuer Entwurf");

      fireEvent.click(window.document.querySelector("#rules [data-draft] .rule-info") as HTMLButtonElement);
      expect(nameInput(window).value).toBe("Neuer Entwurf");
      expect(window.document.querySelector("#rule-form")?.getAttribute("data-dirty")).toBe("true");
      expect((window.document.querySelector("#rule-id") as HTMLInputElement).value).toBe("");
      expect(confirm).not.toHaveBeenCalled();
    });
  });

  it("keeps numeric list condition text intact until it is saved", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector(".condition select[aria-label='Operator']") as unknown as Element,
      { target: { value: "between" } });
    const from = window.document.querySelector<HTMLInputElement>(".condition input[aria-label='Von']")!;
    const to = window.document.querySelector<HTMLInputElement>(".condition input[aria-label='Bis']")!;
    fireEvent.change(from, { target: { value: "10" } });
    fireEvent.change(to, { target: { value: "20" } });
    expect(from.value).toBe("10");
    expect(to.value).toBe("20");
    fireEvent.click(window.document.querySelector("[data-page-save]") as HTMLButtonElement);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.conditions as { all: Array<{ value: unknown }> }).all[0]?.value).toEqual([10, 20]);
  });

  it("preserves typed numeric bounds when changing a list operator to between", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector(".condition select[aria-label='Operator']") as unknown as Element,
      { target: { value: "in" } });
    const value = window.document.querySelector<HTMLInputElement>(".condition input[aria-label='Wert']")!;
    fireEvent.change(value, { target: { value: "10,20" } });
    fireEvent.change(window.document.querySelector(".condition select[aria-label='Operator']") as unknown as Element,
      { target: { value: "between" } });

    expect(window.document.querySelector<HTMLInputElement>(".condition input[aria-label='Von']")?.value).toBe("10");
    expect(window.document.querySelector<HTMLInputElement>(".condition input[aria-label='Bis']")?.value).toBe("20");
    fireEvent.click(window.document.querySelector("[data-page-save]") as HTMLButtonElement);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.conditions as { all: Array<{ value: unknown }> }).all[0]?.value).toEqual([10, 20]);
  });

  it("normalizes a scalar value when switching to a list condition operator", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector(".condition select[aria-label='Operator']") as unknown as Element,
      { target: { value: "in" } });
    saveRules(window.document);

    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.conditions as { all: Array<{ op: string; value: unknown }> }).all[0])
      .toMatchObject({ op: "in", value: [5] });
  });

  it("keeps numeric and text membership input raw until save", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const conditions = window.document.querySelectorAll<HTMLElement>("#conditions .condition");
    const numericOperator = conditions[0]!.querySelector("[aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(numericOperator, { target: { value: "in" } });
    const numericValue = conditions[0]!.querySelector("[aria-label='Wert']") as HTMLInputElement;
    expect(numericValue.type).toBe("text");
    fireEvent.change(numericValue, { target: { value: "10, 20," } });
    expect(numericValue.value).toBe("10, 20,");
    fireEvent.change(numericValue, { target: { value: "10, 20" } });

    const textOperator = conditions[1]!.querySelector("[aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(textOperator, { target: { value: "in" } });
    const textValue = conditions[1]!.querySelector("[aria-label='Wert']") as HTMLInputElement;
    fireEvent.change(textValue, { target: { value: "alice, " } });
    expect(textValue.value).toBe("alice, ");
    fireEvent.change(textValue, { target: { value: "alice, bob" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    const savedConditions = (saved!.conditions as { all: Array<{ value: unknown }> }).all;
    expect(savedConditions[0]?.value).toEqual([10, 20]);
    expect(savedConditions[1]?.value).toEqual(["alice", "bob"]);
  });

  it("retains multiple enum membership values in a text list", async () => {
    const enumRule = { ...roundTripRule, event_type: "alertwerk.sub", conditions: { v: 1, all: [
      { field: "twitch.tier", op: "eq", value: "1000" }
    ] } };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [enumRule] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const operator = window.document.querySelector("#conditions [aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(operator, { target: { value: "in" } });
    const value = window.document.querySelector("#conditions [aria-label='Wert']") as HTMLInputElement;
    expect(value.type).toBe("text");
    fireEvent.change(value, { target: { value: "mod, vip," } });
    expect(value.value).toBe("mod, vip,");
    fireEvent.change(value, { target: { value: "mod, vip" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.conditions as { all: Array<{ value: unknown }> }).all[0]?.value).toEqual(["mod", "vip"]);
  });

  it("ignores rule-check results after the draft changes", async () => {
    let finishPreview!: (response: Response) => void;
    const previewGate = new Promise<Response>((resolve) => { finishPreview = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/preview")) return waitForAbortableGate(previewGate, init.signal);
      return Response.json({ rules: [roundTripRule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/77/preview"))).toBe(true));
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "Changed while checking" } });
    finishPreview(Response.json({ matched: true, conditions: [{ field: "twitch.viewers", matched: true }], text: "Old check" }));
    await act(async () => { await Promise.resolve(); });
    expect(ruleAnswer()).toBe("wird geprüft …");
  });

  it("keeps the newest rule-check result when an older check finishes last", async () => {
    let finishFirst!: (response: Response) => void;
    let finishSecond!: (response: Response) => void;
    const firstPreview = new Promise<Response>((resolve) => { finishFirst = resolve; });
    const secondPreview = new Promise<Response>((resolve) => { finishSecond = resolve; });
    let requests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/preview")) {
        return waitForAbortableGate(++requests === 1 ? firstPreview : secondPreview, init.signal);
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = mountRules(fetchMock);
    await vi.waitFor(() => expect(requests).toBe(1));
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "Changed while checking" } });
    await vi.waitFor(() => expect(requests).toBe(2));
    await act(async () => {
      finishSecond(Response.json({ matched: true, conditions: [{ field: "twitch.viewers", matched: true }], text: "Newest check" }));
      await Promise.resolve();
    });
    expect(await ruleAnswered()).toBe("ist aus, würde sonst greifen");
    await act(async () => {
      finishFirst(Response.json({ matched: false, conditions: [{ field: "twitch.viewers", matched: false }], text: "Old check" }));
      await Promise.resolve();
    });
    expect(ruleAnswer()).toBe("ist aus, würde sonst greifen");
  });

  it("renders the Satz-Editor summary, stateful switches, and keyboard-accessible menus", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());

    expect(window.document.querySelector(".panel-intro")).toHaveTextContent("Die Regeln werden von oben nach unten geprüft.");
    expect(window.document.querySelector(".panel-intro")).not.toHaveTextContent("Bedingungen von oben nach unten");
    expect(window.document.querySelector("[data-summary-sentence]")).toHaveTextContent("WennRaidkommt");

    const eventTabs = [...window.document.querySelectorAll("[data-rule-tabs] [role='tab']")];
    expect(eventTabs.every((tab) => tab.hasAttribute("aria-selected") && !tab.hasAttribute("aria-pressed"))).toBe(true);
    expect(window.document.querySelector('[data-event="alertwerk.test"]')).toBeNull();
    const toggle = window.document.querySelector("#rules [role='switch']") as HTMLButtonElement;
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveAccessibleName("Regel Round trip aktivieren");

    const templateToggle = window.document.querySelector("[data-rule-template]") as HTMLButtonElement;
    fireEvent.click(templateToggle);
    expect(templateToggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(window.document, { key: "Escape" });
    expect(templateToggle).toHaveAttribute("aria-expanded", "false");
    expect(window.document.querySelector("[data-rule-template-menu]")).toHaveAttribute("hidden");

    fireEvent.click(window.document.querySelector("[data-advanced-toggle]") as HTMLButtonElement);
    expect(window.document.querySelector("[data-advanced-toggle]")).toHaveAttribute("aria-expanded", "true");
    expect(window.document.querySelector("[data-advanced-fields]")).toBeVisible();
  });

  it("renders catalog fields with structured time, combo, list, and enum controls", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/lists")) return Response.json({ lists: [
        { id: 2, record_id: "list-2", name: "Stammraider", system: false, revision: 1 }
      ] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#add-condition")).toBeEnabled());
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-event="alertwerk.sub"]')).toHaveAttribute("aria-selected", "true"));
    fireEvent.click(window.document.getElementById("add-condition") as HTMLButtonElement);
    const field = window.document.querySelector("#conditions [aria-label='Feld']") as unknown as HTMLSelectElement;

    fireEvent.change(field, { target: { value: "ctx.local_time" } });
    expect(window.document.querySelector("#conditions [aria-label='Von']")).toHaveAttribute("type", "time");
    expect(window.document.querySelector("#conditions [aria-label='Bis']")).toHaveAttribute("type", "time");
    expect(window.document.querySelectorAll("#conditions [data-time-day]")).toHaveLength(7);

    fireEvent.change(field, { target: { value: "ctx.combo" } });
    expect(window.document.querySelector("#conditions [aria-label='Anzahl']")).toHaveAttribute("type", "number");
    expect(window.document.querySelector("#conditions [aria-label='Minuten']")).toHaveAttribute("type", "number");
    expect(window.document.querySelector("#conditions [aria-label='Bereich']")).toHaveValue("any");

    fireEvent.change(field, { target: { value: "twitch.user_id" } });
    const operator = window.document.querySelector("#conditions [aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(operator, { target: { value: "in_list" } });
    const list = window.document.querySelector("#conditions [aria-label='Liste']") as unknown as HTMLSelectElement;
    await vi.waitFor(() => expect(list).toHaveValue("2"));
    expect(list).toHaveValue("2");
    expect(list).toHaveDisplayValue("Stammraider");

    fireEvent.change(field, { target: { value: "twitch.tier" } });
    await vi.waitFor(() => expect(field).toHaveValue("twitch.tier"));
    expect(window.document.querySelector("#conditions [aria-label='Wert']")).toBeInstanceOf(window.HTMLSelectElement);
  });

  it("redistributes playback shares fairly and keeps the split at one hundred percent", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("[data-choice-row]")).not.toBeNull());
    fireEvent.click(window.document.querySelector("[data-add-choice]") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-add-choice]") as HTMLButtonElement);
    expect([...window.document.querySelectorAll("[data-choice-weight]")].map((item) => (item as HTMLInputElement).value))
      .toEqual(["34", "33", "33"]);
    expect(window.document.querySelector("[data-weight-status]")?.textContent).toBe("");
    expect(window.document.querySelectorAll("[data-choice-split] [role='slider']")).toHaveLength(2);
    expect(window.document.querySelector("[data-even-weights]")).toBeVisible();

    fireEvent.click(window.document.querySelector("[data-even-weights]") as HTMLButtonElement);
    expect([...window.document.querySelectorAll("[data-choice-weight]")].map((item) => (item as HTMLInputElement).value))
      .toEqual(["34", "33", "33"]);
    fireEvent.change(window.document.querySelector("[data-choice-weight]") as HTMLInputElement,
      { target: { value: "10" } });
    expect(window.document.querySelector("[data-weight-status]")?.textContent).toBe("");
    expect(window.document.querySelector("[data-weight-status]")).toHaveAttribute("data-valid", "true");
    expect(window.document.querySelector("[data-choice-split] em")).toBeInTheDocument();
  });

  it("loads counters and Discord targets, creates counters when supported, and previews placeholder text", async () => {
    const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      requests.push({ path: url.pathname, method: init.method ?? "GET", ...(body ? { body } : {}) });
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters") && init.method === "POST") {
        return Response.json({ name: "community_goal", label: "Community-Ziel", value: 0, goal: null }, { status: 201 });
      }
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "sub_goal", label: "Sub-Ziel", value: 4, goal: 20 }
      ] });
      if (url.pathname.endsWith("/webhook-targets")) return Response.json({ targets: [
        { target_id: "news", name: "Stream-News", host: "discord.com" }
      ] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(queryClient.getQueryData(keys.channel("1234", "counters"))).toEqual({ counters: [
      { name: "sub_goal", label: "Sub-Ziel", value: 4, goal: 20 }
    ] }));
    fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
    const counter = window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement;
    expect(counter).toHaveDisplayValue("Sub-Ziel");
    expect(window.document.querySelector("[data-extra-kind]")).toBeVisible();

    fireEvent.change(counter, { target: { value: "__new" } });
    fireEvent.change(window.document.querySelector("[data-new-counter-label]") as HTMLInputElement,
      { target: { value: "Community-Ziel" } });
    fireEvent.click(window.document.querySelector("[data-create-counter]") as HTMLButtonElement);
    await vi.waitFor(() => expect(requests.some((item) => item.path.endsWith("/counters") && item.method === "POST")).toBe(true));
    expect(requests.find((item) => item.path.endsWith("/counters") && item.method === "POST")?.body)
      .toEqual({ label: "Community-Ziel" });
    await vi.waitFor(() => expect(window.document.querySelector("[data-action-counter]")).toHaveValue("community_goal"));

    fireEvent.change(window.document.querySelector("[data-extra-kind]") as unknown as HTMLSelectElement,
      { target: { value: "chat_reply" } });
    const text = window.document.querySelector("[data-action-text]") as HTMLInputElement;
    fireEvent.change(text, { target: { value: "Danke" } });
    fireEvent.click(window.document.querySelector('[data-placeholder="name"]') as HTMLButtonElement);
    expect(text.value).toBe("Danke {name}");
    expect(window.document.querySelector("[data-text-preview]")).toHaveTextContent("Danke Raider42");
    expect(window.document.querySelector('[data-placeholder="event"]')).toBeNull();
    expect(window.document.querySelector('[data-placeholder="channel"]')).toBeNull();
    expect(requests.some((item) => item.path.endsWith("/webhook-targets"))).toBe(true);
  });

  it("offers event-specific placeholders and previews their runtime values", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-extra-kind]") as unknown as HTMLSelectElement,
      { target: { value: "chat_reply" } });
    let names = [...window.document.querySelectorAll<HTMLButtonElement>("[data-placeholder]")]
      .map((button) => button.dataset.placeholder);
    expect(names).toEqual(expect.arrayContaining(["name", "viewers", "amount"]));
    expect(names).not.toContain("event");
    expect(names).not.toContain("channel");

    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-event="alertwerk.sub"]')).toHaveAttribute("aria-selected", "true"));
    fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-extra-kind]") as unknown as HTMLSelectElement,
      { target: { value: "chat_reply" } });
    names = [...window.document.querySelectorAll<HTMLButtonElement>("[data-placeholder]")]
      .map((button) => button.dataset.placeholder);
    expect(names).toEqual(expect.arrayContaining(["name", "tier", "previous_tier", "months"]));
    expect(names).not.toContain("streak");
    const text = window.document.querySelector("[data-action-text]") as HTMLInputElement;
    fireEvent.change(text, { target: { value: "{tier} · {previous_tier} · {months} · {duration_months}" } });
    expect(window.document.querySelector("[data-text-preview]")).toHaveTextContent("Stufe 1 · · 1 · 1");
  });

  it("applies a counter creation response to the latest draft", async () => {
    let finishCreate!: (response: Response) => void;
    const createGate = new Promise<Response>((resolve) => { finishCreate = resolve; });
    const ruleWithReply = { ...roundTripRule,
      always_actions: [{ type: "chat_reply", mode: "fixed", text: "Hallo" }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters") && init.method === "POST") return createGate;
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [] });
      return Response.json({ rules: [ruleWithReply] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement,
      { target: { value: "__new" } });
    fireEvent.change(window.document.querySelector("[data-new-counter-label]") as HTMLInputElement,
      { target: { value: "Community-Ziel" } });
    fireEvent.click(window.document.querySelector("[data-create-counter]") as HTMLButtonElement);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));

    fireEvent.click(window.document.querySelector("[data-action-editor-item] .satz-remove") as HTMLButtonElement);
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement, { target: { value: "Neuester Entwurf" } });
    finishCreate(Response.json({ name: "community_goal", label: "Community-Ziel", value: 0, goal: null }, { status: 201 }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-action-counter]")).toHaveValue("community_goal"));
    expect(window.document.getElementById("name")).toHaveValue("Neuester Entwurf");
  });

  it("ignores a counter creation response after switching to another rule", async () => {
    let finishCreate!: (response: Response) => void;
    const createGate = new Promise<Response>((resolve) => { finishCreate = resolve; });
    const otherRule = { ...roundTripRule, id: 78, name: "Andere Regel", revision: 1 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters") && init.method === "POST") return createGate;
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [] });
      return Response.json({ rules: [roundTripRule, otherRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    Object.defineProperty(window, "confirm", { value: () => true, configurable: true });
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement,
      { target: { value: "__new" } });
    fireEvent.change(window.document.querySelector("[data-new-counter-label]") as HTMLInputElement,
      { target: { value: "Community-Ziel" } });
    fireEvent.click(window.document.querySelector("[data-create-counter]") as HTMLButtonElement);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='78'] .rule-info") as HTMLButtonElement);
    finishCreate(Response.json({ name: "community_goal", label: "Community-Ziel", value: 0, goal: null }, { status: 201 }));
    await vi.waitFor(() => expect(window.document.getElementById("name")).toHaveValue("Andere Regel"));
    expect(window.document.querySelector("[data-action-counter]")).toBeNull();
  });

  it("shows a clear fallback when the counter create endpoint is not available", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [] });
      if (url.pathname.endsWith("/counters") && init.method === "POST") return Response.json({ error: "not_found" }, { status: 404 });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/counters"))).toBe(true));
    fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement,
      { target: { value: "__new" } });
    fireEvent.change(window.document.querySelector("[data-new-counter-label]") as HTMLInputElement,
      { target: { value: "Neuer Zähler" } });
    fireEvent.click(window.document.querySelector("[data-create-counter]") as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("[data-counter-create-status]")).toHaveTextContent("Bereich „Zähler“"));
  });

  it("keeps the custom cooldown unit selected while entering a duration", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[aria-label='Pause-Einheit']") as unknown as HTMLSelectElement,
      { target: { value: "3600" } });
    const input = window.document.querySelector("[aria-label='Eigene Pause']") as HTMLInputElement;
    expect(window.document.querySelector("[aria-label='Pause-Einheit']")).toHaveValue("3600");
    fireEvent.change(input, { target: { value: "2" } });
    expect(input.value).toBe("2");
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect(saved!.cooldown_s).toBe(7200);
  });

  it("enters custom OBS scene mode even when the current scene is suggested", async () => {
    const sceneRule = { ...roundTripRule, always_actions: [{ type: "obs_scene", scene: "Studio" }] };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = body;
        return Response.json({ ...sceneRule, ...body, revision: 5 });
      }
      return Response.json({ rules: [sceneRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const scene = window.document.querySelector("[data-action-scene]") as unknown as HTMLSelectElement;
    expect(scene).toHaveValue("Studio");
    fireEvent.change(scene, { target: { value: "__other" } });
    const custom = window.document.querySelector("[data-action-scene-other]") as HTMLInputElement;
    expect(custom).toBeVisible();
    fireEvent.change(custom, { target: { value: "Neuer Raum" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.always_actions as Array<Record<string, unknown>>)[0]?.scene).toBe("Neuer Raum");
  });

  it("shows and edits the actual numeric counter delta", async () => {
    const counterRule = { ...roundTripRule,
      always_actions: [{ type: "counter", counter: "subs", delta: 5 }] };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...counterRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const delta = window.document.querySelector("[data-action-delta-custom]") as HTMLInputElement;
    expect(delta).toHaveValue(5);
    fireEvent.change(delta, { target: { value: "7" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.always_actions as Array<Record<string, unknown>>)[0]?.delta).toBe(7);
  });

  it("keeps unresolved alert ID zero selectable after alerts load", async () => {
    const unresolvedRule = { ...roundTripRule,
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 0 }] }] };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...unresolvedRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [unresolvedRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const alert = window.document.querySelector("[data-choice-actions] [data-action-alert]") as unknown as HTMLSelectElement;
    expect(alert).toHaveValue("0");
    expect(alert.options[alert.selectedIndex]?.textContent).toContain("Alert wählen");
    fireEvent.change(alert, { target: { value: "3" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.choices as Array<{ actions: Array<Record<string, unknown>> }>)[0]?.actions[0]?.alert_id).toBe(3);
  });

  it("keeps viewer-text inclusion separate from an editable text override", async () => {
    const ttsRule = { ...roundTripRule, tts_user_text: false, text_override: "Eigener gespeicherter Text" };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...ttsRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [ttsRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-advanced-toggle]") as HTMLButtonElement);
    const advanced = within(window.document.querySelector("#erweitert") as unknown as HTMLElement);
    const viewerText = advanced.getByRole("combobox", { name: "Nachricht des Zuschauers" }) as unknown as HTMLSelectElement;
    const override = advanced.getByRole("textbox", { name: "Eigener Text für diese Regel" }) as HTMLInputElement;
    expect(viewerText).toHaveValue("false");
    expect(override).toBeEnabled();
    fireEvent.change(viewerText, { target: { value: "true" } });
    fireEvent.change(override, { target: { value: "Unabhängiger Override" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect(saved!.tts_user_text).toBe(true);
    expect(saved!.text_override).toBe("Unabhängiger Override");
  });

  it("explains the advanced settings without changing the stored values", async () => {
    const rule = { ...roundTripRule, priority: 0, tts_user_text: null, text_override: "{name} {event}" };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...rule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [{ ...rule, ...saved }] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-advanced-toggle]") as HTMLButtonElement);
    const section = window.document.querySelector("#erweitert") as unknown as HTMLElement;
    const advanced = within(section);
    const queue = advanced.getByRole("combobox", { name: "Wenn mehrere Alerts warten" }) as unknown as HTMLSelectElement;
    const viewer = advanced.getByRole("combobox", { name: "Nachricht des Zuschauers" }) as unknown as HTMLSelectElement;
    const options = (select: HTMLSelectElement) => Array.from(select.options, (option) => [option.value, option.textContent]);
    expect(options(queue)).toEqual([["0", "Der Reihe nach"], ["1", "Vor den normalen Alerts"]]);
    expect(options(viewer)).toEqual([["default", "Vorlesen, wenn im Alert an"], ["true", "Immer vorlesen"],
      ["false", "Nie vorlesen"]]);
    const text = advanced.getByRole("textbox", { name: "Eigener Text für diese Regel" });
    expect(text).toHaveAccessibleDescription(
      "Leer = Text aus dem Alert. Gilt für Anzeige und Stimme. KI-Text hat Vorrang.");
    expect(advanced.getByText("Eigener Text für diese Regel")).toBeVisible();
    expect(section.querySelector(".satz-text-preview")?.textContent).toMatch(/^Vorschau: Raider42 /u);
    expect(section).toHaveTextContent("Ob der Alert spricht, stellst du im Alert-Editor im Reiter „Alert“ ein.");
    expect(section.textContent).not.toContain("Alert-Einstellungen");

    fireEvent.change(queue, { target: { value: "1" } });
    fireEvent.change(viewer, { target: { value: "false" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect(saved!.priority).toBe(1);
    expect(saved!.tts_user_text).toBe(false);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77'] .rule-tags"))
      .toHaveTextContent("Vorrang"));
  });

  it("says that the viewer message setting does not apply while a variant lets Topfi speak", async () => {
    const rule = { ...roundTripRule, event_type: "channel.cheer", always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [rule] });
    });
    const window = await mountRules(fetchMock);
    openCheer(window);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.click(window.document.querySelector("[data-advanced-toggle]") as HTMLButtonElement);
    const viewer = within(window.document.querySelector("#erweitert") as unknown as HTMLElement)
      .getByRole("combobox", { name: "Nachricht des Zuschauers" });
    const action = window.document.querySelector("[aria-label='Aktion']") as unknown as HTMLSelectElement;
    const hint = "Gilt nicht, wenn Topfi spricht.";
    expect(window.document.querySelector("#erweitert")).not.toHaveTextContent(hint);
    expect(viewer).not.toHaveAttribute("aria-describedby");

    fireEvent.change(action, { target: { value: "topfi" } });
    expect(viewer).toHaveAccessibleDescription(hint);

    fireEvent.change(action, { target: { value: "alert" } });
    expect(window.document.querySelector("#erweitert")).not.toHaveTextContent(hint);
    expect(viewer).not.toHaveAttribute("aria-describedby");
  });

  it("shows and edits existing side effects inside variant details", async () => {
    const sideEffects = { ...roundTripRule, event_type: "channel.cheer", cooldown_s: 5,
      always_actions: [], choices: [{ weight_pct: 100, actions: [
        { type: "alert", alert_id: 3 }, { type: "counter", counter: "subs", delta: 1 },
        { type: "chat_reply", mode: "fixed", text: "Hallo" }, { type: "obs_scene", scene: "Studio" },
        { type: "webhook", target_id: "news", template: "Hallo {name}" }
      ] }] };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      if (url.pathname.endsWith("/webhook-targets")) return Response.json({ targets: [
        { target_id: "news", name: "News", host: "discord.com" }
      ] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...sideEffects, ...saved, revision: 5 });
      }
      return Response.json({ rules: [sideEffects] });
    });
    const window = await mountRules(fetchMock);
    openCheer(window);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const details = window.document.querySelector("[data-variant-actions-details]") as HTMLDetailsElement;
    expect(details).toBeInTheDocument();
    fireEvent.click(details.querySelector("summary") as HTMLElement);
    const counterRow = details.querySelector("[data-variant-action] [data-action-row]");
    expect(counterRow).not.toBeNull();
    const counter = counterRow!.querySelector("[data-variant-counter]") as unknown as HTMLSelectElement;
    const counterDelta = counterRow!.querySelector("[data-variant-delta]") as unknown as HTMLSelectElement;
    const reply = details.querySelector("[data-variant-chat-reply]") as HTMLInputElement;
    const scene = details.querySelector("[data-variant-scene]") as unknown as HTMLSelectElement;
    const webhook = details.querySelector("[data-variant-webhook-template]") as HTMLInputElement;
    expect(counterRow).toHaveClass("satz-extra-row");
    expect(counter).toHaveValue("subs");
    expect(counterDelta.tagName).toBe("SELECT");
    expect(counterDelta).toHaveValue("1");
    expect(within(counterDelta as unknown as HTMLElement).getByRole("option", { name: "um 1" })).toBeInTheDocument();
    expect(within(counterDelta as unknown as HTMLElement).getByRole("option", { name: "um die Menge des Events" }))
      .toBeInTheDocument();
    expect(within(counterDelta as unknown as HTMLElement).getByRole("option", { name: "Eigener Wert" })).toBeInTheDocument();
    expect(reply).toHaveValue("Hallo");
    expect(scene).toHaveValue("Studio");
    expect(webhook).toHaveValue("Hallo {name}");
    fireEvent.change(counterDelta, { target: { value: "custom" } });
    let customDelta = counterRow!.querySelector("[data-variant-delta-custom]") as HTMLInputElement;
    fireEvent.change(customDelta, { target: { value: "1" } });
    customDelta = counterRow!.querySelector("[data-variant-delta-custom]") as HTMLInputElement;
    expect(customDelta).toBeInTheDocument();
    fireEvent.change(customDelta, { target: { value: "15" } });
    expect(counterRow!.querySelector("[data-variant-delta-custom]")).toHaveValue(15);
    fireEvent.change(reply, { target: { value: "Willkommen" } });
    fireEvent.change(webhook, { target: { value: "News für {name}" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    const actions = (saved!.choices as Array<{ actions: Array<Record<string, unknown>> }>)[0]!.actions;
    expect(actions).toContainEqual({ type: "counter", counter: "subs", delta: 15 });
    expect(actions).toContainEqual({ type: "chat_reply", mode: "fixed", text: "Willkommen" });
    expect(actions).toContainEqual({ type: "obs_scene", scene: "Studio" });
    expect(actions).toContainEqual({ type: "webhook", target_id: "news", template: "News für {name}" });
  });

  it("keeps the always-action add link in its own left-aligned row", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [{ ...roundTripRule,
        always_actions: [{ type: "counter", counter: "subs", delta: 1 }] }] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    const section = window.document.querySelector("#extra")!;
    const addRow = section.querySelector("[data-add-action-link]");
    expect(addRow).not.toBeNull();
    const addLink = addRow!.querySelector("[data-add-always]") as HTMLButtonElement;
    expect(addRow!.parentElement).toBe(section);
    expect(addLink).toHaveTextContent("+ Zusatzaktion");
    expect(addLink.closest("[data-action-row]")).toBeNull();
    expect(addLink.closest("[data-always-actions]")).toBeNull();
    expect(addRow).toHaveClass("satz-extra-add");
  });

  it("keeps variant add links inside the side-effect disclosure", async () => {
    const variantRule = { ...roundTripRule, always_actions: [], choices: [{ weight_pct: 100, actions: [
      { type: "alert", alert_id: 3 }, { type: "counter", counter: "subs", delta: 1 }
    ] }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      return Response.json({ rules: [variantRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    const variant = window.document.querySelector("[data-choice-row]")!;
    const details = variant.querySelector("[data-variant-actions-details]")!;
    const addRow = details.querySelector("[data-add-action-link]")!;
    const addLink = addRow.querySelector("[data-add-variant-action]")!;
    expect(variant.querySelectorAll("[data-add-variant-action]")).toHaveLength(1);
    expect(addLink.closest("details")).toBe(details);
    expect(addRow).toHaveClass("satz-extra-add");
    expect(addRow.previousElementSibling).toBe(details.querySelector(".satz-variant-extra-list"));
  });

  it("keeps an empty variant counter selection available when counters load", async () => {
    const variantRule = { ...roundTripRule, always_actions: [], choices: [{ weight_pct: 100, actions: [
      { type: "alert", alert_id: 3 }
    ] }] };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = body;
        return Response.json({ ...variantRule, ...body, revision: 5 });
      }
      return Response.json({ rules: [variantRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    expect(window.document.querySelector("[data-variant-actions-details]")).toBeNull();
    const emptyVariant = window.document.querySelector("[data-choice-row]")!;
    expect(emptyVariant.querySelectorAll("[data-add-variant-action]")).toHaveLength(1);
    expect(emptyVariant.querySelector("[data-add-action-link]")).toHaveClass("satz-extra-add");
    fireEvent.click(window.document.querySelector("[data-add-variant-action]") as HTMLButtonElement);
    const details = window.document.querySelector("[data-variant-actions-details]") as HTMLDetailsElement;
    fireEvent.click(details.querySelector("summary") as HTMLElement);
    const counter = details.querySelector("[data-variant-counter]") as unknown as HTMLSelectElement;
    expect(counter).toHaveValue("");
    await vi.waitFor(() => expect(queryClient.getQueryData(keys.channel("1234", "counters"))).toEqual({ counters: [] }));

    act(() => queryClient.setQueryData(keys.channel("1234", "counters"), { counters: [
      { name: "subs", label: "Subs", value: 0, goal: null }
    ] }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-variant-counter] option[value='subs']"))
      .toHaveTextContent("Subs"));
    expect(window.document.querySelector("[data-variant-counter] option[value='']")).toHaveTextContent("Zähler wählen");
    const updatedCounter = details.querySelector("[data-variant-counter]") as unknown as HTMLSelectElement;
    expect(updatedCounter).toHaveValue("");
    fireEvent.change(updatedCounter, { target: { value: "subs" } });
    await vi.waitFor(() => expect(window.document.querySelector("[data-variant-counter]")).toHaveValue("subs"));

    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.choices as Array<{ actions: Array<Record<string, unknown>> }>)[0]!.actions)
      .toContainEqual({ type: "counter", counter: "subs", delta: 1 });
  });

  it("adds up to eight side effects to each playback variant", async () => {
    const variantRule = { ...roundTripRule, event_type: "alertwerk.sub", always_actions: [],
      choices: [{ weight_pct: 100, actions: [
        { type: "alert", alert_id: 3 },
        ...Array.from({ length: 7 }, () => ({ type: "counter", counter: "subs", delta: 1 }))
      ] }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub" ? [variantRule] : [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    const add = window.document.querySelector("[data-add-variant-action]") as HTMLButtonElement;
    expect(add).toBeEnabled();
    fireEvent.click(window.document.querySelector("[data-variant-actions-details] summary") as HTMLElement);
    fireEvent.click(add);
    const details = window.document.querySelector("[data-variant-actions-details]")!;
    await vi.waitFor(() => expect(details.querySelector("summary")).toHaveTextContent("Zusatzaktionen (8)"));
    expect(add).toBeDisabled();
  });

  it("counts no-op ignore actions among the eight variant side effects", async () => {
    const variantRule = { ...roundTripRule, always_actions: [], choices: [{ weight_pct: 100, actions: [
      { type: "ignore", count_as: null },
      ...Array.from({ length: 7 }, () => ({ type: "counter", counter: "subs", delta: 1 }))
    ] }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      return Response.json({ rules: [variantRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    expect(window.document.querySelector("[data-variant-actions-details] summary")).toHaveTextContent("Zusatzaktionen (8)");
    expect(window.document.querySelector("[data-add-variant-action]")).toBeDisabled();
  });

  it("keeps Alert and Topfi playback out of repeat actions when a rule is saved", async () => {
    const legacyRule = { ...roundTripRule, event_type: "alertwerk.sub", conditions: { v: 1, all: [] },
      always_actions: [{ type: "ignore", count_as: "sub_goal" },
        { type: "topfi", fallback_alert_id: 3, after_busy: "fallback" }],
      choices: [
        { weight_pct: 60, actions: [{ type: "alert", alert_id: 3 }] },
        { weight_pct: 40, actions: [{ type: "ignore", count_as: null }] }
      ] };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (init.method === "PUT") {
        saved = body;
        const issues = validateRule(body, "alertwerk.sub");
        if (issues.length > 0) return Response.json({ issues }, { status: 400 });
        return Response.json({ ...legacyRule, ...body, revision: 5 });
      }
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub" ? [legacyRule] : [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    expect(window.document.querySelector("[data-always-actions] [data-always-alert]")).toBeNull();
    expect(window.document.querySelectorAll("[data-choice-actions] [aria-label='Aktion']")).toHaveLength(2);
    expect(window.document.querySelectorAll("[data-choice-actions] [data-action-alert]")).toHaveLength(2);
    fireEvent.change(window.document.querySelector("[data-choice-actions] [data-topfi-after-busy]") as unknown as HTMLSelectElement,
      { target: { value: "retopfi" } });
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement,
      { target: { value: "Playback getrennt" } });
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect(validateRule(saved, "alertwerk.sub")).toEqual([]);
    expect(saved!.always_actions).toEqual([{ type: "ignore", count_as: "sub_goal" }]);
    expect(saved!.choices).toEqual([
      { weight_pct: 60, actions: [{ type: "alert", alert_id: 3 }] },
      { weight_pct: 40, actions: [{ type: "ignore", count_as: null },
        { type: "topfi", fallback_alert_id: 3, after_busy: "retopfi" }] }
    ]);
  });

  it("retains a no-op ignore action when a new rule disables its only playback", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules") && init.method === "POST") {
        saved = body;
        return Response.json({ ...roundTripRule, ...body, id: 88, record_id: "created", revision: 1 });
      }
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("[data-choice-row]")).not.toBeNull());
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement,
      { target: { value: "Ohne Wiedergabe" } });
    fireEvent.change(window.document.querySelector("[data-choice-actions] [aria-label='Aktion']") as unknown as HTMLSelectElement,
      { target: { value: "ignore" } });
    saveRules(window.document);

    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.choices as Array<{ actions: Array<Record<string, unknown>> }>)[0]?.actions)
      .toEqual([{ type: "ignore", count_as: null }]);
    expect(validateRule(saved, "channel.raid")).toEqual([]);
  });

  it("preserves a missing list reference through refresh until the user replaces it", async () => {
    let finishRefresh!: (response: Response) => void;
    const refreshGate = new Promise<Response>((resolve) => { finishRefresh = resolve; });
    let listReads = 0;
    let saved: Record<string, unknown> | undefined;
    const listRule = { ...roundTripRule, event_type: "alertwerk.sub", conditions: { v: 1, all: [
      { field: "twitch.user_id", op: "in_list", value: { list_id: 2 } }
    ] } };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/lists")) {
        listReads += 1;
        return listReads === 1 ? Response.json({ lists: [{ id: 3, name: "Andere Liste" }] }) : refreshGate;
      }
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = body;
        return Response.json({ ...listRule, ...body, revision: 5 });
      }
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub" ? [listRule] : [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(listReads).toBe(1));
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const list = window.document.querySelector("#conditions [aria-label='Liste']") as unknown as HTMLSelectElement;
    expect(list).toHaveValue("2");
    expect(list.options[list.selectedIndex]?.textContent).toContain("Liste nicht gefunden");
    const operator = window.document.querySelector("#conditions [aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(operator, { target: { value: "not_in_list" } });
    let updatedOperator = window.document.querySelector("#conditions [aria-label='Operator']") as unknown as HTMLSelectElement;
    expect(updatedOperator).toHaveValue("not_in_list");
    let updatedList = window.document.querySelector("#conditions [aria-label='Liste']") as unknown as HTMLSelectElement;
    expect(updatedList).toHaveValue("2");
    expect(updatedList.options[updatedList.selectedIndex]?.textContent).toContain("Liste nicht gefunden");
    fireEvent.change(updatedOperator, { target: { value: "in_list" } });
    updatedOperator = window.document.querySelector("#conditions [aria-label='Operator']") as unknown as HTMLSelectElement;
    updatedList = window.document.querySelector("#conditions [aria-label='Liste']") as unknown as HTMLSelectElement;
    expect(updatedOperator).toHaveValue("in_list");
    expect(updatedList).toHaveValue("2");
    fireEvent.change(window.document.getElementById("name") as HTMLInputElement,
      { target: { value: "Entwurf mit fehlender Liste" } });
    await vi.waitFor(() => expect(window.document.querySelector("[data-page-save]")).toBeDisabled());
    expect(window.document.querySelector("[data-page-save]")).toBeDisabled();

    await act(async () => { void queryClient.invalidateQueries({ queryKey: keys.lists("1234") }); });
    await vi.waitFor(() => expect(listReads).toBe(2));
    await vi.waitFor(() => expect(list.options[list.selectedIndex]?.textContent).toContain("wird geladen"));
    expect(list).toHaveValue("2");
    finishRefresh(Response.json({ lists: [{ id: 3, name: "Andere Liste" }] }));
    await vi.waitFor(() => expect(list.options[list.selectedIndex]?.textContent).toContain("Liste nicht gefunden"));
    expect(list).toHaveValue("2");

    fireEvent.change(list, { target: { value: "3" } });
    expect(window.document.querySelector("[data-page-save]")).toBeEnabled();
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.conditions as { all: Array<{ value: { list_id: number } }> }).all[0]?.value.list_id).toBe(3);
  });

  it("shows a cooldown in the selected unit and preserves seconds when switching units", async () => {
    const cooldownRule = { ...roundTripRule, cooldown_s: 0 };
    const savedDurations: number[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        const saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        savedDurations.push(saved.cooldown_s as number);
        return Response.json({ ...cooldownRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [cooldownRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const unit = window.document.querySelector("[aria-label='Pause-Einheit']") as unknown as HTMLSelectElement;
    const input = window.document.querySelector("[aria-label='Eigene Pause']") as HTMLInputElement;
    fireEvent.change(unit, { target: { value: "1" } });
    fireEvent.change(input, { target: { value: "120" } });

    expect(unit).toHaveValue("1");
    expect(input).toHaveValue(120);
    saveRules(window.document);
    await vi.waitFor(() => expect(savedDurations).toHaveLength(1));
    expect(savedDurations[0]).toBe(120);

    fireEvent.change(unit, { target: { value: "60" } });
    expect(input).toHaveValue(120);
    saveRules(window.document);
    await vi.waitFor(() => expect(savedDurations).toHaveLength(2));
    expect(savedDurations[1]).toBe(7200);
  });

  it("enters custom counter mode when changing a default increment", async () => {
    const counterRule = { ...roundTripRule,
      always_actions: [{ type: "counter", counter: "subs", delta: 1 }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-action-delta]") as unknown as HTMLSelectElement,
      { target: { value: "custom" } });

    expect(window.document.querySelector("[data-action-delta]")).toHaveValue("custom");
    expect(window.document.querySelector("[data-action-delta-custom]")).toHaveValue(2);
  });

  it("omits the editor placeholder variant from force-choice tests", async () => {
    const noChoicesRule = { ...roundTripRule, always_actions: [{ type: "ignore", count_as: null }], choices: [] };
    let previewBody: Record<string, unknown> | undefined;
    let testBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/77/preview")) {
        previewBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ matched: true, conditions: [], text: "Preview" });
      }
      if (url.pathname.endsWith("/test")) {
        testBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({});
      }
      return Response.json({ rules: [noChoicesRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("[data-rule-test-send]")).toBeEnabled());
    const forceChoice = testSetting<HTMLSelectElement>("[data-force-choice]")!;
    expect([...forceChoice.options].map((option) => option.value)).toEqual([""]);
    await vi.waitFor(() => expect(previewBody).toBeDefined());
    fireEvent.click(window.document.querySelector("[data-rule-test-send]") as HTMLButtonElement);
    await vi.waitFor(() => expect(testBody).toBeDefined());

    expect(previewBody).not.toHaveProperty("force_choice");
    expect(testBody).not.toHaveProperty("force_choice");
  });

  it("previews raid amount with the raid viewer count", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("[data-add-always]")).toBeEnabled());
    fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-extra-kind]") as unknown as HTMLSelectElement,
      { target: { value: "chat_reply" } });
    fireEvent.change(window.document.querySelector("[data-action-text]") as HTMLInputElement,
      { target: { value: "{viewers}/{amount}" } });

    expect(window.document.querySelector("[data-text-preview]")).toHaveTextContent("5/5");
  });

  it("previews Bits placeholders from a Bits event payload", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="channel.bits.use"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector('[data-event="channel.bits.use"]')).toHaveAttribute("aria-selected", "true"));
    fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-extra-kind]") as unknown as HTMLSelectElement,
      { target: { value: "chat_reply" } });
    fireEvent.change(window.document.querySelector("[data-action-text]") as HTMLInputElement,
      { target: { value: "{type}/{amount}" } });

    expect(window.document.querySelector("[data-text-preview]")).toHaveTextContent("power_up/100");
  });

  it("converts a single numeric membership value into scalar range bounds", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const operator = window.document.querySelector(".condition select[aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(operator, { target: { value: "in" } });
    fireEvent.change(operator, { target: { value: "between" } });
    saveRules(window.document);

    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.conditions as { all: Array<{ value: unknown }> }).all[0]?.value).toEqual([5, 5]);
  });

  it("parses a raw singleton membership before converting it to a range", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const operator = window.document.querySelector(".condition select[aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(operator, { target: { value: "in" } });
    fireEvent.change(window.document.querySelector(".condition input[aria-label='Wert']") as HTMLInputElement,
      { target: { value: "[5]" } });
    fireEvent.change(operator, { target: { value: "between" } });
    saveRules(window.document);

    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.conditions as { all: Array<{ value: unknown }> }).all[0]?.value).toEqual([5, 5]);
  });

  it("uses the outer numeric membership bounds when converting to a range", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    const operator = window.document.querySelector(".condition select[aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(operator, { target: { value: "in" } });
    fireEvent.change(window.document.querySelector(".condition input[aria-label='Wert']") as HTMLInputElement,
      { target: { value: "20, 5, 10" } });
    fireEvent.change(window.document.querySelector(".condition select[aria-label='Operator']") as unknown as HTMLSelectElement,
      { target: { value: "between" } });
    saveRules(window.document);

    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.conditions as { all: Array<{ value: unknown }> }).all[0]?.value).toEqual([5, 20]);
  });

  it("orders two numeric membership values when converting to a range", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector(".condition select[aria-label='Operator']") as unknown as HTMLSelectElement,
      { target: { value: "in" } });
    fireEvent.change(window.document.querySelector(".condition input[aria-label='Wert']") as HTMLInputElement,
      { target: { value: "10, 5" } });
    fireEvent.change(window.document.querySelector(".condition select[aria-label='Operator']") as unknown as HTMLSelectElement,
      { target: { value: "between" } });
    saveRules(window.document);

    await vi.waitFor(() => expect(saved).toBeDefined());
    expect((saved!.conditions as { all: Array<{ value: unknown }> }).all[0]?.value).toEqual([5, 10]);
  });

  it("explains that variant-specific actions still run when playback is disabled", async () => {
    const ignoreWithCounter = { ...roundTripRule, always_actions: [], choices: [{ weight_pct: 100, actions: [
      { type: "ignore", count_as: null }, { type: "counter", counter: "subs", delta: 1 }
    ] }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      return Response.json({ rules: [ignoreWithCounter] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    expect(window.document.querySelector(".satz-choice-hint")).toHaveTextContent("Zusatzaktionen dieser Variante");
  });

  it("disables inline save when the draft has no name", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("[data-pause='60']")).toBeEnabled());
    fireEvent.click(window.document.querySelector("[data-pause='60']") as HTMLButtonElement);

    expect(window.document.querySelector("[data-page-save]")).toBeDisabled();
    expect(window.document.querySelector("[data-page-save]")).toBeDisabled();
  });

  it("preserves raw membership values when switching from in to nin", async () => {
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...roundTripRule, ...saved, revision: 5 });
      }
      return Response.json({ rules: [roundTripRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    const conditions = window.document.querySelectorAll<HTMLElement>("#conditions .condition");
    const numericOperator = conditions[0]!.querySelector("[aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(numericOperator, { target: { value: "in" } });
    const numericValue = conditions[0]!.querySelector("[aria-label='Wert']") as HTMLInputElement;
    fireEvent.change(numericValue, { target: { value: "10, 20" } });
    fireEvent.change(numericOperator, { target: { value: "nin" } });
    expect(numericValue.value).toBe("10, 20");

    const textOperator = conditions[1]!.querySelector("[aria-label='Operator']") as unknown as HTMLSelectElement;
    fireEvent.change(textOperator, { target: { value: "in" } });
    const textValue = conditions[1]!.querySelector("[aria-label='Wert']") as HTMLInputElement;
    fireEvent.change(textValue, { target: { value: "Alice, Bob" } });
    fireEvent.change(textOperator, { target: { value: "nin" } });
    expect(textValue.value).toBe("Alice, Bob");

    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    const savedConditions = (saved!.conditions as { all: Array<{ op: string; value: unknown }> }).all;
    expect(savedConditions[0]).toMatchObject({ op: "nin", value: [10, 20] });
    expect(savedConditions[1]).toMatchObject({ op: "nin", value: ["Alice", "Bob"] });
  });

  it("allows removing a preserved counted ignore action", async () => {
    const countedIgnore = { ...roundTripRule, event_type: "alertwerk.sub", conditions: { v: 1, all: [] },
      always_actions: [{ type: "ignore", count_as: "sub_goal" }], choices: [{ weight_pct: 100, actions: [] }] };
    let saved: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "sub_goal", label: "Sub-Ziel", value: 4, goal: 20 }
      ] });
      if (url.pathname.endsWith("/rules/77") && init.method === "PUT") {
        saved = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Response.json({ ...countedIgnore, ...saved, revision: 5 });
      }
      return Response.json({ rules: url.searchParams.get("event_type") === "alertwerk.sub" ? [countedIgnore] : [] });
    });
    const window = await mountRules(fetchMock);
    fireEvent.click(window.document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    const remove = window.document.querySelector("[data-counted-ignore] [aria-label='Ignorieraktion entfernen']") as HTMLButtonElement;
    expect(remove).toBeInTheDocument();
    fireEvent.click(remove);
    saveRules(window.document);
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect(saved!.always_actions).toEqual([]);
    expect(saved!.choices).toEqual([{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }]);
    expect(validateRule(saved, "alertwerk.sub")).toEqual([]);
  });

  it("keeps a counter selection changed during counter creation", async () => {
    let finishCreate!: (response: Response) => void;
    const createGate = new Promise<Response>((resolve) => { finishCreate = resolve; });
    const counterRule = { ...roundTripRule, always_actions: [{ type: "counter", counter: "subs", delta: 1 }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters") && init.method === "POST") return createGate;
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null },
        { name: "bits", label: "Bits", value: 0, goal: null }
      ] });
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement,
      { target: { value: "__new" } });
    fireEvent.change(window.document.querySelector("[data-new-counter-label]") as HTMLInputElement,
      { target: { value: "Community-Ziel" } });
    fireEvent.click(window.document.querySelector("[data-create-counter]") as HTMLButtonElement);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));

    fireEvent.change(window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement,
      { target: { value: "bits" } });
    finishCreate(Response.json({ name: "community_goal", label: "Community-Ziel", value: 0, goal: null }, { status: 201 }));
    await vi.waitFor(() => expect(queryClient.getQueryData(keys.channel("1234", "counters"))).toEqual({ counters: expect.arrayContaining([
      { name: "community_goal", label: "Community-Ziel", value: 0, goal: null }
    ]) }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-action-counter]")).toHaveValue("bits"));
  });

  it("ignores a counter response after replacing its action type", async () => {
    let finishCreate!: (response: Response) => void;
    const createGate = new Promise<Response>((resolve) => { finishCreate = resolve; });
    const counterRule = { ...roundTripRule, always_actions: [{ type: "counter", counter: "subs", delta: 1 }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters") && init.method === "POST") return createGate;
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null },
        { name: "bits", label: "Bits", value: 0, goal: null }
      ] });
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement,
      { target: { value: "__new" } });
    fireEvent.change(window.document.querySelector("[data-new-counter-label]") as HTMLInputElement,
      { target: { value: "Community-Ziel" } });
    fireEvent.click(window.document.querySelector("[data-create-counter]") as HTMLButtonElement);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));

    const kind = window.document.querySelector("[data-extra-kind]") as unknown as HTMLSelectElement;
    fireEvent.change(kind, { target: { value: "chat_reply" } });
    fireEvent.change(kind, { target: { value: "counter" } });
    finishCreate(Response.json({ name: "community_goal", label: "Community-Ziel", value: 0, goal: null }, { status: 201 }));
    await vi.waitFor(() => expect(queryClient.getQueryData(keys.channel("1234", "counters"))).toEqual({ counters: expect.arrayContaining([
      { name: "community_goal", label: "Community-Ziel", value: 0, goal: null }
    ]) }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-action-counter]")).toHaveValue("subs"));
  });

  it("keeps the counter creation form with its action after removing an earlier action", async () => {
    const counterRule = { ...roundTripRule, always_actions: [
      { type: "ignore", count_as: "sub_goal" }, { type: "counter", counter: "subs", delta: 1 }
    ] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "sub_goal", label: "Sub-Ziel", value: 0, goal: null },
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement,
      { target: { value: "__new" } });
    fireEvent.change(window.document.querySelector("[data-new-counter-label]") as HTMLInputElement,
      { target: { value: "Community-Ziel" } });

    fireEvent.click(window.document.querySelector("[data-counted-ignore] [aria-label='Ignorieraktion entfernen']") as HTMLButtonElement);
    expect(window.document.querySelector("[data-new-counter-label]")).toBeInTheDocument();
  });

  it("creates one counter at a time per action", async () => {
    let finishFirst!: (response: Response) => void;
    const firstGate = new Promise<Response>((resolve) => { finishFirst = resolve; });
    let createCount = 0;
    const counterRule = { ...roundTripRule, always_actions: [{ type: "counter", counter: "subs", delta: 1 }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters") && init.method === "POST") {
        createCount++;
        return firstGate;
      }
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-action-counter]") as unknown as HTMLSelectElement,
      { target: { value: "__new" } });
    fireEvent.change(window.document.querySelector("[data-new-counter-label]") as HTMLInputElement,
      { target: { value: "First counter" } });
    fireEvent.click(window.document.querySelector("[data-create-counter]") as HTMLButtonElement);
    await vi.waitFor(() => expect(createCount).toBe(1));

    // Solange die Anfrage läuft, legt dieselbe Aktion keinen zweiten an.
    expect(window.document.querySelector("[data-create-counter]")).toBeDisabled();
    fireEvent.click(window.document.querySelector("[data-create-counter]") as HTMLButtonElement);
    expect(createCount).toBe(1);
    finishFirst(Response.json({ name: "first_counter", label: "First counter", value: 0, goal: null }, { status: 201 }));
    await vi.waitFor(() => expect(window.document.querySelector("[data-action-counter]")).toHaveValue("first_counter"));
  });

  it("keeps custom counter input mounted when its value is one", async () => {
    const counterRule = { ...roundTripRule, always_actions: [{ type: "counter", counter: "subs", delta: 2 }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);

    const delta = window.document.querySelector("[data-action-delta-custom]") as HTMLInputElement;
    expect(delta).toHaveValue(2);
    fireEvent.change(delta, { target: { value: "1" } });
    expect(window.document.querySelector("[data-action-delta-custom]")).toHaveValue(1);
    expect(window.document.querySelector("[data-action-delta]")).toHaveValue("custom");
    fireEvent.change(window.document.querySelector("[data-action-delta-custom]") as HTMLInputElement,
      { target: { value: "15" } });
    expect(window.document.querySelector("[data-action-delta-custom]")).toHaveValue(15);
  });

  it("clears custom counter mode when discarding a counter edit", async () => {
    const counterRule = { ...roundTripRule, always_actions: [{ type: "counter", counter: "subs", delta: 1 }] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [
        { name: "subs", label: "Subs", value: 0, goal: null }
      ] });
      return Response.json({ rules: [counterRule] });
    });
    const window = await mountRules(fetchMock);
    await vi.waitFor(() => expect(window.document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
    fireEvent.click(window.document.querySelector("#rules [data-rule-id='77'] .rule-info") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-action-delta]") as unknown as HTMLSelectElement,
      { target: { value: "custom" } });
    fireEvent.change(window.document.querySelector("[data-action-delta-custom]") as HTMLInputElement,
      { target: { value: "5" } });

    discardRules(window.document);
    expect(window.document.querySelector("[data-action-delta]")).toHaveValue("1");
    expect(window.document.querySelector("[data-action-delta-custom]")).toBeNull();
  });

  it("previews every runtime placeholder with case-insensitive names", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    openCheer(window);
    await vi.waitFor(() => expect(window.document.querySelector('[data-kind="channel.cheer"]')).toHaveAttribute("aria-pressed", "true"));
    fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
    fireEvent.change(window.document.querySelector("[data-extra-kind]") as unknown as HTMLSelectElement,
      { target: { value: "chat_reply" } });

    const offeredNames = [...window.document.querySelectorAll<HTMLButtonElement>("[data-placeholder]")]
      .map((button) => button.dataset.placeholder);
    expect(offeredNames).toContain("message");
    expect(offeredNames).not.toContain("total");
    const template = window.document.querySelector("[data-action-text]") as HTMLInputElement;
    fireEvent.change(template, { target: { value: "{MESSAGE} {AMOUNT}" } });
    expect(window.document.querySelector("[data-text-preview]")).toHaveTextContent("Hallo zusammen! 100");
  });

  it("previews the placeholders of the parsed event, command and hype train included, but no raid category", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
      return Response.json({ rules: [] });
    });
    const window = await mountRules(fetchMock);
    const preview = async (event: string, text: string): Promise<string> => {
      // „progress“ ist ein Gleis der Hype-Train-Linie.
      const line = event === "channel.hype_train.progress" ? "channel.hype_train.begin" : event;
      fireEvent.click(window.document.querySelector(`[data-rule-tabs] [data-event="${line}"]`) as HTMLButtonElement);
      if (line !== event) fireEvent.click(window.document.querySelector(`[data-kind="${event}"]`) as HTMLButtonElement);
      await vi.waitFor(() => expect(window.document.querySelector(`[data-rule-list-event="${event}"]`)).not.toBeNull());
      fireEvent.click(window.document.querySelector("[data-add-always]") as HTMLButtonElement);
      fireEvent.change(window.document.querySelector("[data-extra-kind]") as unknown as HTMLSelectElement,
        { target: { value: "chat_reply" } });
      fireEvent.change(window.document.querySelector("[data-action-text]") as HTMLInputElement, { target: { value: text } });
      return window.document.querySelector("[data-text-preview]")!.textContent ?? "";
    };
    expect(await preview("channel.chat.message", "{command}|{args}")).toContain("!hallo|an alle");
    expect(await preview("channel.hype_train.progress", "{amount}|{total}")).toMatch(/\d+\|\d+/);
    expect(await preview("channel.raid", "{category}|{viewers}")).not.toContain("Spiel");
  });
});

describe("rule preview in the side column", () => {
  const FALLBACK = { ...roundTripRule, id: 99, record_id: "rule-record-99", name: "Sonst", is_fallback: true, position: 9,
    conditions: { v: 1, all: [] as unknown[] }, text_override: null as string | null, always_actions: [] as unknown[],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 4 }] }] as unknown[] };
  const ONE = { ...FALLBACK, id: 77, record_id: "rule-record-77", name: "Eins", is_fallback: false, position: 0, enabled: true,
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }] as unknown[] };
  /** Prüfen lässt sich nur eine Regel mit Bedingungen. */
  const CHECKABLE = { ...ONE, conditions: { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: 5 }] } };
  const alertNamed = (id: number, name: string, text: string) => {
    const alert = sceneAlert({ id, name });
    const main = alert.doc.layers[0]!;
    if (main.type !== "text") throw new Error("Fixture must contain a text layer.");
    main.text = text;
    return alert;
  };
  const ALERTS = [alertNamed(3, "Alert drei", "DREI {name} {event}"), alertNamed(4, "Alert vier", "VIER {name} {event}")];
  const sizes = ["clientWidth", "clientHeight"] as const;
  const original = sizes.map((name) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));

  beforeEach(() => {
    for (const [name, value] of [["clientWidth", 320], ["clientHeight", 180]] as const) {
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get(this: HTMLElement) {
        return this.matches("[data-sidebar-preview]") ? value : 0;
      } });
    }
  });
  afterEach(() => {
    cleanup();
    for (const [index, name] of sizes.entries()) {
      if (original[index]) Object.defineProperty(HTMLElement.prototype, name, original[index]);
      else Reflect.deleteProperty(HTMLElement.prototype, name);
    }
    releasePendingAbortableGates();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  type Answer = (url: URL, init: RequestInit) => Response | Promise<Response | undefined> | undefined;
  function mountPreview(rules: unknown[], { alerts = ALERTS as unknown[], media = [] as unknown[], scene = { w: 1920, h: 1080 }, answer }:
    { alerts?: unknown[] | (() => unknown[]); media?: unknown[]; scene?: { w: number; h: number }; answer?: Answer } = {}) {
    let list = rules as Array<typeof ONE>;
    mountRules(vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const custom = await answer?.(url, init);
      if (custom) return custom;
      const path = url.pathname;
      if (path.endsWith("/alerts")) return Response.json({ alerts: typeof alerts === "function" ? alerts() : alerts });
      if (path.endsWith("/media")) return Response.json({ media });
      if (path.endsWith("/config")) return Response.json({ config: { alert_box: scene } });
      if (path.endsWith("/topfi")) return Response.json({ preview_media_id: null, embed: { subtitles: true },
        scene_place: { x: 60, y: 30, sw: 25 } });
      const single = /\/rules\/(\d+)$/u.exec(path);
      if (single && init.method === "DELETE") {
        list = list.filter((rule) => rule.id !== Number(single[1]));
        return Response.json({});
      }
      if (single && init.method === "PUT") {
        const body = JSON.parse(String(init.body)) as object;
        list = list.map((rule) => rule.id === Number(single[1]) ? { ...rule, ...body, revision: rule.revision + 1 } : rule);
        return Response.json(list.find((rule) => rule.id === Number(single[1])));
      }
      const type = url.searchParams.get("event_type");
      return Response.json({ rules: type ? list.filter((rule) => rule.event_type === type) : list });
    }));
  }

  const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
  const card = () => find("[data-rule-preview-mount]")!;
  const drawn = () => card().querySelector("[data-sidebar-preview-canvas] [data-layer-id=main] span")?.textContent ?? null;
  const caption = () => card().querySelector("[data-sidebar-caption]")?.textContent ?? null;
  const variant = () => card().querySelector("[data-rule-preview-variant]")?.textContent ?? null;
  const force = (value: string) => fireEvent.change(testSetting("[data-force-choice]")!, { target: { value } });
  const select = (id: number) => fireEvent.click(find(`#rules [data-rule-id='${String(id)}'] .rule-info`)!);
  const openType = (type: string) => {
    if (type === "channel.cheer") openCheer(window);
    else fireEvent.click(find(`[data-rule-tabs] [data-event="${type}"]`)!);
  };
  const rename = (name: string) => fireEvent.change(document.getElementById("name")!, { target: { value: name } });
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

  it("previews the first rule, then the fallback rule", async () => {
    const cheer = { ...FALLBACK, id: 98, event_type: "channel.cheer" };
    mountPreview([ONE, { ...ONE, id: 78, name: "Zwei", choices: FALLBACK.choices }, FALLBACK, cheer]);
    await vi.waitFor(() => expect(drawn()).toContain("DREI"));
    expect(caption()).toBe("Alert drei · Vorschau mit Beispielwerten");
    expect(variant()).toBeNull();

    select(78);
    expect(drawn()).toContain("VIER");
    expect(caption()).toBe("Alert vier · Vorschau mit Beispielwerten");
    openType("channel.cheer");
    await vi.waitFor(() => expect(drawn()).toBe("VIER Mara schenkt 100 Bits"));
  });

  it("follows unsaved changes", async () => {
    const choices = [{ weight_pct: 70, actions: [{ type: "alert", alert_id: 3 }] }, { weight_pct: 30, actions: [{ type: "alert", alert_id: 4 }] }];
    mountPreview([{ ...ONE, choices }, FALLBACK]);
    await vi.waitFor(() => expect(drawn()).toContain("DREI"));
    expect(variant()).toBe("Variante 1 von 2 · 70 %");

    fireEvent.change(find("[data-choice-weight]")!, { target: { value: "55" } });
    expect(variant()).toBe("Variante 1 von 2 · 55 %");
    fireEvent.change(find("[data-choice-weight]")!, { target: { value: "0" } });
    expect(variant()).toBe("Variante 2 von 2 · 100 %");
    expect(drawn()).toContain("VIER");
    fireEvent.change(find("[data-choice-weight]")!, { target: { value: "50" } });
    fireEvent.change(find("[data-action-alert]")!, { target: { value: "4" } });
    expect(variant()).toBe("Variante 1 von 2 · 50 %");
    expect(drawn()).toContain("VIER");
    fireEvent.change(find(".satz-own-text input, .satz-own-text textarea")!, { target: { value: "Eigen {name}" } });
    expect(drawn()).toBe("Eigen Raider42");

    discardRules();
    expect(drawn()).toContain("DREI");
    expect(variant()).toBe("Variante 1 von 2 · 70 %");
  });

  it("shows the forced variant, also one that plays nothing", async () => {
    const choices = [{ weight_pct: 75, actions: [{ type: "alert", alert_id: 3 }] }, { weight_pct: 0, actions: [{ type: "alert", alert_id: 4 }] },
      { weight_pct: 25, actions: [{ type: "ignore", count_as: null }] }];
    mountPreview([{ ...ONE, choices }]);
    await vi.waitFor(() => expect(drawn()).toContain("DREI"));
    force("1");
    expect(drawn()).toContain("VIER");
    expect(variant()).toBe("Variante 2 von 3 · 0 %");
    force("2");
    expect(card()).toHaveTextContent("Diese Variante zeigt keinen Alert.");
    expect(variant()).toBe("Variante 3 von 3 · 25 %");
    expect(drawn()).toBeNull();
    force("");
    expect(drawn()).toContain("DREI");
  });

  it("shows nothing for 0 % alert and 100 % nothing", async () => {
    mountPreview([{ ...ONE, choices: [{ weight_pct: 0, actions: [{ type: "alert", alert_id: 3 }] },
      { weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }] }]);
    await vi.waitFor(() => expect(card()).toHaveTextContent("Diese Regel zeigt keinen Alert."));
    expect(variant()).toBe("Variante 2 von 2 · 100 %");
  });

  it("previews the draft of a new rule", async () => {
    mountPreview([{ ...ONE, choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }] }]);
    await vi.waitFor(() => expect(card()).toHaveTextContent("Diese Regel zeigt keinen Alert."));
    fireEvent.click(find("[data-new-rule]")!);
    await vi.waitFor(() => expect(drawn()).toContain("DREI"));
    fireEvent.change(find("[data-action-alert]")!, { target: { value: "4" } });
    expect(drawn()).toContain("VIER");
  });

  it("shows the Topfi preview for a delegated variant", async () => {
    mountPreview([{ ...ONE, event_type: "channel.cheer", choices: [{ weight_pct: 100,
      actions: [{ type: "topfi", fallback_alert_id: 3, after_busy: "fallback" }] }] }]);
    openType("channel.cheer");
    await vi.waitFor(() => expect(card().querySelector("[data-topfi-scene-box]")).not.toBeNull());
    expect(caption()).toBe("Topfi spielt diesen Alert.");
    expect(card()).not.toHaveTextContent("Alert drei");
    expect(card().querySelector("[data-sidebar-preview]")).toBeNull();
  });

  it("uses example values of the rule's event type", async () => {
    const sub = (id: number, kind: string) => ({ ...ONE, id, event_type: "alertwerk.sub",
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: kind }] } });
    mountPreview([{ ...ONE, event_type: "channel.cheer" }, sub(80, "new"), sub(81, "renewal")]);
    openType("channel.cheer");
    await vi.waitFor(() => expect(drawn()).toBe("DREI Mara schenkt 100 Bits"));
    openType("alertwerk.sub");
    await vi.waitFor(() => expect(drawn()).toBe("DREI Mara hat abonniert (Stufe 1)"));
    select(81);
    expect(drawn()).toBe("DREI Mara ist seit 6 Monaten dabei");
  });

  it.each([["rules", "alerts"], ["alerts", "rules"]])("does not preview a blank rule while loading, %s before %s", async (...order) => {
    const finish: Record<string, () => void> = {};
    const gates = Object.fromEntries(order.map((name) => [name, new Promise<void>((resolve) => { finish[name] = resolve; })]));
    mountPreview([{ ...ONE, choices: FALLBACK.choices }], { answer: async (url) => {
      await gates[url.pathname.split("/").at(-1)!];
      return undefined as unknown as Response;
    } });
    await settle();
    expect(card()).toHaveTextContent("Vorschau wird geladen …");
    // Ohne Regeln stünde hier der erste Alert der leeren Regel, ohne Alerts ein angeblich fehlender.
    finish[order[0]!]!();
    await settle();
    expect(card()).toHaveTextContent("Vorschau wird geladen …");
    expect(drawn()).toBeNull();
    finish[order[1]!]!();
    await vi.waitFor(() => expect(drawn()).toContain("VIER"));
    expect(card()).not.toHaveTextContent("Vorschau wird geladen …");
  });

  it.each(["rules", "alerts", "media", "config"])("says so when %s cannot be loaded", async (resource) => {
    mountPreview([ONE], { answer: (url) => url.pathname.endsWith(`/${resource}`)
      ? Response.json({ error: "network_error" }, { status: 500 }) : undefined });
    await vi.waitFor(() => expect(card()).toHaveTextContent("Die Vorschau ist nicht verfügbar."));
    expect(drawn()).toBeNull();
  });

  it("reports a deleted alert", async () => {
    mountPreview([{ ...ONE, choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 12 }] }] }]);
    await vi.waitFor(() => expect(card()).toHaveTextContent("Der Alert dieser Regel fehlt."));
    expect(drawn()).toBeNull();
    expect(card()).not.toHaveTextContent("Alert drei");
  });

  it("shows the frame in the ratio of the scene", async () => {
    mountPreview([ONE], { scene: { w: 1080, h: 1920 } });
    await vi.waitFor(() => expect(drawn()).toContain("DREI"));
    expect(find("[data-sidebar-preview]")!.style.aspectRatio).toBe("1080 / 1920");
  });

  it("does not draw the alert again while typing in other fields", async () => {
    const alert = alertNamed(3, "Alert drei", "DREI");
    const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
    alert.doc.layers = [{ id: "clip", name: "Clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1,
      enter: none, exit: none, states: ["normal"], media_id: 5, audio: false, loop: false, fit: "cover" }];
    mountPreview([ONE], { alerts: [alert], media: [{ id: 5, kind: "video", url: "/m/5", duration_ms: 1_000 }] });
    const video = () => card().querySelector("video");
    await vi.waitFor(() => expect(video()).not.toBeNull());
    const before = video();
    rename("Neuer Name");
    fireEvent.click(document.getElementById("add-condition")!);
    // Der Alert hat keinen Haupttext, der eigene Text ändert die Szene also nicht.
    fireEvent.change(find(".satz-own-text input, .satz-own-text textarea")!, { target: { value: "Eigener Text" } });
    expect(video()).toBe(before);
  });

  describe("variant and text of the check", () => {
    const NOTHING_OR_B = [{ weight_pct: 50, actions: [{ type: "ignore", count_as: null }] },
      { weight_pct: 50, actions: [{ type: "alert", alert_id: 4 }] }];
    const checkBody = vi.fn();
    function mountCheck(rule: object, reply: object, rules: object[] = []) {
      checkBody.mockClear();
      mountPreview([rule, ...rules], { answer: async (url, init) => {
        if (!url.pathname.endsWith("/preview")) return undefined;
        checkBody.mockImplementation(() => init.body);
        return Response.json(reply);
      } });
    }
    const sentBody = () => JSON.parse(String(checkBody() ?? "{}")) as Record<string, unknown>;
    const text = () => find("[data-rule-text]")?.textContent ?? null;

    it("checks the variant the preview shows and leaves the caption alone", async () => {
      mountCheck({ ...CHECKABLE, choices: NOTHING_OR_B }, { matched: true, conditions: [], text: "VIER Mara" });
      await vi.waitFor(() => expect(variant()).toBe("Variante 2 von 2 · 50 %"));
      await openRuleCheck();
      expect(sentBody().force_choice).toBe(1);
      expect(text()).toBe("Text im Alert: „VIER Mara“");
      expect(caption()).toBe("Alert vier · Vorschau mit Beispielwerten");
    });

    it("checks the forced variant and says that it plays nothing", async () => {
      mountCheck({ ...CHECKABLE, choices: NOTHING_OR_B }, { matched: true, conditions: [], text: null, plan: { actions: [] } });
      await vi.waitFor(() => expect(variant()).toBe("Variante 2 von 2 · 50 %"));
      force("0");
      await openRuleCheck();
      expect(sentBody().force_choice).toBe(0);
      expect(find("[data-rule-verdict]")).toHaveTextContent("spielt in dieser Variante aber nichts ab.");
      expect(text()).toBeNull();
      expect(card()).toHaveTextContent("Diese Variante zeigt keinen Alert.");
    });

    it("sends no variant for a rule without variants, and a test stays random", async () => {
      mountCheck({ ...CHECKABLE, choices: [], always_actions: [{ type: "alert", alert_id: 3 }] }, { matched: true, conditions: [], text: "DREI" });
      await ruleAnswered();
      expect(checkBody()).toBeDefined();
      expect(sentBody()).not.toHaveProperty("force_choice");
    });

    it("does not send a random test with a fixed variant", async () => {
      const bodies: Array<Record<string, unknown>> = [];
      mountPreview([{ ...ONE, choices: NOTHING_OR_B }], { answer: async (url, init) => {
        if (!url.pathname.endsWith("/test")) return undefined;
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Response.json({});
      } });
      await vi.waitFor(() => expect(find("[data-rule-test-send]")).toBeEnabled());
      fireEvent.click(find("[data-rule-test-send]")!);
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).not.toHaveProperty("force_choice");
    });
  });

  describe("special cases of the preview", () => {
    const aiAlert = () => {
      const alert = alertNamed(3, "Alert drei", "DREI {name}");
      alert.doc.ai = { enabled: true, prompt: "Begrüße {name}" };
      return alert;
    };
    const note = () => card().querySelector<HTMLElement>("[data-rule-preview-ai-note]");

    it("explains that the AI text wins over the own text", async () => {
      mountPreview([{ ...ONE, text_override: null }], { alerts: [aiAlert()] });
      await vi.waitFor(() => expect(drawn()).toContain("Ihr kommt direkt"));
      // Die Zeile ist reserviert, aber leer, solange es nichts zu sagen gibt: Die Testzeile springt nicht.
      expect(note()?.getAttribute("aria-hidden")).toBe("true");
      fireEvent.change(find(".satz-own-text input, .satz-own-text textarea")!, { target: { value: "Eigen {name}" } });
      expect(note()?.hasAttribute("aria-hidden")).toBe(false);
      expect(note()).toHaveTextContent("Dieser Alert zeigt KI-Text. Der eigene Text erscheint nur, wenn die KI ausfällt.");
      expect(drawn()).toContain("Ihr kommt direkt");
    });

    it("keeps quiet without AI", async () => {
      mountPreview([{ ...ONE, text_override: "Eigen {name}" }]);
      await vi.waitFor(() => expect(drawn()).toBe("Eigen Raider42"));
      expect(note()).toBeNull();
    });

    const neutralAlert = () => {
      const alert = alertNamed(3, "Alert drei", "DREI {name}");
      for (const layer of alert.doc.layers) layer.states = ["normal", "neutral"];
      return alert;
    };
    it.each([
      ["anonymous cheers", "channel.cheer", "twitch.is_anonymous"],
      ["blocked viewers", "channel.cheer", "ctx.blocked"],
      ["blocked raiders", "channel.raid", "ctx.blocked"]
    ])("shows the neutral scene for %s", async (_label, type, field) => {
      mountPreview([{ ...ONE, event_type: type, text_override: "Eigen {name}",
        conditions: { v: 1, all: [{ field, op: "eq", value: true }] } }], { alerts: [neutralAlert()] });
      if (type !== "channel.raid") openType(type);
      await vi.waitFor(() => expect(drawn()).not.toBeNull());
      expect(drawn()).toBe("DREI");
    });

    it.each([
      ["anonymous = no", "channel.cheer", { field: "twitch.is_anonymous", op: "eq", value: false }],
      ["anonymous on a gift", "channel.subscription.gift", { field: "twitch.is_anonymous", op: "eq", value: true }],
      ["blocked <> yes", "channel.raid", { field: "ctx.blocked", op: "neq", value: true }]
    ])("keeps the normal scene for %s", async (_label, type, condition) => {
      mountPreview([{ ...ONE, event_type: type, text_override: "Eigen {name}", conditions: { v: 1, all: [condition] } }],
        { alerts: [neutralAlert()] });
      if (type !== "channel.raid") openType(type);
      await vi.waitFor(() => expect(drawn()).toContain("Eigen"));
    });
  });

  describe("forced variant after other changes", () => {
    const TWO = [{ weight_pct: 60, actions: [{ type: "alert", alert_id: 3 }] }, { weight_pct: 40, actions: [{ type: "alert", alert_id: 4 }] }];
    it("resets after deleting the rule", async () => {
      const confirm = vi.fn(() => true);
      vi.stubGlobal("confirm", confirm);
      mountPreview([{ ...ONE, choices: TWO }, { ...ONE, id: 78, name: "Zwei", choices: TWO }]);
      await vi.waitFor(() => expect(variant()).toBe("Variante 1 von 2 · 60 %"));
      force("1");
      expect(variant()).toBe("Variante 2 von 2 · 40 %");
      fireEvent.click(find("#rules [data-rule-id='77'] [aria-label='Regel löschen']")!);
      await vi.waitFor(() => expect(find("#rules [data-rule-id='77']")).toBeNull());
      await vi.waitFor(() => expect(variant()).toBe("Variante 1 von 2 · 60 %"));
      expect(testSetting<HTMLSelectElement>("[data-force-choice]")!.value).toBe("");
      // Ohne Stream und ohne Entwurf keine Rückfrage, dafür „Rückgängig“ in der Meldung.
      expect(confirm).not.toHaveBeenCalled();
    });

    it("resets after a template", async () => {
      mountPreview([{ ...ONE, event_type: "alertwerk.sub", choices: TWO }]);
      openType("alertwerk.sub");
      await vi.waitFor(() => expect(variant()).toBe("Variante 1 von 2 · 60 %"));
      force("1");
      expect(variant()).toBe("Variante 2 von 2 · 40 %");
      fireEvent.click(find("[data-rule-template]")!);
      fireEvent.click(find('[data-template-kind="Topfi teilweise"]')!);
      await vi.waitFor(() => expect(variant()).toBe("Variante 1 von 2 · 30 %"));
      expect(testSetting<HTMLSelectElement>("[data-force-choice]")!.value).toBe("");
    });
  });

  it("checks again when the shown alert changes, not when it is only loaded again", async () => {
    let revision = 3;
    let checks = 0;
    const shown = () => [{ ...ALERTS[0]!, revision }, ALERTS[1]!];
    mountPreview([CHECKABLE], { alerts: shown, answer: (url) => url.pathname.endsWith("/preview")
      ? Response.json({ matched: true, conditions: [], text: "GEPRÜFT " + String(checks += 1) }) : undefined });
    const reload = () => act(async () => { await queryClient.invalidateQueries({ queryKey: keys.alerts("1234") }); });
    await openRuleCheck();
    expect(checks).toBe(2);
    await reload();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
    expect(checks).toBe(2);
    revision = 4;
    await reload();
    await vi.waitFor(() => expect(find("[data-rule-text]")).toHaveTextContent("GEPRÜFT 3"));
  });

  describe("the answer beside the test values", () => {
    const CHOICES = [{ weight_pct: 60, actions: [{ type: "alert", alert_id: 3 }] }, { weight_pct: 40, actions: [{ type: "alert", alert_id: 4 }] }];
    const checked = { matched: true, conditions: [{ field: "twitch.viewers", matched: true }], text: "GEPRÜFT" };
    const busy = () => find("[data-rule-answer]")?.getAttribute("aria-busy");

    it("is out of date after every change and checked again by itself", async () => {
      vi.stubGlobal("confirm", () => true);
      let checks = 0;
      mountPreview([{ ...CHECKABLE, choices: CHOICES }, { ...CHECKABLE, id: 78, name: "Zwei", position: 1 }, FALLBACK],
        { answer: (url) => { if (!url.pathname.endsWith("/preview")) return undefined; checks += 1; return Response.json(checked); } });
      const again = async (text: string, count: number) => {
        expect(busy()).toBe("true");
        expect(await ruleAnswered()).toBe(text);
        expect(checks).toBe(count);
      };
      await vi.waitFor(() => expect(drawn()).toContain("DREI"));
      await again("würde greifen", 1);
      force("1");
      // Bis zur Antwort steht das alte Ergebnis noch da, aber nicht als aktuelles: Uhr statt Haken.
      expect(ruleAnswer()).toBe("würde greifen");
      expect(find("[data-rule-answer] [data-tone]")!.dataset.tone).toBe("note");
      await again("würde greifen", 2);
      expect(find("[data-rule-answer] [data-tone]")!.dataset.tone).toBe("yes");
      rename("Anders");
      await again("würde greifen", 3);
      discardRules();
      await again("würde greifen", 4);
      select(78);
      expect(ruleAnswer()).toBe("wird geprüft …");
      await again("würde greifen, wenn keine Regel darüber passt", 5);
      // Auch ohne Klick in den Editor: Schalter in der Liste, dann Löschen der gewählten Regel.
      fireEvent.click(find("#rules [data-rule-id='78'] .rule-toggle")!);
      await vi.waitFor(() => expect(ruleAnswer()).toBe("ist aus, würde sonst greifen, wenn keine Regel darüber passt"), { timeout: 3_000 });
      fireEvent.click(find("#rules [data-rule-id='78'] [aria-label='Regel löschen']")!);
      await vi.waitFor(() => expect(find("#rules [data-rule-id='78']")).toBeNull());
      expect(await ruleAnswered()).toBe("würde greifen");
    });

    function lateCheck(first: () => Response) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let calls = 0;
      mountPreview([{ ...CHECKABLE, choices: CHOICES }], { answer: async (url) => {
        if (!url.pathname.endsWith("/preview")) return undefined as unknown as Response;
        calls += 1;
        if (calls > 1) return Response.json(checked);
        await gate;
        return first();
      } });
      return { release: () => release(), calls: () => calls };
    }

    it.each([
      ["result", () => Response.json({ ...checked, matched: false })],
      ["error", () => Response.json({ error: "boom" }, { status: 500 })]
    ])("ignores a late %s after switching the variant", async (_label, reply) => {
      const { release, calls } = lateCheck(reply);
      await vi.waitFor(() => expect(calls()).toBe(1));
      force("1");
      release();
      await settle();
      expect(ruleAnswer()).toBe("wird geprüft …");
      expect(await ruleAnswered()).toBe("würde greifen");
      expect(calls()).toBe(2);
    });

    it("ignores a late result after the rule was switched off", async () => {
      const late = lateCheck(() => Response.json({ ...checked, matched: false }));
      await vi.waitFor(() => expect(late.calls()).toBe(1));
      fireEvent.click(find("#rules [data-rule-id='77'] .rule-toggle")!);
      await vi.waitFor(() => expect(find("#rules [data-rule-id='77'] .rule-toggle")).toHaveAttribute("aria-checked", "false"));
      late.release();
      await vi.waitFor(() => expect(ruleAnswer()).toBe("ist aus, würde sonst greifen"), { timeout: 3_000 });
    });
  });
});

describe("own test values of a rule", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  type Body = Record<string, unknown> & { fields: Record<string, unknown> };
  const RAID = { ...roundTripRule, enabled: true, text_override: null,
    conditions: { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: 50 }] },
    always_actions: [{ type: "chat_reply", mode: "fixed", text: "{name} bringt {viewers}" }],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }] };
  const SECOND = { ...RAID, id: 78, record_id: "rule-record-78", name: "Zweite", position: 1 };
  const SUB = { ...RAID, id: 79, record_id: "rule-record-79", event_type: "alertwerk.sub", include_gifts: true,
    conditions: { v: 1, all: [] }, always_actions: [{ type: "chat_reply", mode: "fixed", text: "{name}|{months}|{message}|{total}" }] };

  const TIER_SUB = { ...SUB, id: 81, record_id: "rule-record-81", name: "Stufe 1", position: 1,
    conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "1000" }] } };
  const PLAIN = { ...RAID, id: 82, record_id: "rule-record-82", name: "Schlicht", position: 2,
    conditions: { v: 1, all: [] }, always_actions: [] };

  let rules: Array<Record<string, unknown>> = [];
  let testReply: (() => Response) | undefined;

  function mount(check?: () => Promise<Response>, initial: typeof rules = [RAID, SECOND, SUB, TIER_SUB]) {
    rules = initial;
    testReply = undefined;
    const sent: Array<{ path: string; body: Body }> = [];
    mountRules(async (input, init = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (init.method === "DELETE") {
        rules = rules.filter((rule) => !url.pathname.endsWith(`/rules/${String(rule.id)}`));
        return Response.json({ ok: true });
      }
      if (init.method === "POST" && url.pathname.endsWith("/rules")) {
        const created = { ...RAID, ...JSON.parse(String(init.body)) as object, id: 90, record_id: "rule-record-90", position: 2, revision: 1 };
        rules = [...rules, created];
        return Response.json(created, { status: 201 });
      }
      if (init.method === "POST") {
        sent.push({ path: url.pathname.split("/").at(-1)!, body: JSON.parse(String(init.body)) as Body });
        if (url.pathname.endsWith("/preview")) {
          return check?.() ?? Response.json({ matched: true, conditions: [], text: "GEPRÜFT" });
        }
        return testReply?.() ?? Response.json({ ok: true });
      }
      if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [sceneAlert({ id: 3, name: "Alert 3" })] });
      if (url.pathname.includes("/media")) return Response.json({ media: [] });
      if (url.pathname.endsWith("/users/lookup")) return Response.json({ users: [], not_found: [] });
      if (url.pathname.endsWith("/config")) return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
      const type = url.searchParams.get("event_type");
      return Response.json({ rules: rules.filter((rule) => !type || rule.event_type === type) });
    });
    return sent;
  }
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const facts = () => find("[data-test-summary]").textContent;
  const chatPreview = () => find("[data-always-actions] [data-text-preview]").textContent;
  const button = (name: string) => within(document.body).getByRole("button", { name });
  const openValues = () => fireEvent.click(find("[data-test-summary]"));
  const dialog = () => within(document.body).getByRole("dialog");
  const type = (role: "textbox" | "slider", name: RegExp, value: string) =>
    fireEvent.change(within(dialog()).getByRole(role, { name }), { target: { value } });
  const done = () => fireEvent.submit(dialog().querySelector("form")!);
  async function open(id: number, line?: string) {
    if (line) fireEvent.click(find(`[data-rule-tabs] [data-event="${line}"]`));
    await vi.waitFor(() => expect(find(`#rules [data-rule-id='${String(id)}']`)).not.toBeNull());
    fireEvent.click(find(`#rules [data-rule-id='${String(id)}'] .rule-info`));
    await vi.waitFor(() => expect(find("[data-rule-test-send]")).toBeEnabled());
  }
  const last = (sent: Array<{ path: string; body: Body }>, path: string) => sent.filter((item) => item.path === path).at(-1)?.body;
  async function checkAndSend(sent: Array<{ path: string; body: Body }>) {
    await ruleAnswered();
    const before = sent.length;
    fireEvent.click(find("[data-rule-test-send]"));
    await vi.waitFor(() => expect(sent).toHaveLength(before + 1));
    await vi.waitFor(() => expect(find("[data-rule-test-send]")).toBeEnabled());
    return { checked: last(sent, "preview")!, played: last(sent, "test")! };
  }

  it("shows the derived values as preset and sends own ones to check and test", async () => {
    const sent = mount();
    await open(77);
    expect(facts()).toBe("Raider42 · 50 Zuschauer");
    openValues();
    expect(within(dialog()).getByRole("slider", { name: /Zuschauer/u })).toHaveValue("50");
    type("textbox", /Name/u, "Kim");
    type("slider", /Zuschauer/u, "64");
    done();
    expect(facts()).toBe("Kim · 64 Zuschauer");
    expect(chatPreview()).toBe("Kim bringt 64");
    const { checked, played } = await checkAndSend(sent);
    expect(played.fields).toEqual({ from_broadcaster_user_name: "Kim", viewers: 64 });
    expect(checked.fields).toEqual(played.fields);
  });

  it("goes back to the preset on reset and for another rule", async () => {
    mount();
    await open(77);
    const change = () => { openValues(); type("textbox", /Name/u, "Kim"); };
    change();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Zurücksetzen" }));
    done();
    expect(facts()).toBe("Raider42 · 50 Zuschauer");
    change();
    done();
    await open(78);
    expect(facts()).toBe("Raider42 · 50 Zuschauer");
    await open(77);
    expect(facts()).toBe("Raider42 · 50 Zuschauer");
  });

  describe("when the same rule is opened again", () => {
    const setName = () => { openValues(); type("textbox", /Name/u, "Kim"); done(); };

    it("keeps the own values, from the list and from the plan", async () => {
      mount();
      await open(77);
      setName();
      fireEvent.click(find("[data-pane-back]"));
      await open(77);
      expect(facts()).toMatch(/^Kim · /u);
      fireEvent.click(button("Linienplan"));
      await vi.waitFor(() => expect(find("[data-rule-stop='77']")).not.toBeNull());
      fireEvent.click(find("[data-rule-stop='77']"));
      await vi.waitFor(() => expect(find("[data-rule-test-send]")).toBeEnabled());
      expect(facts()).toMatch(/^Kim · /u);
      await open(78);
      await open(77);
      expect(facts()).toBe("Raider42 · 50 Zuschauer");
    });

    it("keeps those of a rule nobody has chosen yet", async () => {
      mount();
      await vi.waitFor(() => expect(find<HTMLTextAreaElement>("#name").value).toBe("Round trip"));
      setName();
      await open(77);
      expect(facts()).toMatch(/^Kim · /u);
    });

    it("keeps those of a new rule until it is another draft", async () => {
      mount();
      await open(77);
      fireEvent.click(find("[data-new-rule]"));
      setName();
      fireEvent.change(find("#name"), { target: { value: "Frisch" } });
      fireEvent.click(find("[data-new-rule]"));
      expect(find<HTMLTextAreaElement>("#name").value).toBe("Frisch");
      expect(facts()).toMatch(/^Kim · /u);
      await open(77);
      expect(facts()).toBe("Raider42 · 50 Zuschauer");
    });

    it("drops those of a discarded new rule with the next new one", async () => {
      mount();
      await open(77);
      fireEvent.click(find("[data-new-rule]"));
      fireEvent.change(find("#name"), { target: { value: "Frisch" } });
      setName();
      discardRules();
      fireEvent.click(find("[data-new-rule]"));
      expect(find<HTMLTextAreaElement>("#name").value).not.toBe("Frisch");
      expect(facts()).toBe("Raider42 · 5 Zuschauer");
    });
  });

  it("follows the conditions again after choosing the preset kind", async () => {
    mount();
    await open(79, "alertwerk.sub");
    openValues();
    const kind = (name: string) => within(dialog()).getByRole("radio", { name });
    fireEvent.click(kind("Resub"));
    fireEvent.click(kind("Neuer Sub"));
    rules = rules.map((rule) => rule.id === 79 ? { ...rule, revision: 5,
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }] } } : rule);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: keys.rules("1234") }); });
    await vi.waitFor(() => expect(kind("Resub")).toBeChecked());
    expect(facts()).toBe("Mara · Resub · Stufe 1 · 6 Monate");
  });

  describe("when the shown rule changes by itself", () => {
    const setName = () => { openValues(); type("textbox", /Name/u, "Kim"); done(); };
    const shownRule = () => find<HTMLTextAreaElement>("#name").value;
    const reload = () => act(async () => { await queryClient.invalidateQueries({ queryKey: keys.rules("1234") }); });

    it("goes back to the preset after the rule was deleted elsewhere", async () => {
      mount();
      await open(77);
      setName();
      rules = [SECOND, SUB];
      await reload();
      await vi.waitFor(() => expect(shownRule()).toBe("Zweite"));
      expect(facts()).toBe("Raider42 · 50 Zuschauer");
    });

    it("closes the open window with the rule that is gone, not with another one", async () => {
      mount();
      await open(77);
      openValues();
      type("textbox", /Name/u, "Kim");
      rules = [RAID, SUB];
      await reload();
      await vi.waitFor(() => expect(find("#rules [data-rule-id='78']")).toBeNull());
      expect(within(dialog()).getByRole("textbox", { name: /Name/u })).toHaveValue("Kim");
      rules = [SECOND, SUB];
      await reload();
      await vi.waitFor(() => expect(shownRule()).toBe("Zweite"));
      expect(find("dialog")).toBeNull();
    });

    it("goes back to the preset when another rule moves up and none was chosen", async () => {
      mount();
      await vi.waitFor(() => expect(shownRule()).toBe("Round trip"));
      setName();
      expect(facts()).toMatch(/^Kim · /u);
      rules = [SECOND, RAID, SUB];
      await reload();
      await vi.waitFor(() => expect(shownRule()).toBe("Zweite"));
      expect(facts()).toBe("Raider42 · 50 Zuschauer");
    });

    it("keeps the values of the open rule when another one is deleted, not when it is itself", async () => {
      mount();
      await open(77);
      setName();
      const remove = async (id: number) => {
        fireEvent.click(find(`#rules [data-rule-id='${String(id)}'] [aria-label='Regel löschen']`));
        await vi.waitFor(() => expect(find(`#rules [data-rule-id='${String(id)}']`)).toBeNull());
      };
      rules = [...rules, { ...SECOND, id: 80, record_id: "rule-record-80", name: "Dritte", position: 2 }];
      await reload();
      await remove(78);
      expect(shownRule()).toBe("Round trip");
      expect(facts()).toMatch(/^Kim · /u);
      await remove(77);
      await vi.waitFor(() => expect(shownRule()).toBe("Dritte"));
      expect(facts()).toBe("Raider42 · 50 Zuschauer");
    });

    it("keeps the values of a new rule when it is saved", async () => {
      mount();
      await open(77);
      fireEvent.click(find("[data-new-rule]"));
      fireEvent.change(find("#name"), { target: { value: "Frisch" } });
      setName();
      openValues();
      saveRules();
      await vi.waitFor(() => expect(find<HTMLInputElement>("#rule-id").value).toBe("90"));
      expect(facts()).toMatch(/^Kim · /u);
      expect(within(dialog()).getByRole("textbox", { name: /Name/u })).toHaveValue("Kim");
    });
  });

  it("follows the test values without a click and drops a check they overtook", async () => {
    let late!: (response: Response) => void;
    const reply = (matched: boolean) => Response.json({ matched, conditions: [{ field: "twitch.viewers", matched }], text: null });
    const answers = [Promise.resolve(reply(true)), new Promise<Response>((resolve) => { late = resolve; }), Promise.resolve(reply(false))];
    const sent = mount(() => answers.shift()!);
    await open(77);
    expect(await ruleAnswered()).toBe("würde greifen");
    openValues();
    type("slider", /Zuschauer/u, "60");
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    type("slider", /Zuschauer/u, "20");
    await act(async () => { late(reply(true)); await Promise.resolve(); });
    expect(find("[data-rule-answer]")).toHaveAttribute("aria-busy", "true");
    expect(await ruleAnswered()).toBe("greift nicht: ab 50 Zuschauern");
    expect(sent.map(({ body }) => body.fields.viewers)).toEqual([50, 60, 20]);
  });

  it("asks once for several quick changes, never without one, and leaves the focus where it is", async () => {
    const sent = mount();
    await open(77);
    await ruleAnswered();
    expect(sent).toHaveLength(1);
    const name = find("#name");
    act(() => name.focus());
    for (const value of ["N", "Ne", "Neu"]) fireEvent.change(name, { target: { value } });
    await ruleAnswered();
    expect(name).toHaveFocus();
    expect(find("[data-rule-verdict]")).toBeNull();
    // Neu geladene, unveränderte Regeln sind keine Änderung.
    await act(async () => { await queryClient.invalidateQueries({ queryKey: keys.rules("1234") }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
    expect(sent.map(({ body }) => (body.draft as { name?: string } | undefined)?.name)).toEqual([undefined, "Neu"]);
  });

  describe("what is only read while the details are open", () => {
    const counted = (matched: number) => Response.json({ matched: true, conditions: [], text: null,
      history: { limit: 200, checked: 40, matched, unknown: 0 } });
    const history = () => find("[data-rule-history]")?.textContent ?? null;
    const asked = (sent: Array<{ body: Body }>) => sent.map(({ body }) => body.history);

    it("compares with real events once on opening and with every new state while open", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let calls = 0;
      const sent = mount(async () => {
        calls += 1;
        if (calls === 2) await gate;
        return calls === 1 ? Response.json({ matched: true, conditions: [], text: null }) : counted(calls);
      });
      await open(77);
      await ruleAnswered();
      expect(asked(sent)).toEqual([false]);

      fireEvent.click(find("[data-rule-check]"));
      expect(history()).toBe("Echte Ereignisse: wird geprüft …");
      // Das Ergebnis selbst gilt weiter.
      expect(ruleAnswer()).toBe("würde greifen");
      expect(find("[data-rule-answer]")).toHaveAttribute("aria-busy", "false");
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      release();
      await vi.waitFor(() => expect(history()).toBe("2 von 40 hätten gepasst"));
      expect(asked(sent)).toEqual([false, undefined]);

      fireEvent.change(find("#name"), { target: { value: "Neu" } });
      expect(history()).toBe("Echte Ereignisse: wird geprüft …");
      await vi.waitFor(() => expect(history()).toBe("3 von 40 hätten gepasst"), { timeout: 3_000 });
      expect(asked(sent)).toEqual([false, undefined, undefined]);

      // Zuklappen fragt nichts, danach wird wieder ohne Vergleich geprüft; jedes Aufklappen fragt frisch.
      fireEvent.click(find("[data-rule-check]"));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
      expect(sent).toHaveLength(3);
      fireEvent.change(find("#name"), { target: { value: "Neuer" } });
      await ruleAnswered();
      fireEvent.click(find("[data-rule-check]"));
      await vi.waitFor(() => expect(history()).toBe("5 von 40 hätten gepasst"));
      expect(asked(sent)).toEqual([false, undefined, undefined, false, undefined]);
    });
  });

  it.each([["with", 1], ["without", 0]])("checks again when the stream starts, %s a condition that depends on it", async (label, more) => {
    const live = { field: "ctx.is_live", op: "eq", value: true };
    const sent = mount(undefined, [label === "with" ? { ...RAID, conditions: { v: 1, all: [live] } } : RAID]);
    const status = async (live_since: number | null) => {
      act(() => { queryClient.setQueryData(keys.status("1234"), { live_since }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
    };
    await open(77);
    await status(null);
    await ruleAnswered();
    expect(sent).toHaveLength(1);
    await status(1_000);
    expect(sent).toHaveLength(1 + more);
    // Ein anderer Zeitpunkt desselben Streams ändert nichts.
    await status(2_000);
    expect(sent).toHaveLength(1 + more);
    await status(null);
    expect(sent).toHaveLength(1 + 2 * more);
  });

  it("checks again when the alert that stands in for Topfi changed", async () => {
    const sent = mount(undefined, [{ ...RAID, choices: [{ weight_pct: 100,
      actions: [{ type: "topfi", fallback_alert_id: 3, after_busy: "fallback" }] }] }]);
    await open(77);
    await ruleAnswered();
    expect(sent).toHaveLength(1);
    act(() => { queryClient.setQueryData(keys.alerts("1234"), { alerts: [sceneAlert({ id: 3, name: "Alert 3", revision: 99 })] }); });
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 3_000 });
  });

  it("stays quiet when a check fails and tries again on a click", async () => {
    const answers = [Response.json({ error: "boom" }, { status: 500 }), Response.json({ matched: true, conditions: [] }),
      Response.json({ error: "validation_failed", fields: [{ field: "choices", code: "weights_sum" }] }, { status: 400 })];
    const sent = mount(() => Promise.resolve(answers.shift()!));
    await open(77);
    expect(await ruleAnswered()).toBe("nicht prüfbar");
    const retry = find("[data-rule-check]");
    expect(retry.title).toBe("Die Regel konnte nicht geprüft werden. Klicken, um es erneut zu versuchen.");
    act(() => retry.focus());
    fireEvent.click(retry);
    expect(await ruleAnswered()).toBe("würde greifen");
    expect(find("[data-rule-check]")).toHaveFocus();
    expect(find("[data-rule-verdict]")).toBeNull();
    fireEvent.change(find("#name"), { target: { value: "Neu" } });
    expect(await ruleAnswered()).toBe("Entwurf unvollständig");
    expect(find("[data-rule-check]")).toBeNull();
    fireEvent.change(find("#name"), { target: { value: " " } });
    expect(ruleAnswer()).toBe("Zum Prüfen fehlt ein Name");
    expect(sent).toHaveLength(3);
    expect(find("[data-toast]")?.textContent ?? "").toBe("");
  });

  it("opens the test values from one place only and gives the focus back to it", async () => {
    mount();
    await open(77);
    expect(document.querySelectorAll("[data-rule-test-bar] [aria-haspopup=dialog]")).toHaveLength(1);
    const values = button("Testwerte einstellen für „Round trip“: Raider42 · 50 Zuschauer");
    expect(values).toBe(find("[data-test-summary]"));
    expect(values.querySelector("svg")).not.toBeNull();
    fireEvent.click(values);
    done();
    expect(find("dialog")).toBeNull();
    expect(values).toHaveFocus();
  });

  it("checks a changed draft with own values and keeps the test locked", async () => {
    const sent = mount();
    await open(77);
    openValues();
    type("slider", /Zuschauer/u, "64");
    done();
    fireEvent.change(find("#name"), { target: { value: "Neu" } });
    expect(find("[data-rule-test-send]")).toBeDisabled();
    await ruleAnswered();
    expect(sent.at(-1)!.body).toMatchObject({ draft: { name: "Neu" }, fields: { viewers: 64 } });
  });

  it.each([["without", 79], ["with", 81]])("plays a sub rule %s conditions as a resub, a new sub or a gift", async (_label, id) => {
    const sent = mount();
    await open(id, "alertwerk.sub");
    if (id === 79) expect(ruleAnswer()).toBe("greift immer");
    // Ohne Bedingungen ist die Antwort klar und nichts zu prüfen, dann wird nur abgespielt.
    const play = async () => {
      if (id === 81) {
        const both = await checkAndSend(sent);
        expect(both.checked.fields).toEqual(both.played.fields);
        return both;
      }
      const before = sent.length;
      fireEvent.click(find("[data-rule-test-send]"));
      await vi.waitFor(() => expect(sent).toHaveLength(before + 1));
      await vi.waitFor(() => expect(find("[data-rule-test-send]")).toBeEnabled());
      return { checked: undefined, played: last(sent, "test")! };
    };
    openValues();
    const kind = (name: string) => within(dialog()).getByRole("radio", { name });
    expect(kind("Neuer Sub")).toBeChecked();
    expect(within(dialog()).queryByRole("slider", { name: /Monate/u })).toBeNull();
    fireEvent.click(kind("Resub"));
    type("slider", /Monate/u, "12");
    type("textbox", /Nachricht/u, "Ein Jahr!");
    expect(facts()).toBe("Mara · Resub · Stufe 1 · 12 Monate · „Ein Jahr!“");
    expect(chatPreview()).toBe("Mara|12|Ein Jahr!|");
    const resub = await play();
    expect(resub.played).toMatchObject({ type: "channel.subscription.message",
      fields: { "ctx.sub_kind": "renewal", cumulative_months: 12, "ctx.sub_months": 12, "message.text": "Ein Jahr!" } });

    fireEvent.click(kind("Neuer Sub"));
    expect(within(dialog()).queryByRole("textbox", { name: /Nachricht/u })).toBeNull();
    expect(chatPreview()).toBe("Mara|1||");
    const fresh = await play();
    expect(fresh.played).toMatchObject({ type: "channel.subscribe", fields: { "ctx.sub_kind": "new", "ctx.sub_months": 1 } });
    expect(Object.keys(fresh.played.fields).filter((key) => /^message|cumulative|streak/u.test(key))).toEqual([]);

    fireEvent.click(kind("Resub"));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Zurücksetzen" }));
    expect(kind("Neuer Sub")).toBeChecked();
    done();

    fireEvent.click(testSetting('[data-test-as="gift"]')!);
    expect(within(dialog()).queryByRole("radio", { name: "Resub" })).toBeNull();
    type("slider", /Anzahl Subs/u, "20");
    done();
    expect(chatPreview()).toBe("Mara|||20");
    const gift = await play();
    if (gift.checked) expect(gift.checked).toMatchObject({ as: "gift", fields: { total: 20 } });
    expect(gift.played).toMatchObject({ type: "channel.subscription.gift", fields: { total: 20 } });
  });

  describe("extra actions and the answer", () => {
    const select = (id: number) => fireEvent.click(find(`#rules [data-rule-id='${String(id)}'] .rule-info`));
    const extras = () => testSetting("[data-run-actions]");
    const removeCondition = () => fireEvent.click(find("#conditions [aria-label='Bedingung entfernen']"));

    it("offers the box only for a rule with extra actions and never runs them from a hidden one", async () => {
      const confirm = vi.fn(() => true);
      vi.stubGlobal("confirm", confirm);
      const sent = mount(undefined, [RAID, PLAIN]);
      await open(77);
      expect(extras()).toHaveAccessibleDescription("Chat, Discord, OBS-Szene, Zähler. Der Alert spielt immer.");
      fireEvent.click(extras()!);
      fireEvent.click(find("[data-rule-test-send]"));
      await vi.waitFor(() => expect(last(sent, "test")).toMatchObject({ run_fx: true }));
      expect(confirm).toHaveBeenCalledExactlyOnceWith("Die Zusatzaktionen wirken echt, etwa im Chat oder in Discord. Test senden?");
      await open(82);
      expect(extras()).toBeNull();
      fireEvent.click(find("[data-rule-test-send]"));
      await vi.waitFor(() => expect(last(sent, "test")).toMatchObject({ run_fx: false, force_rule_id: 82 }));
      expect(confirm).toHaveBeenCalledOnce();
      // Zurück an der ersten Regel steht der Haken noch.
      select(77);
      expect(extras()).toBeChecked();
    });

    it("runs and asks about extra actions only when the forced variant has some", async () => {
      const confirm = vi.fn(() => true);
      vi.stubGlobal("confirm", confirm);
      const alert = { type: "alert", alert_id: 3 };
      const sent = mount(undefined, [{ ...RAID, always_actions: [], choices: [{ weight_pct: 50, actions: [alert] },
        { weight_pct: 50, actions: [alert, { type: "counter", counter: "raids", delta: 1 }] }] }]);
      await open(77);
      fireEvent.click(extras()!);
      for (const [choice, asked] of [["0", 0], ["1", 1], ["", 2]] as const) {
        const before = sent.length;
        fireEvent.change(testSetting("[data-force-choice]")!, { target: { value: choice } });
        if (choice === "0") expect(extras()).toBeNull();
        else expect(extras()).toBeChecked();
        fireEvent.click(find("[data-rule-test-send]"));
        await vi.waitFor(() => expect(sent).toHaveLength(before + 1));
        expect(last(sent, "test")!.run_fx).toBe(choice !== "0");
        expect(confirm).toHaveBeenCalledTimes(asked);
        await vi.waitFor(() => expect(find("[data-rule-test-send]")).toBeEnabled());
      }
    });

    describe("with Topfi", () => {
      const alert = { type: "alert", alert_id: 3 };
      const topfi = { type: "topfi", fallback_alert_id: 3, after_busy: "fallback" };
      const counter = { type: "counter", counter: "subs", delta: 1 };
      const byChance = "Fällt die Wahl auf Topfi, spielt der Ersatz-Alert.";
      const note = () => find("[data-rule-send-hint]").textContent;
      const variant = (value: string) => fireEvent.change(testSetting("[data-force-choice]")!, { target: { value } });
      async function play(sent: ReturnType<typeof mount>) {
        const before = sent.length;
        fireEvent.click(find("[data-rule-test-send]"));
        await vi.waitFor(() => expect(sent).toHaveLength(before + 1));
        await vi.waitFor(() => expect(find("[data-rule-test-send]")).toBeEnabled());
        return last(sent, "test")!;
      }
      const openSub = async (choices: unknown[]) => {
        const confirm = vi.fn(() => true);
        vi.stubGlobal("confirm", confirm);
        const sent = mount(undefined, [{ ...SUB, always_actions: [], choices }]);
        await open(79, "alertwerk.sub");
        return { confirm, sent };
      };

      it("needs no box for a chosen Topfi variant and forgets a hidden one", async () => {
        const { confirm, sent } = await openSub([{ weight_pct: 50, actions: [alert] }, { weight_pct: 50, actions: [topfi] }]);
        expect(note()).toBe(byChance);
        expect(extras()).toHaveAccessibleDescription(
          "Chat, Discord, OBS-Szene, Zähler, Topfi. Ohne Haken spielt statt Topfi der Ersatz-Alert.");
        expect(await play(sent)).toMatchObject({ run_fx: false });
        expect(confirm).not.toHaveBeenCalled();

        fireEvent.click(extras()!);
        expect(note()).toBe("");
        expect(facts()).toContain("mit Zusatzaktionen");
        expect(await play(sent)).toMatchObject({ run_fx: true });
        expect(confirm).toHaveBeenCalledExactlyOnceWith("Fällt die Wahl auf Topfi, spricht Topfi wirklich. Test senden?");

        variant("1");
        expect(extras()).toBeNull();
        expect(note()).toBe("");
        expect(facts()).toMatch(/Variante 2$/u);
        expect(await play(sent)).toMatchObject({ run_fx: false, force_choice: 1 });
        expect(confirm).toHaveBeenCalledOnce();
      });

      it("offers the box for the other actions of a Topfi variant without naming Topfi", async () => {
        const { confirm, sent } = await openSub([{ weight_pct: 100, actions: [topfi, counter] }]);
        expect(note()).toBe("");
        expect(extras()).toHaveAccessibleDescription("Chat, Discord, OBS-Szene, Zähler. Der Alert spielt immer.");
        fireEvent.click(extras()!);
        expect(await play(sent)).toMatchObject({ run_fx: true });
        expect(confirm).toHaveBeenCalledExactlyOnceWith(
          "Die Zusatzaktionen wirken echt, etwa im Chat oder in Discord. Test senden?");
      });
    });

    it("names the shown state of the rule and loads the line again when it is outdated", async () => {
      const alert = { type: "alert", alert_id: 3 };
      const sent = mount(undefined, [RAID]);
      await open(77);
      testReply = () => Response.json({ error: "revision_conflict" }, { status: 409 });
      rules = [{ ...RAID, revision: RAID.revision + 1, name: "Neuer Stand", choices: [{ weight_pct: 100, actions: [alert] }] }];
      const send = async () => {
        const before = sent.length;
        fireEvent.click(find("[data-rule-test-send]"));
        await vi.waitFor(() => expect(sent).toHaveLength(before + 1));
        return last(sent, "test")!;
      };
      const shown = { force_rule_id: 77, force_rule_record_id: RAID.record_id, force_rule_revision: RAID.revision };
      expect(await send()).toMatchObject(shown);
      await vi.waitFor(() => expect(document.querySelector("[data-toast]"))
        .toHaveTextContent("Die Regel wurde inzwischen geändert und wird neu geladen. Prüfe sie und teste noch einmal."));
      await vi.waitFor(() => expect(find("#rules [data-rule-id='77']")).toHaveTextContent("Neuer Stand"));
      await vi.waitFor(() => expect(find("[data-rule-test-send]")).toBeEnabled());
      testReply = undefined;
      expect(await send()).toMatchObject({ ...shown, force_rule_revision: RAID.revision + 1 });
    });

    describe("discarding a draft whose condition was checked", () => {
      const history = { limit: 200, checked: 40, matched: 12, unknown: 0 };
      const answer = () => Response.json({ matched: true, conditions: [], text: "GEPRÜFT", history });
      async function checkDraft(check: () => Promise<Response>) {
        const sent = mount(check, [PLAIN]);
        await open(82);
        fireEvent.click(find("#add-condition"));
        await vi.waitFor(() => expect(sent).toHaveLength(1));
      }
      const gone = () => {
        expect(ruleAnswer()).toBe("greift immer");
        expect(find("[data-rule-check]")).toBeNull();
        expect(find("[data-rule-verdict]")).toBeNull();
      };

      it("drops the result", async () => {
        await checkDraft(() => Promise.resolve(answer()));
        await openRuleCheck();
        expect(find("[data-rule-history]")).toHaveTextContent("12 von 40 hätten gepasst");
        expect(find("[data-rule-text]")).toHaveTextContent("GEPRÜFT");
        discardRules();
        gone();
      });

      it("ignores a check that is still running", async () => {
        let release!: (response: Response) => void;
        await checkDraft(() => new Promise((resolve) => { release = resolve; }));
        discardRules();
        await act(async () => { release(answer()); await new Promise((resolve) => setTimeout(resolve, 20)); });
        gone();
      });
    });

    it("answers a rule without conditions and „Sonst“ without asking, and names the rules above", async () => {
      const sent = mount(undefined, [{ ...PLAIN, position: 0 },
        { ...PLAIN, id: 83, record_id: "rule-record-83", name: "Sonst", is_fallback: true, position: 3 }]);
      await open(82);
      expect(ruleAnswer()).toBe("greift immer");
      expect(find("[data-rule-answer]")).toHaveAttribute("role", "status");
      expect(find("[data-rule-check]")).toBeNull();
      expect(find("[data-rule-send-hint]")).toBeEmptyDOMElement();
      await open(83);
      expect(ruleAnswer()).toBe("greift immer, wenn keine Regel darüber passt");
      // Eine ausgeschaltete Regel darüber zählt nicht.
      fireEvent.click(find("#rules [data-rule-id='82'] .rule-toggle"));
      rules = rules.map((rule) => rule.id === 82 ? { ...rule, enabled: false } : rule);
      await act(async () => { await queryClient.invalidateQueries({ queryKey: keys.rules("1234") }); });
      await vi.waitFor(() => expect(ruleAnswer()).toBe("greift immer"));
      select(82);
      expect(ruleAnswer()).toBe("ist aus, würde sonst immer greifen");
      fireEvent.change(find("#name"), { target: { value: "" } });
      expect(ruleAnswer()).toBe("ist aus, würde sonst immer greifen");
      expect(find("[data-rule-test-send]")).toHaveAccessibleDescription("Zum Abspielen erst speichern");
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
      expect(sent.filter(({ path }) => path === "preview")).toHaveLength(0);
      fireEvent.click(find("#add-condition"));
      expect(ruleAnswer()).toBe("Zum Prüfen fehlt ein Name");
      fireEvent.change(find("#name"), { target: { value: "Neu" } });
      expect(ruleAnswer()).toBe("wird geprüft …");
      expect(await ruleAnswered()).toBe("ist aus, würde sonst greifen");
      expect(find("[data-rule-send-hint]")).toHaveTextContent("Zum Abspielen erst speichern");
    });

    it("answers for the table of people without asking, with other conditions it checks", async () => {
      const table = (people: object[]) => ({ field: "twitch.user_id", op: "personal_media", value: { people } });
      const person = { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [1] };
      const sent = mount(undefined, [{ ...SUB, conditions: { v: 1, all: [table([person])] } },
        { ...SUB, id: 80, record_id: "rule-record-80", name: "Leer", position: 1, conditions: { v: 1, all: [table([])] } },
        { ...TIER_SUB, position: 2, conditions: { v: 1, all: [table([person]), ...TIER_SUB.conditions.all] } }]);
      await open(79, "alertwerk.sub");
      expect(facts()).toBe("Person_A · Neuer Sub · Stufe 1");
      expect(ruleAnswer()).toBe("greift bei den Personen der Liste");
      await open(80);
      expect(ruleAnswer()).toBe("greift bei niemandem");
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
      expect(sent).toHaveLength(0);
      await open(81);
      expect(await ruleAnswered()).toBe("würde greifen, wenn keine Regel darüber passt");
      expect(sent).toHaveLength(1);
    });

    it("opens the details by hand only and closes them with Escape, the button and a click beside, not with one in the line", async () => {
      mount();
      await open(77);
      await ruleAnswered();
      const closed = () => {
        expect(find("[data-rule-verdict]")).toBeNull();
        expect(find("[data-rule-check]")).toHaveAttribute("aria-expanded", "false");
      };
      closed();
      const openDetails = () => {
        fireEvent.click(find("[data-rule-check]"));
        expect(find("[data-rule-verdict]")).toHaveFocus();
      };
      openDetails();
      expect(find("[data-rule-check]")).toHaveAttribute("aria-expanded", "true");
      fireEvent.keyDown(find("[data-rule-verdict]"), { key: "Escape" });
      closed();
      expect(find("[data-rule-check]")).toHaveFocus();
      openDetails();
      fireEvent.click(within(find(".test-pop")).getByRole("button", { name: "Schließen" }));
      closed();
      expect(find("[data-rule-check]")).toHaveFocus();
      openDetails();
      fireEvent.click(find("[data-rule-check]"));
      closed();
      openDetails();
      fireEvent.pointerDown(find("[data-rule-test-send]"));
      // Das Fenster „Testwerte“ und Escape darin lassen das Ergebnis stehen; mit neuen Werten zieht es nach.
      openValues();
      fireEvent.pointerDown(dialog());
      const slider = within(dialog()).getByRole("slider", { name: /Zuschauer/u });
      act(() => slider.focus());
      fireEvent.change(slider, { target: { value: "64" } });
      expect(find(".test-pop")).toHaveAttribute("aria-busy", "true");
      await ruleAnswered();
      expect(find(".test-pop")).toHaveAttribute("aria-busy", "false");
      expect(slider).toHaveFocus();
      fireEvent.keyDown(slider, { key: "Escape" });
      done();
      expect(find("[data-rule-verdict]")).not.toBeNull();
      fireEvent.pointerDown(find("#name"));
      closed();
    });

    it("names what differs in the text and resets everything the window sets", async () => {
      const alert = { type: "alert", alert_id: 3 };
      const choices = [{ weight_pct: 50, actions: [alert] }, { weight_pct: 50, actions: [alert] }];
      vi.stubGlobal("confirm", () => true);
      const sent = mount(undefined, [{ ...SUB, include_gifts: true, choices,
        always_actions: [{ type: "counter", counter: "subs", delta: 1 }], conditions: { v: 1, all: [{ field: "twitch.user_id",
          op: "personal_media", value: { people: ["a", "b"].map((key, index) => ({ user_id: String(1001 + index),
            login: "person_" + key, display_name: "Person_" + key.toUpperCase(), media_ids: [1] })) } }] } }]);
      await open(79, "alertwerk.sub");
      const change = (selector: string, value: string) => fireEvent.change(testSetting(selector)!, { target: { value } });
      change("[data-test-person]", "1002");
      change("[data-force-choice]", "1");
      fireEvent.click(testSetting("[data-run-actions]")!);
      fireEvent.click(testSetting('[data-test-kind="renewal"]')!);
      expect(facts()).toBe("Person_B · Resub · Stufe 1 · 6 Monate · Variante 2 · mit Zusatzaktionen");
      fireEvent.click(testSetting('[data-test-as="gift"]')!);
      expect(facts()).toBe("Person_B · als Geschenk · Stufe 1 · 1 Sub · Variante 2 · mit Zusatzaktionen");
      fireEvent.click(within(dialog()).getByRole("button", { name: "Zurücksetzen" }));
      expect(facts()).toBe("Person_A · Neuer Sub · Stufe 1");
      expect(testSetting('[data-test-as="sub"]')).toBeChecked();
      expect(testSetting("[data-run-actions]")).not.toBeChecked();
      expect(testSetting<HTMLSelectElement>("[data-force-choice]")!.value).toBe("");
      done();
      fireEvent.click(find("[data-rule-test-send]"));
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]!.body).toMatchObject({ type: "channel.subscribe", run_fx: false, force_person_id: "1001" });
      expect(sent[0]!.body).not.toHaveProperty("force_choice");
    });

    it.each(["result", "button"])("keeps the focus when the last condition goes while the %s has it", async (holder) => {
      mount();
      await open(77);
      await openRuleCheck();
      expect(find("[data-rule-verdict]")).toHaveFocus();
      if (holder === "button") act(() => find("[data-rule-check]").focus());
      removeCondition();
      expect(find("[data-rule-verdict]")).toBeNull();
      expect(find("[data-rule-check]")).toBeNull();
      expect(find("[data-test-summary]")).toHaveFocus();
    });

    it("says at a chat reply who sends it, also in a variant", async () => {
      const reply = { type: "chat_reply", mode: "fixed", text: "Danke!" };
      mount(undefined, [{ ...RAID, choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }, reply] }] }]);
      await open(77);
      const fields = within(document.body).getAllByRole("textbox", { name: "Chat-Antwort", hidden: true });
      expect(fields).toHaveLength(2);
      for (const field of fields) expect(field).toHaveAccessibleDescription("Wird von deinem Kanal-Account gesendet.");
    });
  });
});

describe("new rules while the alerts load", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const newRule = () => document.querySelector<HTMLButtonElement>("[data-new-rule]")!;
  const fromTemplate = () => document.querySelector<HTMLButtonElement>("[data-rule-template]")!;

  function mountWithAlerts(alerts: () => Promise<Response>) {
    mountRules(async (input) => new URL(String(input), "https://alertwerk.test").pathname.endsWith("/alerts")
      ? alerts() : Response.json({ rules: [] }));
  }

  it("waits for the first answer and then preselects the first alert", async () => {
    let answer!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { answer = resolve; });
    mountWithAlerts(() => pending);
    expect(newRule()).toBeDisabled();
    expect(fromTemplate()).toBeDisabled();

    await act(async () => { answer(Response.json({ alerts: [{ id: 3, name: "Alert 3" }] })); });
    await vi.waitFor(() => expect(newRule()).toBeEnabled());
    expect(fromTemplate()).toBeEnabled();
    fireEvent.click(newRule());
    await vi.waitFor(() => expect(document.querySelector("[data-choice-actions] [data-action-alert]")).toHaveValue("3"));
  });

  it("stays usable after the alerts failed, also while they are asked again", async () => {
    let calls = 0;
    mountWithAlerts(() => ++calls === 1
      ? Promise.resolve(Response.json({ error: "internal" }, { status: 500 })) : new Promise<Response>(() => undefined));
    await vi.waitFor(() => expect(queryClient.getQueryState(keys.alerts("1234"))?.status).toBe("error"));
    await vi.waitFor(() => expect(newRule()).toBeEnabled());
    expect(fromTemplate()).toBeEnabled();

    act(() => { void queryClient.refetchQueries({ queryKey: keys.alerts("1234") }); });
    await vi.waitFor(() => expect(calls).toBe(2));
    expect(newRule()).toBeEnabled();
    expect(fromTemplate()).toBeEnabled();
  });
});
