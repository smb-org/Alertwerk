import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { columnCount, readKeptColumns, toggledColumns } from "../../src/dashboard/scenes/scene-columns";
import { alertWith, openScene, row, server, startServer, target, removeAt, save } from "./scene-editor-utils";
import { resizeTo } from "./test-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const STORED = "alertwerk-scene-columns";

beforeEach(() => { window.localStorage.clear(); startServer(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear(); });

const list = () => document.querySelector<HTMLElement>("[data-scene-list]")!;
const settings = () => document.querySelector<HTMLElement>("[data-scene-settings]")!;
const listToggle = () => screen.queryByRole("button", { name: "Liste ein- und ausklappen" })!;
const settingsToggle = () => screen.queryByRole("button", { name: "Einstellungen ein- und ausklappen" })!;
const stage = () => document.querySelector<HTMLElement>("[data-scene-stage]")!;
const sceneTitle = () => within(settings()).queryByRole("heading", { name: "Gaming" });
const solo = () => screen.getByRole("button", { name: "Nur Gewähltes" });
const onStage = () => [...stage().querySelectorAll<HTMLElement>("[data-scene-id]")].map((item) => item.dataset.sceneId);

describe("Spalten ohne React", () => {
  it.each([[1519, 739, 3], [1100, 739, 3], [1099, 739, 2], [900, 560, 2], [899, 844, 1], [1519, 559, 1]])(
    "%i × %i hat %i Spalten", (width, height, count) => { expect(columnCount(width, height)).toBe(count); });

  it("klappt unter 1100 px mit der einen Spalte die andere ein, darüber jede für sich", () => {
    expect(toggledColumns({ list: true, settings: false }, "settings", 2)).toEqual({ list: false, settings: true });
    expect(toggledColumns({ list: false, settings: true }, "settings", 2)).toEqual({ list: false, settings: false });
    expect(toggledColumns({ list: true, settings: true }, "list", 3)).toEqual({ list: false, settings: true });
  });

  it.each(["", "{", "null", "7", '{"list":"nein"}'])("nimmt für gemerktes %j beide Spalten offen", (text) => {
    window.localStorage.setItem(STORED, text);
    expect(readKeptColumns()).toEqual({ list: true, settings: true });
  });

  it("geht ohne Speicher des Browsers", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("gesperrt"); });
    expect(readKeptColumns()).toEqual({ list: true, settings: true });
  });
});

describe("Nichts gewählt", () => {
  it("öffnet ohne Auswahl und zeigt rechts die Einstellungen der Szene", async () => {
    await openScene("main");
    expect(sceneTitle()).toBeInTheDocument();
    expect(settings()).toHaveTextContent("Szene · 1 Widget, 1 Alert, Topfi");
    for (const name of ["Umbenennen", "Quellgröße kopieren", "URL kopieren", "Neue Adresse"]) {
      expect(within(settings()).getByRole("button", { name: new RegExp(name, "u") })).toBeInTheDocument();
    }
    expect(document.querySelector("[data-scene-field]")).toBeNull();
    expect(document.querySelector(".scene-list-row[aria-current], .scene-list-row.is-selected")).toBeNull();
    expect(stage().querySelector(".is-selected")).toBeNull();
  });

  it("hebt die Auswahl mit Escape auf, von der Zeile und von der Bühne aus", async () => {
    await openScene("main");
    for (const from of [() => row("41")!, () => target("41")!]) {
      fireEvent.click(from());
      expect(screen.getByLabelText("Raid X %")).toBeInTheDocument();
      expect(sceneTitle()).toBeNull();
      fireEvent.keyDown(from(), { key: "Escape" });
      expect(document.querySelector("[data-scene-field]")).toBeNull();
      expect(sceneTitle()).toBeInTheDocument();
    }
  });

  it("gibt den Fokus an den Kopf der Einstellungen, wenn Escape den Knopf darunter wegnimmt", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    const takeOut = within(settings()).getByRole("button", { name: "Entfernen: Raid" });
    act(() => { takeOut.focus(); });
    fireEvent.keyDown(takeOut, { key: "Escape" });
    expect(sceneTitle()).toHaveFocus();
  });

  it("hebt sie mit einem Klick auf die leere Bühne auf, nicht mit einem auf ein Ziel", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.click(target("topfi")!);
    expect(screen.getByLabelText("Topfi X %")).toBeInTheDocument();
    fireEvent.click(stage());
    expect(sceneTitle()).toBeInTheDocument();
  });

  it("nimmt, wenn das letzte Entfernte gespeichert ist, nichts Neues", async () => {
    server.widgets = [];
    server.scenes = server.scenes.map((scene) => ({ ...scene, topfi: scene.key === "irl" }));
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.click(removeAt("41"));
    expect(sceneTitle()).toBeNull();
    await save();
    await waitFor(() => expect(sceneTitle()).toBeInTheDocument());
  });

  it("behält einen halb getippten Namen, während etwas gewählt ist", async () => {
    await openScene("main");
    fireEvent.click(within(settings()).getByRole("button", { name: "Umbenennen" }));
    fireEvent.change(screen.getByLabelText("Name der Szene"), { target: { value: "Zock" } });
    fireEvent.click(row("41")!);
    expect(screen.queryByRole("textbox", { name: "Name der Szene" })).toBeNull();
    fireEvent.keyDown(row("41")!, { key: "Escape" });
    expect(screen.getByRole("textbox", { name: "Name der Szene" })).toHaveValue("Zock");
  });
});

