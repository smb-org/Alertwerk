import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventStream } from "../../src/dashboard/live/EventStream";
import { buildEntries, findEntries } from "../../src/dashboard/search/entries";
import { RuleLinks } from "../../src/dashboard/search/RuleLinks";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { setup } from "./settings-test-utils";
import { renderDashboard } from "./test-utils";

afterEach(() => vi.unstubAllGlobals());

const rule = (id: number, name: string, eventType = "channel.raid") => ({
  id, record_id: `r${String(id)}`, revision: 1, position: id, event_type: eventType, name, enabled: true,
  conditions: { all: [] }, always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 41 }] }],
  cooldown_s: 0, cooldown_scope: "rule", cooldown_key_field: null, priority: 0, tts_user_text: null, text_override: null,
  is_fallback: false, is_legacy_fallback: false, needs_remote: false, updated_at: 1
});

function stubApi(rules = [rule(1, "Große Welle"), rule(2, "Stammraider")], role = "owner") {
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path === "/api/channels") return Response.json({ channels: [
      { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role }
    ] });
    if (path.endsWith("/rules/counts")) return Response.json({ counts: {} });
    if (path.endsWith("/rules")) return Response.json({ rules });
    if (path.endsWith("/alerts")) return Response.json({ alerts: [] });
    if (path.endsWith("/media")) return Response.json({ media: [] });
    if (path.endsWith("/counters")) return Response.json({ counters: [{ name: "tode", label: "Tode", value: 7 }] });
    if (path.endsWith("/lists")) return Response.json({ lists: [] });
    if (path.endsWith("/config")) return Response.json({ config: {}, block_terms: [], revision: 1 });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

async function search(text: string) {
  await screen.findByRole("navigation", { name: "Einstellungsbereiche" });
  fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
  const input = await screen.findByRole("combobox", { name: /suchen/u });
  fireEvent.change(input, { target: { value: text } });
  return input;
}

