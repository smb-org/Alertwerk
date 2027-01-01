import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conflictLineText, conflictText, notShownText, removedText, saveRefusedText } from "../../src/dashboard/scenes/scene-texts";
import { emptyDraft } from "../../src/dashboard/scenes/scene-draft";
import type { Conflict } from "../../src/dashboard/scenes/scene-conflicts";
import { chatStateText } from "../../src/dashboard/widgets/widget-texts";
import { ApiError } from "../../src/dashboard/data/api";
import { clearToast, getToastSnapshot, toast } from "../../src/dashboard/shell/toast";
import { alertWith, discard, drag, openScene, row, save, saveButton, saveState, server, startServer, target, widget } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

beforeEach(startServer);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); clearToast(); });

const eye = (id: string) => row(id)!.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
const status = () => document.querySelector<HTMLElement>(".scene-placement-status")!;
const sub = (id: string) => row(id)!.querySelector(".scene-list-sub")!;
const mark = (element: Element) => element.querySelector(".draft-mark")?.textContent;
const away = (id: string) => document.querySelector<HTMLElement>(`[data-away-id="${id}"]`)!;
const peekButton = () => screen.getByRole("button", { name: "Gespeicherten Stand zeigen" });
const OPEN_LINE = "Noch nicht gespeichert: Im Stream gilt der alte Stand.";

const hidden = () => [widget([{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }], { shown_in: [] })];

describe("Zeilen der Liste", () => {
  it("nennt beim Alert das Ein- und Ausschalten und den neuen Platz, mit Regel und im Namen", async () => {
    server.alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: true, place: null }])];
    await openScene("main");
    expect(row("41")).toHaveAccessibleName("Raid, läuft hier");
    expect(row("41")!.querySelector(".draft-mark")).toBeNull();
    fireEvent.click(eye("41"));
    expect(mark(sub("41"))).toBe("wird ausgeschaltet");
    expect(sub("41")).toHaveTextContent("wird ausgeschaltet · in keiner Regel");
    expect(row("41")).toHaveAccessibleName("Raid, wird ausgeschaltet");
    expect(eye("41")).toHaveAccessibleName("Raid in Gaming einschalten");
    expect(eye("41")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(eye("41"));
    drag("41", [50, 0]);
    expect(mark(sub("41"))).toBe("neuer Platz");
    expect(sub("41")).toHaveTextContent("neuer Platz · läuft hier · in keiner Regel");
    expect(row("41")).toHaveAccessibleName("Raid, neuer Platz, läuft hier");
  });

  it("nennt bei einem ausgeschalteten Alert das Einschalten und den neuen Platz", async () => {
    server.alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [], { places: [{ overlay: "main", on: false, place: null }] })];
    await openScene("main");
    drag("41", [50, 0]);
    expect(mark(sub("41"))).toBe("neuer Platz");
    expect(row("41")).toHaveAccessibleName("Raid, neuer Platz, aus, dann nirgends zu sehen");
    fireEvent.click(eye("41"));
    expect(mark(sub("41"))).toBe("wird eingeschaltet");
  });

  it("nennt beim Widget Ein- und Ausblenden und den neuen Platz", async () => {
    await openScene("main");
    drag("widget:7", [50, 0]);
    expect(mark(sub("widget:7"))).toBe("neuer Platz");
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, neuer Platz, eingeblendet");
    discard();
    fireEvent.click(eye("widget:7"));
    expect(mark(sub("widget:7"))).toBe("wird ausgeschaltet");
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, wird ausgeschaltet");
  });

  it("nennt das Einblenden und den neuen Platz eines ausgeblendeten Widgets", async () => {
    server.widgets = hidden();
    await openScene("main");
    drag("widget:7", [50, 0]);
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, neuer Platz, ausgeblendet");
    fireEvent.click(eye("widget:7"));
    expect(mark(sub("widget:7"))).toBe("wird eingeschaltet");
  });

  it("nennt Herausnehmen und Hinzufügen", async () => {
    await openScene("main");
    fireEvent.click(row("widget:7")!);
    fireEvent.click(screen.getByRole("button", { name: "Herausnehmen: Wortliste" }));
    expect(mark(away("widget:7"))).toBe("wird entfernt");
    expect(away("widget:7")).toHaveAccessibleName("Wortliste, nicht in dieser Szene, wird entfernt");
  });

  it("nennt ein hinzugefügtes Widget; aus ist es nur auf Wunsch", async () => {
    server.widgets = [widget([])];
    await openScene("main");
    fireEvent.click(screen.getByRole("button", { name: "Hinzufügen: Wortliste" }));
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, kommt dazu");
    fireEvent.click(eye("widget:7"));
    expect(mark(sub("widget:7"))).toBe("kommt dazu");
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, kommt dazu, ausgeblendet");
  });

  it("nennt bei Topfi den neuen Platz", async () => {
    await openScene("main");
    expect(row("topfi")).toHaveAccessibleName("Topfi, erscheint, wenn Topfi spricht");
    drag("topfi", [50, 0]);
    expect(mark(sub("topfi"))).toBe("neuer Platz");
    expect(row("topfi")).toHaveAccessibleName("Topfi, neuer Platz");
  });

  it("nennt neben dem Ausblenden weiter den Grund, aus dem sich das Widget nicht einblenden lässt", async () => {
    server.widgets = [{ ...server.widgets[0]!, chat: "no_slot" }];
    await openScene("main");
    fireEvent.click(eye("widget:7"));
    const reason = chatStateText("no_slot").text;
    expect(mark(sub("widget:7"))).toBe("wird ausgeschaltet");
    expect(sub("widget:7")).toHaveTextContent(reason);
    expect(row("widget:7")).toHaveAccessibleName(`Wortliste, wird ausgeschaltet, ${reason}`);
    expect(eye("widget:7")).toHaveAccessibleDescription(reason);
  });
});

