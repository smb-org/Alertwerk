import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { RuleListPanel } from "../../src/dashboard/rules/RuleListPanel";
import { makeTemplateRule, ruleTemplateAllowed, RULE_TEMPLATES } from "../../src/dashboard/rules/rule-draft";
import type { PersonalMediaLibrary } from "../../src/dashboard/rules/personal-media-notes";
import type { AlertChoice } from "../../src/dashboard/rules/rule-types";
import type { PersonalMediaPerson } from "../../src/shared/personal-media";
import type { AlertDocument, CompositionLayer, Rule, RuleCondition, RuleEventType } from "../../src/shared/types";

afterEach(cleanup);

const personA: PersonalMediaPerson = { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [12] };
const table = (media_ids: number[] = [12]): RuleCondition =>
  ({ field: "twitch.user_id", op: "personal_media", value: { people: [{ ...personA, media_ids }] } });
const tier: RuleCondition = { field: "twitch.tier", op: "eq", value: "1000" };
const months: RuleCondition = { field: "ctx.sub_months", op: "gte", value: 12 };

function makeRule(id: number, name: string, all: RuleCondition[] = [], patch: Partial<Rule> = {}): Rule {
  return {
    id, record_id: "record-" + String(id), event_type: "alertwerk.sub", position: id, enabled: true, name,
    conditions: { v: 1, all }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0,
    is_fallback: false, include_gifts: true, always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }],
    needs_remote: false, tts_user_text: null, updated_at: 1, revision: 1, ...patch
  };
}

function alert(type: "video" | "image"): AlertChoice {
  const layer = { id: "l", type, name: "Ebene", x: 0, y: 0, w: 10, h: 10, z: 1, opacity: 1, states: ["normal"],
    media_id: 20, fit: "cover", ...(type === "video" ? { audio: true, loop: false } : {}) } as unknown as CompositionLayer;
  const doc: AlertDocument = {
    v: 2, volume: 1, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "x", read_user_text: false },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000 }, layers: [layer]
  };
  return { id: 3, name: "Sub-Alerts", doc };
}

const library: PersonalMediaLibrary = {
  media: new Map([[12, { name: "a-1.mp4", kind: "video" }]]),
  trash: new Map([[18, { name: "b-1.mp4" }]])
};

const missing = "Bei Person_A fehlt ein Video.";
const noLayer = "„Sub-Alerts“ hat keine Video-Ebene. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.";
const pull = "Zieh diese Regel nach oben, wenn das Video der Person immer laufen soll.";

function mount({ eventType = "alertwerk.sub", rules, subRules = [], alerts = [alert("video")], mediaLibrary }: {
  eventType?: RuleEventType; rules: Rule[]; subRules?: Rule[]; alerts?: AlertChoice[];
  mediaLibrary?: PersonalMediaLibrary | null;
}): void {
  const nothing = vi.fn(async () => undefined);
  const loaded = { data: {}, isPending: false, isFetching: false, isError: false, error: null };
  render(<RuleListPanel query="" onQuery={nothing} eventType={eventType} eventLabel="Sub" rules={rules} subRules={subRules}
    allRules={[...rules, ...subRules]} alerts={alerts} lists={[]} counters={[]} selectedId={undefined} busy={false}
    loading={loaded} subLoading={loaded} loadingAnnounced={false} alertsLoading={false} templateOpen onToggleTemplates={nothing}
    onTemplate={nothing} onNewRule={nothing} onOpenSubRule={nothing} onSelect={nothing} onEdit={nothing} onDuplicate={nothing}
    onToggle={nothing} onDelete={nothing} onMove={nothing} openDrafts={new Set()}
    {...(mediaLibrary === undefined ? {} : { mediaLibrary })} />);
}

const row = (id: number) => document.querySelector(`[data-rule-id="${String(id)}"]`) as HTMLElement;
const chip = (id: number) => row(id).querySelector('[data-chip="personal"]');
/** Every sentence of a row, in order. */
const notes = (id: number) => [...row(id).querySelectorAll("[data-rule-warning]")]
  .map((node) => node.textContent!.trim());
const tableWarnings = (id: number) => [...row(id).querySelectorAll("[data-table-warning]")]
  .map((node) => node.textContent);