describe("Nur Gewähltes", () => {
  it("ist ohne Auswahl gesperrt und endet mit ihr", async () => {
    await openScene("main");
    expect(solo()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(solo());
    expect(onStage()).toEqual(["41", "topfi", "widget:7"]);
    fireEvent.click(row("41")!);
    expect(solo()).not.toHaveAttribute("aria-disabled");
    fireEvent.click(solo());
    expect(solo()).toHaveAttribute("aria-pressed", "true");
    expect(onStage()).toEqual(["41"]);
    fireEvent.keyDown(row("41")!, { key: "Escape" });
    expect(solo()).toHaveAttribute("aria-pressed", "false");
    expect(onStage()).toHaveLength(3);
    fireEvent.click(row("41")!);
    expect(onStage()).toHaveLength(3);
  });
});

describe("Einklappen", () => {
  it("nimmt die Spalte aus der Reihenfolge, gibt ihrem Knopf den Fokus und merkt es sich je Browser", async () => {
    const { unmount } = await openScene("main");
    expect(listToggle()).toHaveAttribute("aria-expanded", "true");
    act(() => { row("41")!.focus(); });
    fireEvent.click(listToggle());
    expect(list()).not.toBeVisible();
    expect(screen.queryByRole("searchbox", { name: "Platzierungen suchen" })).toBeNull();
    expect(listToggle()).toHaveAttribute("aria-expanded", "false");
    expect(listToggle()).toHaveFocus();
    expect(settings()).toBeVisible();
    fireEvent.click(settingsToggle());
    expect(settingsToggle()).toHaveFocus();
    expect(settings()).not.toBeVisible();
    expect(JSON.parse(window.localStorage.getItem(STORED)!)).toEqual({ list: false, settings: false });
    unmount();

    await openScene("irl");
    expect(list()).not.toBeVisible();
    expect(settings()).not.toBeVisible();
    fireEvent.click(listToggle());
    expect(list()).toBeVisible();
  });

  it("hat von 900 bis 1099 px höchstens eine Spalte offen und merkt sich dort nichts", async () => {
    await openScene("main");
    resizeTo(1099);
    expect(list()).toBeVisible();
    expect(settings()).not.toBeVisible();
    fireEvent.click(settingsToggle());
    expect(settings()).toBeVisible();
    expect(list()).not.toBeVisible();
    expect(window.localStorage.getItem(STORED)).toBeNull();
    resizeTo(1100);
    expect(list()).toBeVisible();
    expect(settings()).toBeVisible();
  });

  it("verliert den Fokus nicht, wenn das Fenster schmaler wird", async () => {
    await openScene("main");
    act(() => { within(settings()).getByRole("button", { name: "Umbenennen" }).focus(); });
    resizeTo(1000);
    expect(settingsToggle()).toHaveFocus();
  });

  it("klappt die Liste für einen Sprung auf, der zu einer Zeile führt, und merkt das nicht", async () => {
    window.localStorage.setItem(STORED, JSON.stringify({ list: false, settings: true }));
    const { show } = await openScene("main");
    show("main", { id: 1, target: 41 });
    expect(list()).toBeVisible();
    expect(row("41")).toHaveFocus();
    expect(JSON.parse(window.localStorage.getItem(STORED)!)).toEqual({ list: false, settings: true });
  });

  it("gibt den Fokus bei eingeklappter Liste nach dem Entfernen rechts an „Zurückholen“", async () => {
    server.alerts = [alertWith(undefined), alertWith(undefined, [], { id: 42, record_id: "zwei", name: "Follow" })];
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.click(listToggle());
    const takeOut = within(settings()).getByRole("button", { name: "Entfernen: Raid" });
    act(() => { takeOut.focus(); });
    fireEvent.click(takeOut);
    expect(within(settings()).getByRole("button", { name: "Zurückholen: Raid" })).toHaveFocus();
  });
});

describe("Eine Spalte", () => {
  it("führt von der gewählten Zeile und von unter dem Bild zu den Einstellungen und zurück", async () => {
    await openScene("main");
    resizeTo(390, 844);
    expect(listToggle()).toBeNull();
    expect(settingsToggle()).toBeNull();
    expect(screen.queryByRole("button", { name: /^Einstellungen: / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Zurück zur Liste" })).toBeNull();
    fireEvent.click(row("41")!);
    const ways = screen.getAllByRole("button", { name: "Einstellungen: Raid" });
    expect(ways).toHaveLength(2);
    expect(row("41")).toContainElement(ways.find((way) => row("41")!.contains(way))!);
    for (const way of ways) {
      fireEvent.click(way);
      expect(within(settings()).getByRole("heading", { name: "Raid" })).toHaveFocus();
      fireEvent.click(screen.getByRole("button", { name: "Zurück zur Liste" }));
      expect(row("41")).toHaveFocus();
    }
  });

  it("führt mit Eingabe auf einer Zeile zu ihren Einstellungen, außer bei „Mehrere wählen“, Umschalt und Entferntem", async () => {
    server.alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [], { name: "Raid" }),
      alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [], { id: 42, record_id: "rec-sub", name: "Sub" })];
    await openScene("main");
    const enter = (id: string, more: object = {}) => {
      act(() => row(id)!.focus());
      fireEvent.keyDown(row(id)!, { key: "Enter", ...more });
    };
    // Mit mehreren Spalten stehen sie schon daneben.
    enter("41");
    expect(row("41")).toHaveFocus();
    resizeTo(390, 844);
    enter("42");
    expect(within(settings()).getByRole("heading", { name: "Sub" })).toHaveFocus();
    enter("42", { repeat: true });
    expect(row("42")).toHaveFocus();
    enter("41", { shiftKey: true });
    expect(row("41")).toHaveFocus();
    expect(document.querySelectorAll(".scene-list-row.is-selected")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Mehrere wählen" }));
    enter("41");
    expect(row("41")).toHaveFocus();
    expect(document.querySelectorAll(".scene-list-row.is-selected")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Mehrere wählen" }));
    fireEvent.click(removeAt("41"));
    enter("41");
    await waitFor(() => expect(row("41")).toHaveAccessibleName("Raid, spielt hier"));
    expect(row("41")).toHaveFocus();
  });

  it("ordnet auch die Reihenfolge der Tasten: Bühne, Liste, Einstellungen", async () => {
    await openScene("main");
    const order = () => [...document.querySelectorAll("[data-scene-stage],[data-scene-list],[data-scene-settings]")]
      .map((item) => item.matches("[data-scene-stage]") ? "Bühne" : item.matches("[data-scene-list]") ? "Liste" : "Einstellungen");
    expect(order()).toEqual(["Liste", "Bühne", "Einstellungen"]);
    resizeTo(390, 844);
    expect(order()).toEqual(["Bühne", "Liste", "Einstellungen"]);
  });

  it("gilt auch in einem niedrigen Fenster, und die gemerkte Spalte bleibt dort offen", async () => {
    window.localStorage.setItem(STORED, JSON.stringify({ list: false, settings: false }));
    await openScene("main");
    resizeTo(1519, 559);
    expect(list()).toBeVisible();
    expect(settings()).toBeVisible();
  });
});

describe("Zeile über der Bühne", () => {
  const status = () => document.querySelector<HTMLElement>("[data-scene-status]")!;

  it("nennt Größe und Verbindung und stattdessen, was noch nicht gespeichert ist", async () => {
    server.scenes = server.scenes.map((scene) => ({ ...scene, connected: 1 }));
    await openScene("main");
    expect(status()).toHaveTextContent("1920 × 1080");
    expect(status()).toHaveTextContent("verbunden");
    fireEvent.click(row("41")!);
    fireEvent.keyDown(target("41")!, { key: "ArrowRight" });
    expect(status()).toHaveTextContent("Noch nicht gespeichert: Im Stream gilt der alte Stand.");
    expect(status()).not.toHaveTextContent("1920 × 1080");
  });
});