describe("Zeile über der Bühne", () => {
  it("sagt, dass nichts gespeichert ist, und bei neuer Größe dazu den Weg nach OBS", async () => {
    await openScene("main");
    expect(status()).toHaveAttribute("role", "status");
    expect(status()).not.toHaveTextContent(OPEN_LINE);
    fireEvent.click(eye("41"));
    expect(status()).toHaveTextContent(OPEN_LINE);
    fireEvent.click(screen.getByRole("button", { name: "9:16" }));
    expect(status()).toHaveTextContent(`${OPEN_LINE}Danach in OBS die Quelle auf 1080 × 1920 stellen.`);
    await save();
    expect(status()).not.toHaveTextContent(OPEN_LINE);
    expect(status()).toHaveTextContent("Danach in OBS die Quelle auf 1080 × 1920 stellen.");
    expect(screen.getByText("Szene gespeichert.")).toBeInTheDocument();
  });

  it("meldet sich bei zehn Pfeiltasten einmal", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    const changes: string[] = [];
    const observer = new MutationObserver(() => { changes.push(status().textContent!); });
    observer.observe(status(), { childList: true, subtree: true, characterData: true });
    for (let step = 0; step < 10; step += 1) {
      fireEvent.keyDown(target("41")!, { key: "ArrowDown" });
      await act(async () => { await Promise.resolve(); });
    }
    observer.disconnect();
    expect(changes).toEqual([OPEN_LINE]);
  });
});