describe("Markierung „Persönlich“", () => {
  it("steht an einer Regel nur mit Tabelle, auch als übernommene Regel", () => {
    mount({ rules: [makeRule(1, "Videos", [table()])] });
    expect(chip(1)).toHaveTextContent("Persönlich");
    cleanup();
    mount({ eventType: "channel.subscription.gift", rules: [], subRules: [makeRule(1, "Videos", [table()])] });
    expect(chip(1)).toHaveTextContent("Persönlich");
  });
});

describe("Regel darüber geht vor", () => {
  const above = (id: number, name: string) => makeRule(id, name, [tier]);

  it("nennt eine, zwei und drei Regeln", () => {
    mount({ rules: [above(1, "Ab 12 Monaten"), makeRule(5, "Videos", [table()])] });
    expect(notes(5)).toEqual([`„Ab 12 Monaten“ steht darüber und geht vor, wenn sie passt. ${pull}`]);
    cleanup();
    mount({ rules: [above(1, "A"), above(2, "B"), makeRule(5, "Videos", [table()])] });
    expect(notes(5)).toEqual([`„A“ und eine weitere stehen darüber und gehen vor, wenn sie passen. ${pull}`]);
    cleanup();
    mount({ rules: [above(1, "A"), above(2, "B"), above(3, "C"), makeRule(5, "Videos", [table()])] });
    expect(notes(5)).toEqual([`„A“ und 2 weitere stehen darüber und gehen vor, wenn sie passen. ${pull}`]);
  });

  it("fehlt an einer ausgeschalteten Regel und weicht „Wird nie erreicht“", () => {
    mount({ rules: [above(1, "A"), makeRule(5, "Videos", [table([99])], { enabled: false })], mediaLibrary: library });
    expect(notes(5)).toEqual([]);
    cleanup();
    mount({ rules: [above(1, "A"), makeRule(2, "Alle"), makeRule(5, "Videos", [table()], { include_gifts: false })] });
    expect(notes(5)).toEqual(["Wird nie erreicht, weil „Alle“ darüber für alle gilt."]);
  });

  describe("im Reiter „Verschenkte Subs“", () => {
    const gift = makeRule(9, "Großes Geschenk", [{ field: "twitch.total", op: "gte", value: 5 }],
      { event_type: "channel.subscription.gift", include_gifts: false });

    it("nennt die eigene Geschenk-Regel ohne den Rat zum Ziehen", () => {
      mount({ eventType: "channel.subscription.gift", rules: [gift], subRules: [makeRule(5, "Videos", [table()])] });
      expect(notes(5)).toEqual(["„Großes Geschenk“ ist eine Geschenk-Regel und geht bei verschenkten Subs vor, wenn sie passt. " +
        "Übernommene Sub-Regeln stehen immer dahinter."]);
    });

    it("schickt für eine übernommene Sub-Regel in den Reiter „Subs“ und übergeht unerreichbare", () => {
      mount({ eventType: "channel.subscription.gift", rules: [],
        subRules: [makeRule(1, "Nie", [months]), above(2, "Ab 12 Monaten"), makeRule(5, "Videos", [table()])] });
      expect(notes(5)).toEqual(["„Ab 12 Monaten“ steht darüber und geht vor, wenn sie passt. " +
        "Zieh diese Regel im Reiter „Subs“ nach oben, wenn das Video der Person immer laufen soll."]);
    });

    it("zeigt Hinweise und Warnungen der Tabelle in dieser Reihenfolge", () => {
      mount({ eventType: "channel.subscription.gift", rules: [gift], subRules: [makeRule(5, "Videos", [table([99])])],
        mediaLibrary: library });
      expect(notes(5)).toHaveLength(2);
      expect(notes(5)[0]).toMatch(/^„Großes Geschenk“/u);
      expect(tableWarnings(5)).toEqual([missing]);
    });
  });
});

