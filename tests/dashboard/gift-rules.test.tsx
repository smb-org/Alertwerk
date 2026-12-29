import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import { RulesSection } from "../../src/dashboard/rules/RulesSection";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { isPersonalRule, subOnlyConditionLabels, unreachableBecause } from "../../src/dashboard/rules/gift-rules-ui";
import { mergeGiftRules } from "../../src/shared/gift-rules";
import type { Rule, RuleCondition } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";
import { sceneAlert } from "./scene-test-utils";
import { openRuleCheck, ruleAnswer, ruleAnswered, testSetting } from "./test-setting";

function makeRule(patch: Omit<Partial<Rule>, "conditions"> & { conditions?: RuleCondition[] } = {}): Rule {
  const { conditions, ...rest } = patch;
  return {
    id: 1, record_id: "record-1", event_type: "alertwerk.sub", position: 0, enabled: true, name: "Regel",
    conditions: { v: 1, all: conditions ?? [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    priority: 0, is_fallback: false, include_gifts: false, always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }],
    needs_remote: false, tts_user_text: null, updated_at: 1, revision: 1, ...rest
  };
}

/** Cheer ist ein Gleis der Bits-Linie: erst die Linie, dann die Art. */
function openKind(type: string): void {
  const line = type === "channel.cheer" ? "channel.bits.use" : type;
  fireEvent.click(document.querySelector(`[data-rule-tabs] [data-event="${line}"]`) as HTMLButtonElement);
  if (line !== type) fireEvent.click(document.querySelector(`[data-kind="${type}"]`) as HTMLButtonElement);
}

const verdict = () => document.querySelector("[data-rule-verdict]")?.textContent;

describe("gift rule helpers", () => {
  it("names the sub-only conditions with their catalog labels", () => {
    const rule = makeRule({ conditions: [
      { field: "ctx.duration_months", op: "gte", value: 3 },
      { field: "twitch.tier", op: "eq", value: "1000" },
      { field: "ctx.sub_months", op: "gte", value: 2 },
      { field: "ctx.sub_months", op: "lte", value: 9 },
      { field: "twitch.is_gift", op: "eq", value: false }
    ] });
    expect(subOnlyConditionLabels(rule)).toEqual(["Monate im Voraus", "Monate dabei", "Ist ein Geschenk-Sub"]);
    expect(subOnlyConditionLabels(makeRule({ conditions: [{ field: "twitch.tier", op: "eq", value: "1000" }] }))).toEqual([]);
  });

  it.each([
    ["eq", "twitch.user_id", "9"], ["in", "twitch.user_login", ["a", "b"]],
    ["in_list", "twitch.user_name", { list_id: 1 }], ["eq", "twitch.user_login", "a"]
  ] as const)("recognises a personal rule with %s on %s", (op, field, value) => {
    expect(isPersonalRule(makeRule({ conditions: [{ field, op, value } as RuleCondition] }))).toBe(true);
  });

  it.each([
    ["neq", "twitch.user_id", "9"], ["nin", "twitch.user_login", ["a"]],
    ["not_in_list", "twitch.user_name", { list_id: 1 }], ["eq", "twitch.tier", "1000"]
  ] as const)("does not take %s on %s for a personal rule", (op, field, value) => {
    expect(isPersonalRule(makeRule({ conditions: [{ field, op, value } as RuleCondition] }))).toBe(false);
    expect(isPersonalRule(makeRule())).toBe(false);
  });

  it("finds the first active rule above without conditions", () => {
    const personal = makeRule({ id: 1, conditions: [{ field: "twitch.user_id", op: "eq", value: "9" }] });
    const off = makeRule({ id: 2, enabled: false });
    const general = makeRule({ id: 3 });
    const later = makeRule({ id: 4, conditions: [{ field: "twitch.user_id", op: "eq", value: "8" }] });
    const fallback = makeRule({ id: 5, is_fallback: true });
    const ordered = [personal, off, general, later, fallback];
    expect(unreachableBecause(personal, ordered)).toBeNull();
    expect(unreachableBecause(general, ordered)).toBeNull();
    expect(unreachableBecause(later, ordered)?.id).toBe(3);
    expect(unreachableBecause(fallback, ordered)?.id).toBe(3);
    expect(unreachableBecause(later, [personal, off, later])).toBeNull();
    expect(unreachableBecause(later, [makeRule({ id: 6, is_fallback: true }), later])).toBeNull();
    expect(unreachableBecause(makeRule({ id: 99 }), ordered)).toBeNull();
  });
});

interface Recorded { path: string; method: string; query?: string; body?: Record<string, unknown> }

function mountSub(initial: Rule[], extra: (url: URL, init: RequestInit, body?: Record<string, unknown>) => Response | undefined | Promise<Response | undefined> = () => undefined) {
  const requests: Recorded[] = [];
  let rules = initial;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    requests.push({ path: url.pathname, query: url.search.slice(1), method: init.method ?? "GET", ...(body ? { body } : {}) });
    const custom = await extra(url, init, body);
    if (custom) return custom;
    if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
    if (url.pathname.endsWith("/media")) return Response.json({ media: [] });
    if (url.pathname.endsWith("/rules/counts")) return Response.json({ counts: {} });
    const put = /\/rules\/(\d+)$/.exec(url.pathname);
    if (put && init.method === "PUT") {
      rules = rules.map((rule) => rule.id === Number(put[1]) ? { ...rule, ...body, revision: rule.revision + 1 } as Rule : rule);
      return Response.json(rules.find((rule) => rule.id === Number(put[1])));
    }
    if (url.pathname.endsWith("/rules")) {
      const type = url.searchParams.get("event_type");
      return Response.json({ rules: type ? rules.filter((rule) => rule.event_type === type) : rules });
    }
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  function Fixture() {
    return <>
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
  renderDashboard(<Fixture />);
  // Die Seite beginnt auf dem Linienplan; diese Fälle prüfen die Linie „Raid“.
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-open-line="channel.raid"]')!);
  return requests;
}

/** Alerts with a document and a scene size, so that the preview can draw them. */
function previewData(url: URL): Response | undefined {
  if (url.pathname.endsWith("/alerts")) {
    return Response.json({ alerts: [3, 4, 5].map((id) => sceneAlert({ id, name: `Alert ${String(id)}` })) });
  }
  if (url.pathname.endsWith("/config")) return Response.json({ config: { alert_box: { w: 1920, h: 1080 } } });
  return undefined;
}
const alertChoice = (id: number, weight_pct = 100): Rule["choices"][number] =>
  ({ weight_pct, actions: [{ type: "alert", alert_id: id }] });