describe("„Gespeicherten Stand zeigen“", () => {
  it("ist ohne Entwurf gesperrt und nicht gedrückt", async () => {
    await openScene("main");
    expect(peekButton()).toBeDisabled();
    expect(peekButton()).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Änderungen gelten erst nach „Speichern“.")).toBeInTheDocument();
  });

  it("zeigt Plätze, Augen, Größe und Zahlen wie gespeichert, sperrt und ändert den Entwurf nicht", async () => {
    await openScene("main");
    drag("41", [50, 0]);
    fireEvent.click(eye("widget:7"));
    fireEvent.click(screen.getByRole("button", { name: "9:16" }));
    fireEvent.click(row("41")!);
    fireEvent.click(peekButton());
    expect(peekButton()).toHaveAttribute("aria-pressed", "true");
    expect(status()).toHaveTextContent("Das ist der gespeicherte Stand.");
    expect(status()).not.toHaveTextContent("OBS");
    expect(target("41")).toHaveStyle({ left: "10%" });
    expect(screen.getByLabelText("Raid X %")).toHaveValue(10);
    expect(screen.getByLabelText("Raid X %")).toBeDisabled();
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector<HTMLElement>("[data-scene-stage]")!.style.aspectRatio).toBe("1920 / 1080");
    expect(document.querySelector(".scene-list .draft-mark")).toBeNull();
    fireEvent.click(eye("41"));
    fireEvent.keyDown(target("41")!, { key: "ArrowRight" });
    drag("41", [50, 0]);
    expect(saveState()).toBe("Ungespeichert: Gaming");
    expect(saveButton()).toBeEnabled();
    fireEvent.click(peekButton());
    expect(target("41")).toHaveStyle({ left: "15%" });
    expect(eye("41")).toHaveAttribute("aria-pressed", "true");
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "false");
    await save();
    expect(server.sent[0]!.body).toMatchObject({ alerts: [{ x: { from: 10, to: 15 } }] });
  });

  it.each([["Speichern", () => save()], ["Verwerfen", () => Promise.resolve(discard())]])(
    "wird von „%s“ aufgehoben", async (_name, finish) => {
      await openScene("main");
      fireEvent.click(eye("41"));
      fireEvent.click(peekButton());
      await finish();
      expect(peekButton()).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(eye("41"));
      expect(peekButton()).toHaveAttribute("aria-pressed", "false");
      expect(status()).toHaveTextContent(OPEN_LINE);
    });

  it("behält die Auswahl eines Widgets, das gespeichert nicht hier liegt", async () => {
    server.widgets = [widget([])];
    await openScene("main");
    fireEvent.click(screen.getByRole("button", { name: "Hinzufügen: Wortliste" }));
    await waitFor(() => expect(row("widget:7")).toHaveAttribute("aria-current", "true"));
    fireEvent.click(peekButton());
    expect(row("widget:7")).toBeNull();
    fireEvent.click(peekButton());
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");
  });
});

