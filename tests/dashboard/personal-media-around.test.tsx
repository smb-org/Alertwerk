import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Detail } from "../../src/dashboard/changes/Detail";
import { changedRows, issueText } from "../../src/dashboard/changes/texts";
import { EventLogSection } from "../../src/dashboard/event-log/EventLogSection";
import { MediaSection } from "../../src/dashboard/sections/MediaSection";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import type { ChangeDetailElement, ChangeState } from "../../src/shared/changes";
import { renderDashboard } from "./test-utils";

afterEach(() => { vi.unstubAllGlobals(); });

function stubApi(answer: (path: string, method: string) => Response): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace("/api/c/1234", "");
    calls.push(path);
    return answer(path, init.method ?? "GET");
  }));
  return calls;
}

const person = (id: number, mediaIds: number[], name = `Person_${String.fromCharCode(64 + id)}`) =>
  ({ user_id: String(1000 + id), login: name.toLowerCase(), display_name: name, media_ids: mediaIds });
const table = (...people: unknown[]) => ({ field: "twitch.user_id", op: "personal_media", value: { people } });
const tier = { field: "twitch.tier", op: "eq", value: "1000" };
const rule = (...all: unknown[]): ChangeState => ({ name: "Persönliche Videos", event_type: "alertwerk.sub", enabled: 1,
  conditions: { v: 1, all }, choices: [], always_actions: [] });
const element = (before: ChangeState | null, after: ChangeState | null): ChangeDetailElement => ({ id: 1, kind: "rule",
  key: "rec-1", name: "Persönliche Videos", summary: { fields: ["conditions"] }, refs: null, before, after, available: true });
const names = new Map([[1, "a-1.mp4"], [2, "a-2.mp4"], [3, "b-1.mp4"]]);

describe("Event-Log: Videos je Person", () => {
  async function open(type: string, playback: Record<string, unknown>, rules: unknown[] = []): Promise<void> {
    const event = { seq: 41, received_at: 1_735_812_000_000, type, user_name: "Person_A", summary: "Sub", status: "done",
      is_test: true };
    stubApi((path) => path === "/events" ? Response.json({ events: [event], next_before: null })
      : path === "/events/41" ? Response.json({ event, playback, trace: { rules }, history: [], actions: [] })
        : Response.json({}));
    renderDashboard(<><Toasts /><EventLogSection channelId="1234" active /></>);
    await waitFor(() => expect(document.querySelectorAll("button[data-event-seq]")).toHaveLength(1));
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);
    await screen.findByText("So wurde entschieden");
  }

  const trace = [{ id: 7, name: "Persönliche Videos", record_id: "rec-1", outcome: "matched",
    conditions: [{ field: "twitch.user_id", op: "personal_media", result: "true", actual: "1001" }] }];

  it.each([
    ["channel.subscribe", "Abonnent (Nutzer): Video je Person"],
    ["channel.subscription.gift", "Verschenker (Nutzer): Video je Person"]
  ])("names the check of a %s in the trace", async (type, text) => {
    await open(type, { scene: {} }, trace);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("steht in der Regel");
  });

  it("names the personal video that played", async () => {
    await open("channel.subscribe", { scene: {},
      media_choice: { media_id: 1, name: "a-1.mp4", kind: "video", personal: true } });
    expect(screen.getByText("Persönliches Video").nextElementSibling).toHaveTextContent(/^a-1\.mp4$/u);
    expect(screen.queryByText("Medium")).toBeNull();
  });

  it.each([
    ["no_video", "Kein Video der Person vorhanden, der Alert lief unverändert."],
    ["no_layer", "Der Alert hat keine Video-Ebene, er lief unverändert."]
  ])("says why no personal video played: %s", async (issue, sentence) => {
    await open("channel.subscribe", { scene: {}, personal_media_issue: issue });
    expect(screen.getByText(sentence)).toBeInTheDocument();
  });

  it("keeps the list entry as before", async () => {
    await open("channel.subscribe", { scene: {}, media_choice: { media_id: 7, name: "Intro", kind: "video" } });
    expect(screen.getByText("Medium").nextElementSibling).toHaveTextContent("Intro (Video)");
    expect(screen.queryByText("Persönliches Video")).toBeNull();
    expect(document.body.textContent).not.toContain("lief unverändert");
  });
});