describe("Schnellsuche", () => {
  it("springt mit den Pfeilen und Enter zu einer Regel und öffnet sie", async () => {
    stubApi();
    renderDashboard(<SettingsPage channelId="1234" />);
    const input = await search("raid");
    await screen.findByRole("option", { name: /Große Welle/u });
    const options = () => within(screen.getByRole("listbox", { name: "Treffer" })).getAllByRole("option");
    expect(input).toHaveAttribute("aria-activedescendant", options()[0]!.id);
    const wanted = options().findIndex((item) => item.textContent!.startsWith("Stammraider"));
    for (let step = 0; step < wanted; step += 1) fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(options()[wanted]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.queryByRole("dialog", { name: "Schnellsuche" })).not.toBeInTheDocument();
    await waitFor(() => expect(document.querySelector<HTMLTextAreaElement>("#rule-form") && screen.getByRole("textbox",
      { name: "Name der Regel" })).toHaveValue("Stammraider"));
  }, 20_000);

  it("behält beim Sprung den Regelentwurf wie beim Klick in der Liste", async () => {
    stubApi();
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    renderDashboard(<SettingsPage channelId="1234" />);
    fireEvent.keyDown(await search("Stammraider"), { key: "Enter" });
    const name = await screen.findByRole("textbox", { name: "Name der Regel" });
    await waitFor(() => expect(name).toHaveValue("Stammraider"));
    fireEvent.change(name, { target: { value: "Geändert" } });

    const input = await search("Große Welle");
    await screen.findByRole("option", { name: /Große Welle/u });
    fireEvent.keyDown(input, { key: "Enter" });
    // Seit #205 bleibt der Entwurf an seiner Regel; der Sprung fragt nicht mehr.
    await waitFor(() => expect(name).toHaveValue("Große Welle"));
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.keyDown(await search("Stammraider"), { key: "Enter" });
    await waitFor(() => expect(name).toHaveValue("Geändert"));
  }, 20_000);

  it("schließt mit Escape und gibt den Fokus zurück, neben anderen Dialogen bleibt sie zu", async () => {
    stubApi();
    renderDashboard(<SettingsPage channelId="1234" />);
    await screen.findByRole("heading", { name: "Pult" });
    const opener = screen.getAllByRole("button", { name: "Schnellsuche öffnen" })[0]!;
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(screen.getByRole("combobox", { name: /suchen/u }), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Schnellsuche" })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();

    const other = document.body.appendChild(document.createElement("dialog"));
    other.setAttribute("open", "");
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    expect(screen.queryByRole("dialog", { name: "Schnellsuche" })).not.toBeInTheDocument();
    other.remove();
  });

  it("führt mit „Szenen“ zur Liste und mit der Szenengröße in die erste Szene", () => {
    const targets = Object.fromEntries(buildEntries({}, false).map(({ key, label, hint, target }) => [key, { label, hint, target }]));
    expect(targets["view:scene"]).toEqual({ label: "Szenen", hint: undefined, target: { kind: "view", view: "scene" } });
    expect(targets["set:Szenengröße und Hintergrund"]).toMatchObject({ hint: "Szenen", target: { kind: "scene", scene: "main" } });
    expect(findEntries(buildEntries({}, false), "szene").hits.map(({ key }) => key)).toContain("view:scene");
  });

  it("zeigt die Testlinie und ihre Regeln nur dem Admin und begrenzt volle Gruppen", () => {
    const rules = [rule(9, "Nur Test", "alertwerk.test")] as never;
    const keys = (admin: boolean) => buildEntries({ rules }, admin).map((entry) => entry.key);
    expect(keys(false)).not.toContain("rule:9");
    expect(keys(false)).not.toContain("line:alertwerk.test");
    expect(keys(true)).toContain("rule:9");

    const media = Array.from({ length: 300 }, (_, id) => ({ id, name: `Clip ${String(id)}`, kind: "video" }));
    const found = findEntries(buildEntries({ media }, false), "clip");
    expect(found.total).toBe(300);
    expect(found.hits).toHaveLength(60);
    const empty = findEntries(buildEntries({ media }, false), "");
    expect(new Set(empty.hits.map((entry) => entry.group))).toEqual(new Set(["Seiten", "Linien"]));
    expect(empty.hits).toHaveLength(empty.total);
  });
});

describe("Stellen, die ein Sprung selbst drückt", () => {
  // Gedrückt wird nur, was auf- oder zuklappt. Wer hier etwas ergänzt, prüft unten, dass es nichts sendet.
  const clicked = ["[data-gifts-open]", "[data-topfi-secrets] summary"];

  it("sind genau diese", () => {
    expect(buildEntries({ trashed: true }, true).flatMap(({ target }) =>
      target.kind === "view" && target.click ? [target.anchor] : [])).toEqual(clicked);
  });

  it.each([["Geschenk-Filter", clicked[0]!], ["Topfi-Zugangsdaten", clicked[1]!]])(
    "%s klappt nur auf, ohne zu schreiben", async (label, selector) => {
      const confirm = vi.fn(() => true);
      vi.stubGlobal("confirm", confirm);
      const { calls } = await setup({ topfiNotConfigured: false,
        topfiStatus: { configured: true, credentials_stored: true, enabled: true, ready: true, checking: false, last: null } });
      const input = await search(label);
      let pressed = 0;
      document.addEventListener("click", (event) => {
        if (event.target instanceof Element && event.target.closest(selector)) pressed += 1;
      }, true);
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(pressed).toBe(1));
      expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
      expect(confirm).not.toHaveBeenCalled();
    }, 20_000);
});