describe("Meldungen", () => {
  it("nennen Konflikt, herausgefallene Elemente und Ablehnungen wie im Plan", () => {
    const draft = { ...emptyDraft("main"), topfi: { x: { from: 1, to: 2 } } };
    const none = { draft, removed: [], conflicts: [], takenOut: [] };
    const raid = { kind: "alert", record_id: "a", name: "Raid" } as const;
    const words = { kind: "widget", record_id: "w", name: "Wortliste" } as const;
    const size: Conflict = { kind: "size", theirs: { w: 1080, h: 1920 } };
    expect(conflictText({ ...none, conflicts: [{ ...raid, theirs: { x: 1 } }] }))
      .toBe("„Raid“ wurde inzwischen geändert. Nichts ist gespeichert. Entscheide über der Bühne, was gilt.");
    expect(conflictText({ ...none, conflicts: [size] }))
      .toBe("Die Szene wurde inzwischen geändert. Nichts ist gespeichert. Entscheide über der Bühne, was gilt.");
    expect(conflictText(none)).toBe("Die Szene wurde inzwischen geändert. Nichts ist gespeichert. Prüfe sie und speichere noch einmal.");
    expect(conflictText({ ...none, takenOut: [raid] }))
      .toBe("„Raid“ liegt nicht mehr in dieser Szene. Nichts ist gespeichert. Füge ihn wieder hinzu oder verwirf die Änderung.");
    expect(conflictText({ ...none, takenOut: [words] }))
      .toBe("„Wortliste“ liegt nicht mehr in dieser Szene. Nichts ist gespeichert. Füge es wieder hinzu oder verwirf die Änderung.");
    expect(conflictText({ ...none, conflicts: [size], takenOut: [raid, words] }))
      .toBe("„Raid“, „Wortliste“ liegen nicht mehr in dieser Szene. Auch anderes wurde inzwischen geändert. Nichts ist gespeichert. " +
        "Füge sie wieder hinzu oder verwirf die Änderung.");
    expect(removedText([raid])).toBe("„Raid“ gibt es nicht mehr.");
    expect(saveRefusedText(new ApiError(404, "not_found"), undefined))
      .toBe("Speichern geht mit dieser Version von Alertwerk nicht. Dein Entwurf bleibt hier, bis du die Seite neu lädst.");
    expect(saveRefusedText(new ApiError(409, "widget_empty", { kind: "widget", id: 7 }), "Hot Words"))
      .toMatch(/^„Hot Words“ lässt sich nicht einblenden: .+ Nichts ist gespeichert\.$/u);
    expect(saveRefusedText(new ApiError(409, "widget_empty", { kind: "widget", id: 7 }), "Spendenziel", "web_page"))
      .toBe("„Spendenziel“ lässt sich nicht einblenden: Adresse fehlt. Nichts ist gespeichert.");
  });

  it("nennen je Element, was nebenan gilt", () => {
    const nameOf = (key: string) => key === "pause" ? "Pause" : undefined;
    const line = (conflict: Conflict) => conflictLineText(conflict, nameOf);
    const banner = { kind: "alert", record_id: "a", name: "Raid-Banner" } as const;
    expect(line({ ...banner, theirs: { x: 40, y: 10 } })).toBe("Raid-Banner liegt nebenan bei X 40, Y 10");
    expect(line({ ...banner, theirs: { x: 40.126, sw: 50 } })).toBe("Raid-Banner liegt nebenan bei X 40,13, Breite 50");
    expect(line({ ...banner, theirs: { sw: 50 } })).toBe("Raid-Banner hat nebenan Breite 50");
    expect(line({ kind: "size", theirs: { w: 1080, h: 1920 } })).toBe("Größe nebenan 1080 × 1920");
    expect(line({ kind: "topfi", theirs: {}, scene: "pause" })).toBe("Topfi liegt jetzt in Pause");
    expect(line({ kind: "topfi", theirs: { x: 5 }, scene: "pause" })).toBe("Topfi liegt jetzt in Pause, bei X 5");
    expect(line({ kind: "topfi", theirs: {}, scene: "weg" })).toBe("Topfi liegt jetzt in einer anderen Szene");
    expect(line({ kind: "topfi", theirs: { y: 50 }, misfit: true })).toBe("Topfi liegt nebenan bei Y 50, das passt nicht zu deinen Werten");
  });

  it("nennen den Grund, aus dem ein Widget aus geblieben ist", () => {
    expect(notShownText([{ name: "Zitat", reason: "Noch kein Eintrag." }, { name: "Uhr", reason: null }]))
      .toBe("„Zitat“ ist aus geblieben: Noch kein Eintrag. „Uhr“ ist aus geblieben.");
  });

  it("lässt lange Fehlertexte länger stehen als kurze", () => {
    vi.useFakeTimers();
    toast("Kurz", "error");
    vi.advanceTimersByTime(4_000);
    expect(getToastSnapshot()).toBeNull();
    toast("Die Szene wurde inzwischen geändert. Nichts ist gespeichert. Prüfe sie und speichere noch einmal.", "error");
    vi.advanceTimersByTime(9_000);
    expect(getToastSnapshot()).not.toBeNull();
    vi.advanceTimersByTime(1_000);
    expect(getToastSnapshot()).toBeNull();
  });
});