describe("„Benutzt von“: Regeln mit Personen", () => {
  const clip = (used_by: unknown[]) => ({ id: 14, name: "a-1.mp4", kind: "video", mime: "video/mp4", bytes: 100,
    duration_ms: 1000, url: "/clip", used_by });

  async function openCard(used_by: unknown[], remove?: () => Response): Promise<ReturnType<typeof vi.fn>> {
    stubApi((_path, method) => method === "DELETE" && remove ? remove() : Response.json({ media: [clip(used_by)] }));
    const onJump = vi.fn();
    renderDashboard(<><Toasts /><MediaSection channelId="1234" onJump={onJump} /></>);
    fireEvent.click(await screen.findByRole("button", { name: "a-1.mp4" }));
    return onJump;
  }

  const entries = () => [...screen.getByRole("list", { name: "Benutzt von" }).children].map((item) => item.textContent);

  it("names one person and jumps to the rule", async () => {
    const onJump = await openCard([{ kind: "rule", id: 9, name: "Persönliche Videos", people: ["Person_A"] }]);
    expect(entries()).toEqual(["Regel „Persönliche Videos“ · Person_A"]);
    fireEvent.click(screen.getByRole("button", { name: "Regel Persönliche Videos öffnen" }));
    expect(onJump).toHaveBeenCalledWith({ kind: "rule", ruleId: 9 });
  });

  it("counts several people and lists alert and rule once each", async () => {
    await openCard([
      { kind: "alert", id: 9, name: "Sub Alerts", layer: "Video" },
      { kind: "rule", id: 9, name: "Persönliche Videos", people: ["Person_A", "Person_B", "Person_C"] }
    ]);
    expect(entries()).toEqual(["Sub Alerts", "Regel „Persönliche Videos“ · 3 Personen"]);
  });

  it("names a widget and jumps to it", async () => {
    const used = [{ kind: "widget", id: 3, name: "Sponsoren" }];
    vi.stubGlobal("confirm", () => true);
    const onJump = await openCard(used, () => Response.json({ error: "in_use", used_by: used }, { status: 409 }));
    expect(entries()).toEqual(["Widget „Sponsoren“"]);
    fireEvent.click(screen.getByRole("button", { name: "Widget Sponsoren öffnen" }));
    expect(onJump).toHaveBeenCalledWith({ kind: "widget", widgetId: 3 });
    fireEvent.click(screen.getByRole("button", { name: "Medium a-1.mp4 löschen" }));
    expect(await screen.findByText("Medium wird noch verwendet: Widget „Sponsoren“")).toBeInTheDocument();
  });

  it("names the rule when deleting is refused", async () => {
    const used = [{ kind: "alert", id: 3, name: "Sub Alerts" },
      { kind: "rule", id: 9, name: "Persönliche Videos", people: ["Person_A"] }];
    vi.stubGlobal("confirm", () => true);
    await openCard(used, () => Response.json({ error: "in_use", used_by: used }, { status: 409 }));
    fireEvent.click(screen.getByRole("button", { name: "Medium a-1.mp4 löschen" }));
    expect(await screen.findByText("Medium wird noch verwendet: Sub Alerts, Regel „Persönliche Videos“"))
      .toBeInTheDocument();
  });
});