describe("Warnungen der Tabelle in der Regelzeile", () => {
  it.each([
    ["fehlt", [99]], ["liegt im Papierkorb", [18]], ["hat keines", []]
  ])("warnt, wenn ein Video %s", (_case, ids) => {
    mount({ rules: [makeRule(5, "Videos", [table(ids)])], mediaLibrary: library });
    expect(tableWarnings(5)).toEqual([missing]);
    const warning = row(5).querySelector("[data-table-warning]")!;
    expect(warning.querySelector("svg.icon")).not.toBeNull();
    const info = row(5).querySelector(".rule-info")!;
    expect(info.getAttribute("aria-describedby")).toContain("rule-hint-5");
  });

  it("nennt den Alert ohne Ziel-Ebene, auch ohne Stand der Mediathek", () => {
    for (const mediaLibrary of [library, null, undefined]) {
      mount({ rules: [makeRule(5, "Videos", [table([12])])], alerts: [alert("image")],
        ...(mediaLibrary === undefined ? {} : { mediaLibrary }) });
      expect(tableWarnings(5)).toEqual([noLayer]);
      cleanup();
    }
  });

  it("erklärt ohne Stand der Mediathek kein Video für fehlend", () => {
    mount({ rules: [makeRule(5, "Videos", [table([99])])], mediaLibrary: null });
    expect(notes(5)).toEqual([]);
  });

  it("steht hinter der vorhandenen Warnung", () => {
    mount({ rules: [makeRule(1, "A", [tier]), makeRule(5, "Videos", [table([99])])], mediaLibrary: library });
    expect(notes(5)).toEqual([`„A“ steht darüber und geht vor, wenn sie passt. ${pull}${missing}`]);
  });

  it("lässt Regeln ohne Tabelle unverändert", () => {
    mount({ rules: [makeRule(1, "A", [tier]), makeRule(2, "B", [tier])], alerts: [alert("image")], mediaLibrary: library });
    expect(notes(1)).toEqual([]);
    expect(notes(2)).toEqual([]);
  });
});

describe("Vorlagen", () => {
  const alerts = [{ id: 3, name: "Alert 3" }, { id: 4, name: "Alert 4" }];
  const entry = () => document.querySelector<HTMLButtonElement>('[data-template-kind="Persönliche Videos"]')!;

  it("bietet „Persönliche Videos“ nur auf der Sub-Linie an", () => {
    mount({ rules: [] });
    expect(entry().disabled).toBe(false);
    cleanup();
    mount({ eventType: "channel.raid", rules: [] });
    expect(entry().disabled).toBe(true);
    expect(ruleTemplateAllowed("Persönliche Videos", "channel.subscription.gift")).toBe(false);
  });

  it("sperrt die vorhandenen Vorlagen wie zuvor", () => {
    const allowed = (type: RuleEventType) => RULE_TEMPLATES.map(({ kind }) => kind)
      .filter((kind) => ruleTemplateAllowed(kind, type));
    expect(allowed("channel.raid")).toEqual(["Bot-Schutz", "Stammraider"]);
    expect(allowed("alertwerk.sub"))
      .toEqual(["Bot-Schutz", "Erster Sub", "Upgrade", "Topfi teilweise", "Persönliche Videos"]);
    expect(ruleTemplateAllowed("Unbekannt", "alertwerk.sub")).toBe(false);
  });

  it("ergibt eine Sub-Regel mit leerer Tabelle und dem ersten Alert", () => {
    const rule = makeTemplateRule("Persönliche Videos", "alertwerk.sub", alerts);
    expect(rule.name).toBe("Persönliche Videos");
    expect(rule.event_type).toBe("alertwerk.sub");
    expect(rule.conditions.all).toEqual([{ field: "twitch.user_id", op: "personal_media", value: { people: [] } }]);
    expect(rule.choices).toEqual([{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }]);
    expect(rule.always_actions).toEqual([]);
  });

  it("ergibt für die vorhandenen Vorlagen dieselben Entwürfe", () => {
    const conditions = (kind: string, type: RuleEventType) => makeTemplateRule(kind, type, alerts).conditions.all;
    expect(conditions("Stammraider", "channel.raid")).toEqual([{ field: "twitch.viewers", op: "gte", value: 10 }]);
    expect(conditions("Bot-Schutz", "channel.raid")).toEqual([{ field: "ctx.blocked", op: "eq", value: true }]);
    expect(conditions("Erster Sub", "alertwerk.sub").map((item) => item.field)).toEqual(["ctx.sub_kind", "ctx.first_sub"]);
    expect(conditions("Upgrade", "alertwerk.sub").map((item) => item.field)).toEqual(["ctx.sub_kind", "ctx.upgrade"]);
    expect(conditions("Topfi teilweise", "alertwerk.sub")).toEqual([{ field: "ctx.sub_kind", op: "eq", value: "new" }]);
  });
});