const previewCaption = () => document.querySelector("[data-rule-preview-mount] [data-sidebar-caption]")?.textContent;

async function openSubRule(id: number): Promise<void> {
  fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
  await vi.waitFor(() => expect(document.querySelector(`#rules [data-rule-id='${id}']`)).not.toBeNull());
  fireEvent.click(document.querySelector(`#rules [data-rule-id='${id}'] .rule-info`) as HTMLButtonElement);
}

const giftBox = () => document.querySelector("[data-include-gifts]") as HTMLInputElement | null;
const asChoice = (value: "sub" | "gift") =>
  testSetting(`[data-test-as="${value}"]`);

describe("gift flag in the rule editor", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("saves and reloads the flag", async () => {
    const requests = mountSub([makeRule({ id: 7 })]);
    await openSubRule(7);
    await vi.waitFor(() => expect(giftBox()).not.toBeNull());
    expect(giftBox()!.checked).toBe(false);
    expect(document.body.textContent).toContain("Gilt auch für verschenkte Subs");
    fireEvent.click(giftBox()!);
    fireEvent.click(document.querySelector("[data-page-save]") as HTMLButtonElement);
    await vi.waitFor(() => expect(requests.some((item) => item.method === "PUT")).toBe(true));
    expect(requests.find((item) => item.method === "PUT")!.body).toMatchObject({ include_gifts: true });
    await vi.waitFor(() => expect(document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
    expect(giftBox()!.checked).toBe(true);
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="channel.raid"]') as HTMLButtonElement);
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("#rules [data-rule-id='7']")).not.toBeNull());
    fireEvent.click(document.querySelector("#rules [data-rule-id='7'] .rule-info") as HTMLButtonElement);
    expect(giftBox()!.checked).toBe(true);
  });

  it("keeps the flag when the rule is switched off", async () => {
    const requests = mountSub([makeRule({ id: 7, include_gifts: true })], (url, init) => {
      if (url.pathname.endsWith("/rules/7") && init.method === "PUT") {
        return Response.json(makeRule({ id: 7, include_gifts: true, enabled: false, revision: 2 }));
      }
      return undefined;
    });
    await openSubRule(7);
    await vi.waitFor(() => expect(giftBox()!.checked).toBe(true));
    fireEvent.click(document.querySelector("#rules [data-rule-id='7'] .rule-toggle") as HTMLButtonElement);
    await vi.waitFor(() => expect(requests.some((item) => item.method === "PUT")).toBe(true));
    expect(requests.find((item) => item.method === "PUT")!.body).toMatchObject({ enabled: false, include_gifts: true });
  });

  it("explains the placeholders and drops the note without the flag", async () => {
    mountSub([makeRule({ id: 7 })]);
    await openSubRule(7);
    await vi.waitFor(() => expect(giftBox()).not.toBeNull());
    expect(document.querySelector("[data-gift-note]")).toBeNull();
    fireEvent.click(giftBox()!);
    expect(document.querySelector("[data-gift-note]")?.textContent)
      .toBe("{event} passt sich dem Ereignis an, {months} ist bei verschenkten Subs leer.");
    fireEvent.click(giftBox()!);
    expect(document.querySelector("[data-gift-note]")).toBeNull();
  });

  it("warns about sub-only conditions but still allows saving", async () => {
    mountSub([makeRule({ id: 7, include_gifts: true, conditions: [
      { field: "ctx.duration_months", op: "gte", value: 3 }] })]);
    await openSubRule(7);
    await vi.waitFor(() => expect(giftBox()).not.toBeNull());
    expect(document.querySelector("[data-gift-warning]")?.textContent)
      .toBe("Diese Regel trifft bei verschenkten Subs nie zu, weil „Monate im Voraus“ nur bei Subs vorkommt.");
    fireEvent.click(giftBox()!);
    expect(document.querySelector("[data-gift-warning]")).toBeNull();
    fireEvent.click(giftBox()!);
    expect(document.querySelector("[data-gift-warning]")).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>("[data-page-save]")!.disabled).toBe(true);
    fireEvent.change(document.getElementById("name") as HTMLInputElement, { target: { value: "Neu" } });
    expect(document.querySelector<HTMLButtonElement>("[data-page-save]")!.disabled).toBe(false);
  });

  it("names several sub-only conditions together", async () => {
    mountSub([makeRule({ id: 7, include_gifts: true, conditions: [
      { field: "ctx.duration_months", op: "gte", value: 3 }, { field: "ctx.sub_months", op: "gte", value: 2 }] })]);
    await openSubRule(7);
    await vi.waitFor(() => expect(document.querySelector("[data-gift-warning]")).not.toBeNull());
    expect(document.querySelector("[data-gift-warning]")?.textContent)
      .toBe("Diese Regel trifft bei verschenkten Subs nie zu, weil „Monate im Voraus“ und „Monate dabei“ nur bei Subs vorkommen.");
  });

  it("offers the flag on Sonst but not on the migrated renewal rule or other tabs", async () => {
    mountSub([
      makeRule({ id: 7, is_legacy_fallback: true, conditions: [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }] }),
      makeRule({ id: 8, is_fallback: true, name: "Sonst", position: 1 }),
      makeRule({ id: 9, event_type: "channel.subscription.gift", name: "Geschenk" })
    ]);
    await openSubRule(7);
    await vi.waitFor(() => expect(document.querySelector("[data-rule-editor-event]")).not.toBeNull());
    expect(giftBox()).toBeNull();
    fireEvent.click(document.querySelector("#rules [data-rule-id='8'] .rule-info") as HTMLButtonElement);
    await vi.waitFor(() => expect(giftBox()).not.toBeNull());
    for (const type of ["channel.raid", "channel.subscription.gift", "channel.cheer"]) {
      openKind(type);
      await vi.waitFor(() => expect(document.querySelector(`[data-rule-list-event="${type}"]`)).not.toBeNull());
      expect(giftBox()).toBeNull();
    }
  });
});