describe("Verlauf: Videos je Person", () => {
  const rows = (before: ChangeState | null, after: ChangeState | null) =>
    changedRows(element(before, after), names).map(({ label, before: old, after: now }) => [label, old, now]);

  it("shows a swapped video although the number is the same", () => {
    expect(rows(rule(table(person(1, [1]), person(2, [3]))), rule(table(person(1, [2]), person(2, [3])))))
      .toEqual([["Video je Person", "Person_A: a-1.mp4", "Person_A: a-2.mp4"]]);
  });

  it("shows added and removed people, and renamed ones with both names", () => {
    expect(rows(rule(table(person(1, [1]), person(2, [3]))), rule(table(person(1, [1]), person(3, [1, 2])))))
      .toEqual([["Video je Person", "Person_B: b-1.mp4\nPerson_C: nicht eingetragen",
        "Person_B: nicht eingetragen\nPerson_C: a-1.mp4, a-2.mp4"]]);
    expect(rows(rule(table(person(1, [1]))), rule(table(person(1, [1], "Neu_A")))))
      .toEqual([["Video je Person", "Person_A: a-1.mp4", "Neu_A: a-1.mp4"]]);
  });

  it("names five people and counts the rest", () => {
    const people = (video: number) => Array.from({ length: 8 }, (_, index) => person(index + 1, [video]));
    const [row] = rows(rule(table(...people(1))), rule(table(...people(2))));
    expect(row![1]).toBe(["A", "B", "C", "D", "E"].map((x) => `Person_${x}: a-1.mp4`).join("\n") + "\nund 3 weitere");
    expect(row![2]).toContain("Person_E: a-2.mp4\nund 3 weitere");
    expect(row![2]).not.toContain("Person_F");
  });

  it("numbers a video the library does not know", () => {
    expect(rows(rule(table(person(1, [12]))), rule(table(person(1, [])))))
      .toEqual([["Video je Person", "Person_A: Video Nr. 12", "Person_A: kein Video"]]);
  });

  it("keeps the other conditions in their own row", () => {
    expect(rows(rule(table(person(1, [1]))), rule(tier, table(person(1, [2])))).map(([label]) => label))
      .toEqual(["Bedingungen", "Video je Person"]);
  });

  it("shows a removed table", () => {
    expect(rows(rule(table()), rule())).toEqual([["Video je Person", "Tabelle ohne Personen", "keine Tabelle"]]);
  });

  it("leaves states without a table and unchanged tables as before", () => {
    expect(rows(rule(), rule(tier)).map(([label]) => label)).toEqual(["Bedingungen"]);
    expect(rows(rule(table(person(1, [1]))), rule(tier, table(person(1, [1])))).map(([label]) => label))
      .toEqual(["Bedingungen"]);
  });

  it.each([
    ["not an object", "kaputt" as ChangeState],
    ["broken conditions", { conditions: { unreadable: "{" } }],
    ["a null condition", rule(null)],
    ["people not a list", rule({ field: "twitch.user_id", op: "personal_media", value: { people: 3 } })],
    ["an unreadable row", rule(table(null))]
  ])("never throws on an unreadable state: %s", (_name, broken) => {
    expect(rows(broken, rule(table(person(1, [1]))))).toHaveLength(1);
    expect(rows(rule(table(person(1, [1]))), broken)).toHaveLength(1);
    expect(rows(rule(table(person(1, [1]))), broken)[0]![0]).toBe("Bedingungen");
  });

  it("loads the names of the videos from the library", async () => {
    const calls = stubApi((path) => path === "/changes/1" ? Response.json({ seq: 1, at: Date.now(),
      expires_at: Date.now() + 86_400_000, actor: { kind: "system" }, action: "update", origin: null, reason: null,
      element_count: 1, restorable: false, state_lost: false, remaining_elements: 0, next_cursor: null,
      elements: [element(rule(table(person(1, [1]))), rule(table(person(1, [12]))))] })
      : path === "/media" ? Response.json({ media: [{ id: 1, name: "a-1.mp4" }] }) : Response.json({}));
    renderDashboard(<Detail channelId="1234" seq={1} foreign={null} working={false} primary={false} focus={false}
      onBack={() => undefined} onBringBack={() => undefined} />);
    const view = within(await screen.findByRole("table"));
    expect(await view.findByText("Person_A: a-1.mp4")).toBeInTheDocument();
    expect(view.getByText("Person_A: Video Nr. 12")).toBeInTheDocument();
    expect(calls).toContain("/media");
  });
});

describe("Zurückholen: fehlendes Medium", () => {
  it("covers deleted and excluded media, with and without a name", () => {
    const tail = " kommt nicht mit zurück: Es ist endgültig gelöscht oder vom Zurückholen ausgenommen. Es fehlt danach.";
    expect(issueText({ code: "media_missing", name: "a-1.mp4" }, {})).toBe(`Das Medium „a-1.mp4“${tail}`);
    expect(issueText({ code: "media_missing" }, {})).toBe(`Das Medium${tail}`);
  });
});