describe("Wege vom Ereignis zur Regel", () => {
  const links = (ruleId: number | null, type = "channel.raid", onJump = vi.fn(), ref: Record<string, unknown> = {}) =>
    <RuleLinks channelId="1234" type={type} event={{ rule_id: ruleId, ...ref }} admin={false} className="btn-small"
      onJump={onJump} />;

  it("öffnet die Regel oder legt eine neue auf der passenden Linie an", async () => {
    stubApi([{ ...rule(1, "Große Welle", "alertwerk.sub"), record_id: "kennung", revision: 1 }]);
    const onJump = vi.fn();
    renderDashboard(links(1, "channel.subscription.message", onJump, { rule_record_id: "kennung", rule_revision: 1 }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Zur Regel" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Zur Regel" }));
    fireEvent.click(screen.getByRole("button", { name: "Neue Regel für Sub" }));
    expect(onJump.mock.calls).toEqual([[{ kind: "rule", ruleId: 1 }], [{ kind: "newRule", eventType: "alertwerk.sub" }]]);
  });

  it("sagt, wenn die Regel gelöscht oder ihre Nummer neu vergeben ist", async () => {
    stubApi([rule(1, "Anders", "channel.follow")]);
    const view = renderDashboard(<div data-testid="links">{links(1)}</div>);
    const box = within(view.getByTestId("links"));
    expect(await box.findByText("Regel gelöscht")).toBeInTheDocument();
    expect(box.queryByRole("button", { name: "Zur Regel" })).not.toBeInTheDocument();
  });

  it("rät bei alten Ereignissen nicht, welche Regel es war", async () => {
    stubApi([rule(1, "Große Welle")]);
    renderDashboard(links(1));
    expect(await screen.findByText("Regel nicht eindeutig")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Zur Regel" })).not.toBeInTheDocument();
  });

  it.each([
    ["unverändert", { rule_record_id: "kennung", rule_revision: 2 }, true, null],
    ["geändert", { rule_record_id: "kennung", rule_revision: 1 }, true, "Seitdem geändert"],
    ["gelöscht, Nummer neu vergeben", { rule_record_id: "weg", rule_revision: 2 }, false, "Regel gelöscht"]
  ])("folgt der Kennung der Regel: %s", async (_name, ref, linked, note) => {
    // Die Regel heißt nach der Kennung 7, das Ereignis nennt die Nummer 1.
    stubApi([{ ...rule(7, "Große Welle"), record_id: "kennung", revision: 2 }, rule(1, "Neue Regel")]);
    const onJump = vi.fn();
    renderDashboard(links(1, "channel.raid", onJump, ref));
    if (note) expect(await screen.findByText(note)).toBeInTheDocument();
    if (!linked) {
      expect(screen.queryByRole("button", { name: "Zur Regel" })).not.toBeInTheDocument();
      return;
    }
    await waitFor(() => expect(screen.getByRole("button", { name: "Zur Regel" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Zur Regel" }));
    expect(onJump).toHaveBeenCalledWith({ kind: "rule", ruleId: 7 });
  });

  it("bietet für Ereignisse ohne Linie nichts an", () => {
    stubApi();
    renderDashboard(links(null, "stream.online"));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("Ereignisstrom", () => {
  it("öffnet mit der Zeile das Ereignis und mit dem Regelnamen die Regel", async () => {
    const event = (seq: number, ruleId: number, name: string) => ({ seq, type: "channel.raid", user_name: `Gast${String(seq)}`,
      status: "done", rule_id: ruleId, rule_name: name, received_at: 1,
      rule_record_id: `kennung-${String(ruleId)}`, rule_revision: 1 });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => Response.json(String(input).includes("/rules")
      ? { rules: [{ ...rule(1, "Große Welle"), record_id: "kennung-1", revision: 1 }] } : { events: [event(7, 1, "Große Welle"), event(6, 9, "Alte Regel")] })));
    const onOpenEvent = vi.fn();
    const onJump = vi.fn();
    renderDashboard(<EventStream channelId="1234" active admin={false} onOpenEvent={onOpenEvent} onJump={onJump} />);
    fireEvent.click(await screen.findByRole("button", { name: "Zur Regel Große Welle" }));
    expect(onJump).toHaveBeenCalledWith({ kind: "rule", ruleId: 1 });
    expect(onOpenEvent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Gast7/u }));
    expect(onOpenEvent).toHaveBeenCalledWith(7);
    expect(screen.queryByRole("button", { name: "Zur Regel Alte Regel" })).not.toBeInTheDocument();
    expect(screen.getByText("Alte Regel")).toBeInTheDocument();
  });
});