describe("testing a sub rule as a gift", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  const giftRule = () => makeRule({ id: 7, include_gifts: true, conditions: [
    { field: "twitch.tier", op: "eq", value: "2000" }, { field: "ctx.sub_months", op: "gte", value: 4 },
    { field: "ctx.duration_months", op: "gte", value: 2 }] });

  // Geprüft wird jetzt auch der Entwurf (#205), deshalb folgt die Wahl dem Haken im Editor; „In OBS abspielen“ bleibt gesperrt.
  it("shows the choice for the flag the editor shows", async () => {
    mountSub([makeRule({ id: 7 }), makeRule({ id: 8, include_gifts: true, name: "Mit Haken" })]);
    await openSubRule(7);
    await vi.waitFor(() => expect(giftBox()).not.toBeNull());
    expect(asChoice("gift")).toBeNull();
    fireEvent.click(giftBox()!);
    expect(asChoice("gift")).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>("[data-rule-test-send]")!.disabled).toBe(true);
    fireEvent.click(document.querySelector("[data-page-discard]") as HTMLButtonElement);
    fireEvent.click(document.querySelector("#rules [data-rule-id='8'] .rule-info") as HTMLButtonElement);
    await vi.waitFor(() => expect(asChoice("gift")).not.toBeNull());
    expect(asChoice("sub")!.checked).toBe(true);
    expect(document.body.textContent).toContain("Als Sub");
    expect(document.body.textContent).toContain("Als Geschenk");
  });

  it("sends the gift type, the rule and only fields a gift has", async () => {
    const requests = mountSub([giftRule()], (url, init) => {
      if (url.pathname.endsWith("/test") && init.method === "POST") return Response.json({ ok: true });
      if (url.pathname.endsWith("/rules/7/preview")) {
        return Response.json({ matched: false, conditions: [], text: "x" });
      }
      return undefined;
    });
    await openSubRule(7);
    await vi.waitFor(() => expect(asChoice("gift")).not.toBeNull());
    fireEvent.click(asChoice("gift")!);
    await vi.waitFor(() => expect(document.querySelector("[data-rule-test-send]")).toBeEnabled());
    await vi.waitFor(() => expect(requests.some((item) => item.path.endsWith("/preview"))).toBe(true));
    const preview = requests.find((item) => item.path.endsWith("/preview"))!.body!;
    expect(preview.as).toBe("gift");
    expect(Object.keys(preview.fields as object)).toEqual(["tier"]);
    fireEvent.click(document.querySelector("[data-rule-test-send]") as HTMLButtonElement);
    await vi.waitFor(() => expect(requests.some((item) => item.path.endsWith("/test"))).toBe(true));
    const test = requests.find((item) => item.path.endsWith("/test"))!.body!;
    expect(test).toMatchObject({ type: "channel.subscription.gift", force_rule_id: 7, fields: { tier: "2000" } });
    expect(Object.keys(test.fields as object)).toEqual(["tier"]);
  });

  it("sends the sub type and no as key for Als Sub", async () => {
    const requests = mountSub([giftRule()], (url, init) => {
      if (url.pathname.endsWith("/test") && init.method === "POST") return Response.json({ ok: true });
      if (url.pathname.endsWith("/rules/7/preview")) return Response.json({ matched: true, conditions: [], text: "x" });
      return undefined;
    });
    await openSubRule(7);
    await vi.waitFor(() => expect(document.querySelector("[data-rule-test-send]")).toBeEnabled());
    await vi.waitFor(() => expect(requests.some((item) => item.path.endsWith("/preview"))).toBe(true));
    expect(requests.find((item) => item.path.endsWith("/preview"))!.body).not.toHaveProperty("as");
    fireEvent.click(document.querySelector("[data-rule-test-send]") as HTMLButtonElement);
    await vi.waitFor(() => expect(requests.some((item) => item.path.endsWith("/test"))).toBe(true));
    expect(requests.find((item) => item.path.endsWith("/test"))!.body!.type).not.toBe("channel.subscription.gift");
  });

  it("falls back to Als Sub when the rule changes or the flag is removed", async () => {
    mountSub([giftRule(), makeRule({ id: 8, include_gifts: true, name: "Zweite" })]);
    await openSubRule(7);
    await vi.waitFor(() => expect(asChoice("gift")).not.toBeNull());
    fireEvent.click(asChoice("gift")!);
    expect(asChoice("gift")!.checked).toBe(true);
    fireEvent.click(document.querySelector("#rules [data-rule-id='8'] .rule-info") as HTMLButtonElement);
    expect(asChoice("sub")!.checked).toBe(true);
    fireEvent.click(asChoice("gift")!);
    fireEvent.click(document.querySelector("#rules [data-rule-id='7'] .rule-info") as HTMLButtonElement);
    expect(asChoice("sub")!.checked).toBe(true);
    fireEvent.click(asChoice("gift")!);
    fireEvent.click(giftBox()!);
    fireEvent.click(document.querySelector("[data-page-save]") as HTMLButtonElement);
    await vi.waitFor(() => expect(asChoice("gift")).toBeNull());
    fireEvent.click(giftBox()!);
    fireEvent.click(document.querySelector("[data-page-save]") as HTMLButtonElement);
    await vi.waitFor(() => expect(asChoice("gift")).not.toBeNull());
    expect(asChoice("sub")!.checked).toBe(true);
  });

  it("checks again when the choice falls back to Als Sub by itself", async () => {
    let flagRemovedElsewhere = false;
    const requests = mountSub([giftRule(), makeRule({ id: 8, name: "Zweite" })], (url, init) => {
      if (url.pathname.endsWith("/preview")) {
        return Response.json({ matched: true, conditions: [{ field: "twitch.tier", matched: true }], text: "SHOWN-GIFT" });
      }
      if (init.method === "PUT") { flagRemovedElsewhere = true; return undefined; }
      if (flagRemovedElsewhere && /\/rules$/u.test(url.pathname) && url.searchParams.get("event_type") === "alertwerk.sub") {
        return Response.json({ rules: [giftRule(), makeRule({ id: 8, name: "Zweite", enabled: false, revision: 2 })]
          .map((rule) => rule.id === 7 ? { ...rule, include_gifts: false } : rule) });
      }
      return undefined;
    });
    await openSubRule(7);
    await vi.waitFor(() => expect(asChoice("gift")).not.toBeNull());
    fireEvent.click(asChoice("gift")!);
    await openRuleCheck();
    expect(verdict()).toContain("würde greifen");
    expect(document.querySelectorAll("[data-rule-results] .condition-result")).toHaveLength(1);
    fireEvent.click(document.querySelector("#rules [data-rule-id='8'] .rule-toggle") as HTMLButtonElement);
    await vi.waitFor(() => expect(asChoice("gift")).toBeNull());
    // Das alte Ergebnis galt dem Geschenk: Bis zum neuen ist es als überholt gekennzeichnet.
    expect(document.querySelector("[data-rule-answer]")).toHaveAttribute("aria-busy", "true");
    await ruleAnswered();
    const checks = requests.filter((item) => item.path.endsWith("/preview")).map((item) => item.body!.as);
    expect([checks[0], checks.at(-1)]).toEqual(["gift", undefined]);
  });

  it("does not send a gift test while the flag is only changed in the draft", async () => {
    const requests = mountSub([makeRule({ id: 7, include_gifts: true, conditions: [{ field: "twitch.tier", op: "eq", value: "1000" }] })], (url) => {
      if (url.pathname.endsWith("/preview")) return Response.json({ matched: true, conditions: [], text: "x" });
      return undefined;
    });
    await openSubRule(7);
    await vi.waitFor(() => expect(asChoice("gift")).not.toBeNull());
    fireEvent.click(asChoice("gift")!);
    fireEvent.click(giftBox()!);
    // Ohne Haken im Entwurf gibt es nichts als Geschenk zu prüfen; geprüft wird er als Sub.
    expect(asChoice("gift")).toBeNull();
    expect(document.querySelector<HTMLButtonElement>("[data-rule-test-send]")!.disabled).toBe(true);
    expect(await ruleAnswered()).toBe("würde greifen");
    const checks = requests.filter((item) => item.path.endsWith("/preview"));
    expect(checks).toHaveLength(1);
    expect(checks[0]!.body).not.toHaveProperty("as");
  });

  it("explains a rejected gift preview", async () => {
    mountSub([giftRule()], (url) => {
      if (url.pathname.endsWith("/preview")) {
        return Response.json({ error: "validation_failed", fields: [{ field: "as", code: "include_gifts" }] }, { status: 400 });
      }
      return undefined;
    });
    await openSubRule(7);
    await vi.waitFor(() => expect(asChoice("gift")).not.toBeNull());
    fireEvent.click(asChoice("gift")!);
    expect(await ruleAnswered()).toBe("nicht prüfbar");
    expect(document.querySelector("[data-rule-check]")!.getAttribute("title"))
      .toContain("Der Haken für verschenkte Subs ist nicht gespeichert. Speichere die Regel und prüfe erneut.");
    expect(document.querySelector("[data-toast]")?.textContent ?? "").toBe("");
  });

  it("links the hint and the warning to the checkbox", async () => {
    mountSub([makeRule({ id: 7, include_gifts: true, conditions: [{ field: "ctx.duration_months", op: "gte", value: 3 }] })]);
    await openSubRule(7);
    await vi.waitFor(() => expect(giftBox()).not.toBeNull());
    expect(giftBox()!.getAttribute("aria-describedby")).toBe("gift-note gift-warning");
    expect(document.getElementById("gift-warning")?.closest("[aria-live=polite]")).not.toBeNull();
    fireEvent.click(giftBox()!);
    expect(giftBox()!.hasAttribute("aria-describedby")).toBe(false);
  });

  function lateSubPreview() {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    const requests = mountSub([giftRule()], async (url) => {
      if (!url.pathname.endsWith("/preview")) return undefined;
      calls += 1;
      if (calls === 1) await gate;
      return Response.json({ matched: calls !== 1, conditions: [] });
    });
    return { release: () => release(), requests };
  }

  it("drops a late preview after choosing Als Geschenk", async () => {
    const { release, requests } = lateSubPreview();
    await openSubRule(7);
    await vi.waitFor(() => expect(requests.some((item) => item.path.endsWith("/preview"))).toBe(true));
    fireEvent.click(asChoice("gift")!);
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ruleAnswer()).toBe("wird geprüft …");
    expect(await ruleAnswered()).toBe("würde greifen");
  });

  it("drops a late preview error after choosing Als Geschenk", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    mountSub([giftRule()], async (url) => {
      if (!url.pathname.endsWith("/preview")) return undefined;
      if ((calls += 1) > 1) return Response.json({ matched: true, conditions: [] });
      await gate;
      return Response.json({ error: "boom" }, { status: 500 });
    });
    await openSubRule(7);
    await vi.waitFor(() => expect(calls).toBe(1));
    fireEvent.click(asChoice("gift")!);
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ruleAnswer()).toBe("wird geprüft …");
    expect(await ruleAnswered()).toBe("würde greifen");
  });

  it("drops a late gift preview when the choice falls back to Als Sub", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let giftAsked = false;
    mountSub([giftRule()], async (url, _init, body) => {
      if (!url.pathname.endsWith("/preview")) return undefined;
      if (body?.as !== "gift") return Response.json({ matched: false, conditions: [] });
      giftAsked = true;
      await gate;
      return Response.json({ matched: true, conditions: [] });
    });
    await openSubRule(7);
    await vi.waitFor(() => expect(asChoice("gift")).not.toBeNull());
    fireEvent.click(asChoice("gift")!);
    await vi.waitFor(() => expect(giftAsked).toBe(true));
    fireEvent.click(giftBox()!);
    fireEvent.click(document.querySelector("[data-page-save]") as HTMLButtonElement);
    await vi.waitFor(() => expect(asChoice("gift")).toBeNull());
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ruleAnswer()).not.toBe("würde greifen");
    expect(await ruleAnswered()).toBe("greift nicht");
  });

  it("names the rules a gift passes first, also the ones of the other line", async () => {
    const GIFT_TYPE = "channel.subscription.gift";
    mountSub([makeRule({ id: 7, include_gifts: true }), makeRule({ id: 1, event_type: GIFT_TYPE }),
      makeRule({ id: 2, event_type: GIFT_TYPE, position: 1, is_fallback: true })]);
    await openSubRule(7);
    // Als Sub steht sie oben, ein verschenktes Sub geht erst durch die Geschenk-Regeln.
    await vi.waitFor(() => expect(ruleAnswer()).toBe("greift immer"));
    fireEvent.click(asChoice("gift")!);
    await vi.waitFor(() => expect(ruleAnswer()).toBe("greift immer, wenn keine Regel darüber passt"));
    fireEvent.submit(document.querySelector("dialog form")!);
    fireEvent.click(document.querySelector(`[data-rule-tabs] [data-event="${GIFT_TYPE}"]`) as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("#rules [data-rule-id='1']")).not.toBeNull());
    fireEvent.click(document.querySelector("#rules [data-rule-id='1'] .rule-info") as HTMLButtonElement);
    await vi.waitFor(() => expect(ruleAnswer()).toBe("greift immer"));
  });

  it.each([["fail", "greift immer, wenn keine Regel darüber passt"], ["are empty", "greift immer"]])(
    "answers a gift test when the gift rules %s", async (state, text) => {
      mountSub([makeRule({ id: 7, include_gifts: true })], (url) => state === "fail" && url.pathname.endsWith("/rules") &&
        url.searchParams.get("event_type") !== "alertwerk.sub" ? Response.json({ error: "boom" }, { status: 500 }) : undefined);
      await openSubRule(7);
      // Als Sub zählen die Geschenk-Regeln nicht.
      await vi.waitFor(() => expect(ruleAnswer()).toBe("greift immer"));
      fireEvent.click(asChoice("gift")!);
      await vi.waitFor(() => expect(ruleAnswer()).toBe(text));
    });
});

describe("rule preview with the gift flag", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("keeps inherited sub rules out of the preview", async () => {
    const inherited = makeRule({ id: 11, include_gifts: true, position: 0, choices: [alertChoice(3)] });
    const gift = makeRule({ id: 1, event_type: "channel.subscription.gift", position: 1, choices: [alertChoice(4)] });
    const fallback = makeRule({ id: 2, event_type: "channel.subscription.gift", position: 2, is_fallback: true, choices: [alertChoice(5)] });
    const openGifts = async () => {
      fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="channel.subscription.gift"]') as HTMLButtonElement);
      await vi.waitFor(() => expect(document.querySelector("#rules [data-rule-id='11'][data-inherited]")).not.toBeNull());
    };
    mountSub([inherited, gift, fallback], previewData);
    await openGifts();
    await vi.waitFor(() => expect(previewCaption()).toBe("Alert 4 · Vorschau mit Beispielwerten"));
    cleanup();

    mountSub([inherited, fallback], previewData);
    await openGifts();
    await vi.waitFor(() => expect(previewCaption()).toBe("Alert 5 · Vorschau mit Beispielwerten"));
  });

  it("keeps the test selection next to the new preview", async () => {
    const requests = mountSub([makeRule({ id: 7, include_gifts: true, conditions: [{ field: "twitch.tier", op: "eq", value: "1000" }],
      choices: [alertChoice(3, 60), alertChoice(4, 40)] })],
      (url, init) => url.pathname.endsWith("/test") && init.method === "POST" ? Response.json({ ok: true })
        : url.pathname.endsWith("/rules/7/preview") ? Response.json({ matched: true, conditions: [], text: "x" }) : previewData(url));
    await openSubRule(7);
    await vi.waitFor(() => expect(previewCaption()).toBe("Alert 3 · Vorschau mit Beispielwerten"));
    fireEvent.click(asChoice("gift")!);
    expect(previewCaption()).toBe("Alert 3 · Vorschau mit Beispielwerten");
    fireEvent.change(testSetting("[data-force-choice]")!, { target: { value: "1" } });
    expect(asChoice("gift")!.checked).toBe(true);
    expect(previewCaption()).toBe("Alert 4 · Vorschau mit Beispielwerten");
    await vi.waitFor(() => expect(requests.filter((item) => item.path.endsWith("/preview")).at(-1)?.body)
      .toMatchObject({ as: "gift", force_choice: 1 }));
    fireEvent.click(document.querySelector("[data-rule-test-send]") as HTMLButtonElement);
    await vi.waitFor(() => expect(requests.find((item) => item.path.endsWith("/test"))?.body)
      .toMatchObject({ type: "channel.subscription.gift", force_choice: 1 }));
  });
});

describe("inherited rules on the gift tab", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  const GIFT = "channel.subscription.gift";
  const gift = (patch: Omit<Partial<Rule>, "conditions"> & { conditions?: RuleCondition[] }) =>
    makeRule({ event_type: GIFT, ...patch });
  const personalCondition = { field: "twitch.user_id", op: "eq", value: "9" } as RuleCondition;
  const rowIds = () => [...document.querySelectorAll("#rules [data-rule-id]")].map((row) => Number(row.getAttribute("data-rule-id")));
  const row = (id: number) => document.querySelector(`#rules [data-rule-id='${id}']`) as HTMLElement;
  const warnings = (id: number) => [...row(id).querySelectorAll("[data-rule-warning]")].map((item) => item.textContent);
  async function openGiftTab(): Promise<void> {
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="channel.subscription.gift"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("#rules [data-rule-id]")).not.toBeNull());
    await vi.waitFor(() => expect(document.querySelector("[data-inherited-status]")).toBeNull());
  }

  it("lists the rules in the order of mergeGiftRules", async () => {
    const giftRules = [gift({ id: 1, position: 0 }), gift({ id: 2, position: 1, name: "Zwei" }),
      gift({ id: 3, position: 2, is_fallback: true })];
    const subRules = [makeRule({ id: 11, position: 0, include_gifts: true, name: "Elf" }),
      makeRule({ id: 12, position: 1, name: "Ohne Haken" }),
      makeRule({ id: 13, position: 2, is_fallback: true, include_gifts: true })];
    mountSub([...giftRules, ...subRules]);
    await openGiftTab();
    expect(rowIds()).toEqual(mergeGiftRules(giftRules, subRules).map((rule) => rule.id));
    expect(rowIds()).toEqual([1, 2, 11, 13, 3]);
    expect(row(11).hasAttribute("data-inherited")).toBe(true);
    expect(row(11).textContent).toContain("aus Subs");
    expect(row(1).hasAttribute("data-inherited")).toBe(false);
  });

  it("shows an inherited row without handle, switch, arrows and delete, and marks a disabled one", async () => {
    mountSub([gift({ id: 1 }), makeRule({ id: 11, include_gifts: true, enabled: false })]);
    await openGiftTab();
    expect(row(11).querySelector("[role='switch'], [aria-label*='verschieben'], [aria-label='Regel löschen'], [aria-label='Verschieben']")).toBeNull();
    expect(row(11).querySelector("[data-chip='off']")?.textContent).toBe("inaktiv");
    expect(row(11).querySelector("[data-open-sub-rule]")).not.toBeNull();
    expect(row(1).querySelector("[role='switch']")).not.toBeNull();
  });

  it("sends only own rules when reordering on the gift tab and counts only own rules", async () => {
    const requests = mountSub([gift({ id: 1, position: 0 }), gift({ id: 2, position: 1 }), makeRule({ id: 11, include_gifts: true })],
      (url) => url.pathname.endsWith("/rules/counts") ? Response.json({ counts: { [GIFT]: 2, "alertwerk.sub": 1 } }) : undefined);
    await openGiftTab();
    await vi.waitFor(() => expect(document.querySelector(`[data-event="${GIFT}"] .mono`)?.textContent).toBe("2"));
    fireEvent.click(row(1).querySelector("[aria-label='Nach unten verschieben']") as HTMLButtonElement);
    await vi.waitFor(() => expect(requests.some((item) => item.path.endsWith("/rules/reorder"))).toBe(true));
    expect(requests.find((item) => item.path.endsWith("/rules/reorder"))!.body).toMatchObject({ ids: [2, 1] });
  });

  it("opens the sub rule from the gift tab", async () => {
    mountSub([gift({ id: 1 }), makeRule({ id: 11, include_gifts: true, name: "Elf" })]);
    await openGiftTab();
    fireEvent.click(row(11).querySelector("[data-open-sub-rule]") as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("[data-rule-editor-event]")?.textContent).toContain("Sub"));
    await vi.waitFor(() => expect((document.getElementById("name") as HTMLInputElement).value).toBe("Elf"));
    expect(document.querySelector("[data-event='alertwerk.sub']")?.getAttribute("aria-selected")).toBe("true");
    expect(row(11).classList.contains("is-selected")).toBe(true);
  });

  it("keeps unsaved changes when Öffnen leads to another rule", async () => {
    mountSub([gift({ id: 1, name: "Eins" }), makeRule({ id: 11, include_gifts: true })]);
    await openGiftTab();
    fireEvent.click(row(1).querySelector(".rule-info") as HTMLButtonElement);
    await vi.waitFor(() => expect((document.getElementById("name") as HTMLInputElement).value).toBe("Eins"));
    fireEvent.change(document.getElementById("name") as HTMLInputElement, { target: { value: "Geändert" } });
    const confirm = vi.fn(() => false);
    Object.defineProperty(window, "confirm", { value: confirm, configurable: true });
    fireEvent.click(row(11).querySelector("[data-open-sub-rule]") as HTMLButtonElement);
    expect(confirm).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.querySelector("[data-event='alertwerk.sub']")?.getAttribute("aria-selected")).toBe("true"));
    fireEvent.click(document.querySelector("[data-rule-tabs] [data-event='channel.subscription.gift']") as HTMLButtonElement);
    await vi.waitFor(() => expect((document.getElementById("name") as HTMLInputElement).value).toBe("Geändert"));
  });

  it("names the reason at a hidden gift Sonst", async () => {
    mountSub([gift({ id: 3, is_fallback: true }), makeRule({ id: 13, is_fallback: true, include_gifts: true })]);
    await openGiftTab();
    expect(rowIds()).toEqual([13, 3]);
    expect(warnings(3)).toEqual(["Wird nie erreicht, weil das „Sonst“ der Subs darüber auch für verschenkte Subs gilt."]);
    expect(warnings(13)).toEqual([]);
  });

  it("gives no Sonst hint when the sub Sonst is off or has no flag", async () => {
    mountSub([gift({ id: 3, is_fallback: true }), makeRule({ id: 13, is_fallback: true, include_gifts: false })]);
    await openGiftTab();
    expect(warnings(3)).toEqual([]);
  });

  it("warns at a hidden personal rule on the sub tab but not under a disabled general rule", async () => {
    mountSub([
      makeRule({ id: 21, position: 0, name: "Alle" }),
      makeRule({ id: 22, position: 1, name: "Person", conditions: [personalCondition] }),
      makeRule({ id: 23, position: 2, name: "Aus", enabled: false }),
      makeRule({ id: 24, position: 3, name: "Zweite Person", conditions: [personalCondition] })
    ]);
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(rowIds()).toEqual([21, 22, 23, 24]));
    expect(warnings(22)).toEqual(["Wird nie erreicht, weil „Alle“ darüber für alle gilt."]);
    expect(warnings(21)).toEqual([]);
    expect(row(22).querySelector("[data-chip='personal']")?.textContent).toBe("Persönlich");
    expect(row(21).querySelector("[data-chip='personal']")).toBeNull();
  });

  it("does not warn at a personal rule when the general one above is disabled", async () => {
    mountSub([makeRule({ id: 21, position: 0, name: "Alle", enabled: false }),
      makeRule({ id: 22, position: 1, conditions: [personalCondition] })]);
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(rowIds()).toEqual([21, 22]));
    expect(warnings(22)).toEqual([]);
  });

  it("marks sub rules with the gift flag on the sub tab", async () => {
    mountSub([makeRule({ id: 21, position: 0, include_gifts: true }), makeRule({ id: 22, position: 1 })]);
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(rowIds()).toEqual([21, 22]));
    expect(row(21).querySelector("[data-chip='gifts']")?.textContent).toBe("auch Geschenke");
    expect(row(22).querySelector("[data-chip='gifts']")).toBeNull();
  });

  it("warns at an inherited rule hidden by an own gift rule without conditions", async () => {
    mountSub([gift({ id: 1, name: "Alle Geschenke" }),
      makeRule({ id: 11, include_gifts: true, conditions: [personalCondition] }),
      makeRule({ id: 12, position: 1, include_gifts: true, enabled: false })]);
    await openGiftTab();
    expect(warnings(11)).toEqual(["Wird nie erreicht, weil „Alle Geschenke“ darüber für alle gilt."]);
    expect(warnings(12)).toEqual([]);
    expect(warnings(1)).toEqual([]);
  });

  const SHARED = "Soll mal das eine, mal das andere laufen, nimm beide in eine gemeinsame Regel.";
  async function openTab(event: string, ids: number[]): Promise<void> {
    openKind(event);
    await vi.waitFor(() => expect(rowIds()).toEqual(ids));
  }

  it("adds the shared-rule hint when the hidden rule has no conditions either, on every tab", async () => {
    const follow = (patch: Parameters<typeof makeRule>[0]) => makeRule({ event_type: "channel.follow", ...patch });
    mountSub([follow({ id: 31, position: 0, name: "Erste" }), follow({ id: 32, position: 1, name: "Zweite" }),
      follow({ id: 33, position: 2, name: "Mit Bedingung", conditions: [personalCondition] })]);
    await openTab("channel.follow", [31, 32, 33]);
    expect(warnings(32)).toEqual(["Wird nie erreicht, weil „Erste“ darüber für alle gilt. " + SHARED]);
    expect(warnings(33)).toEqual(["Wird nie erreicht, weil „Erste“ darüber für alle gilt."]);
    expect(warnings(31)).toEqual([]);
  });

  it("gives the shared-rule hint on the sub tab for a non-personal rule", async () => {
    mountSub([makeRule({ id: 21, position: 0, name: "Alle" }), makeRule({ id: 22, position: 1, name: "Noch eine" })]);
    await openTab("alertwerk.sub", [21, 22]);
    expect(warnings(22)).toEqual(["Wird nie erreicht, weil „Alle“ darüber für alle gilt. " + SHARED]);
  });

  describe("hint on the sub tab with gift rules", () => {
    const NEVER = "Wird nie erreicht, weil „Alle“ darüber für alle gilt.";
    const ONLY_GIFTS = "Greift nur noch bei verschenkten Subs, weil „Alle“ darüber für alle Subs gilt.";
    const top = (patch: Parameters<typeof makeRule>[0] = {}) => makeRule({ id: 21, position: 0, name: "Alle", ...patch });
    async function openSub(rules: Rule[], ids: number[]): Promise<void> {
      mountSub(rules);
      await openTab("alertwerk.sub", ids);
      // The gift rules come with the list of all rules; wait until that request has been answered.
      await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => {
        const url = new URL(String(input), "https://alertwerk.test");
        return url.pathname.endsWith("/rules") && !url.searchParams.has("event_type");
      })).toBe(true));
    }

    it("says the rule still works for gifts when nothing without conditions hides it there", async () => {
      await openSub([top(), makeRule({ id: 22, position: 1, include_gifts: true })], [21, 22]);
      await vi.waitFor(() => expect(warnings(22)).toEqual([ONLY_GIFTS]));
    });

    it("says never reached when an active gift rule without conditions hides it for gifts, without the shared hint", async () => {
      await openSub([top(), makeRule({ id: 22, position: 1, include_gifts: true }), gift({ id: 1, name: "Geschenk" })], [21, 22]);
      await vi.waitFor(() => expect(warnings(22)).toEqual([NEVER]));
    });

    it("is reachable again for gifts when that gift rule is off or only a Sonst", async () => {
      await openSub([top(), makeRule({ id: 22, position: 1, include_gifts: true }), gift({ id: 1, enabled: false }),
        gift({ id: 2, is_fallback: true })], [21, 22]);
      await vi.waitFor(() => expect(warnings(22)).toEqual([ONLY_GIFTS]));
    });

    it("gives no shared hint when only the upper rule has the flag", async () => {
      await openSub([top({ include_gifts: true }), makeRule({ id: 22, position: 1 })], [21, 22]);
      await vi.waitFor(() => expect(warnings(22)).toEqual([NEVER]));
    });

    it("adds the shared hint when both rules have the flag", async () => {
      await openSub([top({ include_gifts: true }), makeRule({ id: 22, position: 1, include_gifts: true })], [21, 22]);
      await vi.waitFor(() => expect(warnings(22)).toEqual([NEVER + " " + SHARED]));
    });

    it("keeps a personal rule with the flag reachable for gifts", async () => {
      await openSub([top(), makeRule({ id: 22, position: 1, include_gifts: true, conditions: [personalCondition] })], [21, 22]);
      await vi.waitFor(() => expect(warnings(22)).toEqual([ONLY_GIFTS]));
    });

    it("says never reached for a flagged rule with a sub-only condition, without the shared hint", async () => {
      await openSub([top(), makeRule({ id: 22, position: 1, include_gifts: true,
        conditions: [{ field: "ctx.duration_months", op: "gte", value: 3 }] })], [21, 22]);
      await vi.waitFor(() => expect(warnings(22)).toEqual([NEVER]));
    });

    it("gives no hint at a disabled hidden rule", async () => {
      await openSub([top(), makeRule({ id: 22, position: 1, enabled: false })], [21, 22]);
      expect(warnings(22)).toEqual([]);
    });
  });

  it("stays quiet under a disabled rule, at a Sonst and at a legacy Sonst", async () => {
    const follow = (patch: Parameters<typeof makeRule>[0]) => makeRule({ event_type: "channel.follow", ...patch });
    mountSub([follow({ id: 41, position: 0, enabled: false }), follow({ id: 42, position: 1 }),
      follow({ id: 43, position: 2, is_fallback: true }), follow({ id: 44, position: 3, is_legacy_fallback: true })]);
    await openTab("channel.follow", [41, 42, 43, 44]);
    expect(warnings(42)).toEqual([]);
    expect(warnings(43)).toEqual([]);
    expect(warnings(44)).toEqual([]);
  });

  it("keeps the inherited rows on the gift tab without the shared-rule hint", async () => {
    mountSub([gift({ id: 1, name: "Alle Geschenke" }), makeRule({ id: 11, include_gifts: true })]);
    await openGiftTab();
    expect(warnings(11)).toEqual(["Wird nie erreicht, weil „Alle Geschenke“ darüber für alle gilt."]);
  });

  it("words the add-choice button by Topfi support", async () => {
    const follow = (patch: Parameters<typeof makeRule>[0]) => makeRule({ event_type: "channel.follow", ...patch });
    mountSub([follow({ id: 51 }), makeRule({ id: 52, event_type: "channel.cheer" }), makeRule({ id: 53 })]);
    const button = () => document.querySelector("[data-add-choice]")?.textContent;
    await openTab("channel.follow", [51]);
    fireEvent.click(row(51).querySelector(".rule-info") as HTMLButtonElement);
    await vi.waitFor(() => expect(button()).toBe("+ Zufällig auch anderer Alert"));
    await openTab("channel.cheer", [52]);
    fireEvent.click(row(52).querySelector(".rule-info") as HTMLButtonElement);
    await vi.waitFor(() => expect(button()).toBe("+ Zufällig auch anderer Alert oder Topfi"));
    await openTab("alertwerk.sub", [53]);
    fireEvent.click(row(53).querySelector(".rule-info") as HTMLButtonElement);
    await vi.waitFor(() => expect(button()).toBe("+ Zufällig auch anderer Alert oder Topfi"));
  });

  it("shows the sub-only hint on the inherited row", async () => {
    mountSub([gift({ id: 1, conditions: [{ field: "twitch.tier", op: "eq", value: "1000" }] }),
      makeRule({ id: 11, include_gifts: true, conditions: [{ field: "ctx.duration_months", op: "gte", value: 3 }] })]);
    await openGiftTab();
    expect(warnings(11)).toEqual(["Diese Regel trifft bei verschenkten Subs nie zu, weil „Monate im Voraus“ nur bei Subs vorkommt."]);
  });

  it("stays usable and says so while or after the sub rules fail to load", async () => {
    mountSub([gift({ id: 1 }), makeRule({ id: 11, include_gifts: true })], (url) =>
      url.searchParams.get("event_type") === "alertwerk.sub" ? Response.json({ error: "boom" }, { status: 500 }) : undefined);
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="channel.subscription.gift"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("[data-inherited-status]")?.textContent).toContain("konnten nicht geladen werden"));
    expect(rowIds()).toEqual([1]);
    fireEvent.click(row(1).querySelector(".rule-info") as HTMLButtonElement);
    await vi.waitFor(() => expect((document.getElementById("name") as HTMLInputElement).value).toBe("Regel"));
  });

  it("shows a saved sub rule on the gift tab without reloading", async () => {
    mountSub([gift({ id: 1 }), makeRule({ id: 11, name: "Elf" })]);
    await openSubRule(11);
    await vi.waitFor(() => expect(giftBox()).not.toBeNull());
    fireEvent.click(giftBox()!);
    fireEvent.click(document.querySelector("[data-page-save]") as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
    await openGiftTab();
    expect(rowIds()).toEqual([1, 11]);
    expect(row(11).hasAttribute("data-inherited")).toBe(true);
  });

  it("opens the original sub rule, so the draft is not dirty", async () => {
    mountSub([gift({ id: 1, position: 0 }), makeRule({ id: 11, position: 0, include_gifts: true, name: "Elf" })]);
    await openGiftTab();
    fireEvent.click(row(11).querySelector("[data-open-sub-rule]") as HTMLButtonElement);
    await vi.waitFor(() => expect((document.getElementById("name") as HTMLInputElement).value).toBe("Elf"));
    expect(document.getElementById("rule-form")!.getAttribute("data-dirty")).toBe("false");
  });

  it("moves the focus to the opened rule", async () => {
    mountSub([gift({ id: 1 }), makeRule({ id: 11, include_gifts: true, name: "Elf" })]);
    await openGiftTab();
    fireEvent.click(row(11).querySelector("[data-open-sub-rule]") as HTMLButtonElement);
    await vi.waitFor(() => expect(document.activeElement).toBe(row(11).querySelector(".rule-info")));
  });

  it("refreshes the sub rules after a write that cancelled their first load", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    mountSub([gift({ id: 1 }), makeRule({ id: 11, include_gifts: true })], async (url) => {
      if (url.searchParams.get("event_type") === "alertwerk.sub" && ++calls === 1) {
        await gate;
        return Response.json({ rules: [] });
      }
      return undefined;
    });
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="channel.subscription.gift"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("#rules [data-rule-id='1']")).not.toBeNull());
    fireEvent.click(row(1).querySelector("[role='switch']") as HTMLButtonElement);
    await vi.waitFor(() => expect(row(11)).not.toBeNull());
    expect(document.querySelector("[data-inherited-status]")).toBeNull();
    release();
  });

  it("calls a failed refresh with cached rules possibly outdated", async () => {
    let calls = 0;
    mountSub([gift({ id: 1 }), makeRule({ id: 11, include_gifts: true })], (url) =>
      url.searchParams.get("event_type") === "alertwerk.sub" && ++calls > 1 ? Response.json({ error: "boom" }, { status: 500 }) : undefined);
    await openGiftTab();
    fireEvent.click(row(1).querySelector("[role='switch']") as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("[data-inherited-status]")).not.toBeNull());
    const text = document.querySelector("[data-inherited-status]")!.textContent!;
    expect(text).toContain("veraltet");
    expect(text).not.toContain("nur die eigenen");
    expect(row(11)).not.toBeNull();
  });

  it("describes a row button with its markers and warning", async () => {
    mountSub([makeRule({ id: 21, position: 0, name: "Alle" }),
      makeRule({ id: 22, position: 1, name: "Person", include_gifts: true, conditions: [personalCondition] })]);
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="alertwerk.sub"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(rowIds()).toEqual([21, 22]));
    const ids = (row(22).querySelector(".rule-info") as HTMLElement).getAttribute("aria-describedby")!.split(" ");
    const text = ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(text).toContain("Persönlich");
    expect(text).toContain("auch Geschenke");
    expect(text).toContain("Greift nur noch bei verschenkten Subs");
    expect((row(21).querySelector(".rule-info") as HTMLElement).hasAttribute("aria-describedby")).toBe(false);
  });

  it("does not load the sub rules an extra time after saving a sub rule", async () => {
    const requests = mountSub([makeRule({ id: 11, name: "Elf" })]);
    await openSubRule(11);
    await vi.waitFor(() => expect(giftBox()).not.toBeNull());
    fireEvent.click(giftBox()!);
    fireEvent.click(document.querySelector("[data-page-save]") as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("[data-toast]")?.textContent).toContain("Regel gespeichert"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const subLoads = () => requests.filter((item) => item.method === "GET" && item.path.endsWith("/rules") && item.query === "event_type=alertwerk.sub");
    // first load, the list read inside the write, and the invalidation of the write itself
    expect(subLoads().length).toBeLessThanOrEqual(3);
  });

  it("still shows the inherited rows when a write on the gift tab fails while they load", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    mountSub([gift({ id: 1 }), makeRule({ id: 11, include_gifts: true })], async (url, init) => {
      if (url.searchParams.get("event_type") === "alertwerk.sub" && ++calls === 1) { await gate; return Response.json({ rules: [] }); }
      if (init.method === "PUT") return Response.json({ error: "boom" }, { status: 500 });
      return undefined;
    });
    fireEvent.click(document.querySelector('[data-rule-tabs] [data-event="channel.subscription.gift"]') as HTMLButtonElement);
    await vi.waitFor(() => expect(document.querySelector("#rules [data-rule-id='1']")).not.toBeNull());
    fireEvent.click(row(1).querySelector("[role='switch']") as HTMLButtonElement);
    await vi.waitFor(() => expect(row(11)).not.toBeNull());
    release();
  });
});
