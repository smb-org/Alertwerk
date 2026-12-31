import { useState } from "react";
import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VideoPickerDialog } from "../../src/dashboard/rules/VideoPickerDialog";
import { usePersonalMediaLibrary } from "../../src/dashboard/rules/personal-media-library";
import { renderDashboard } from "./test-utils";

interface Item { id: number; kind: string; name: string; duration_ms?: number | null; trim_start_ms?: number; trim_end_ms?: number; volume?: number; file_missing?: boolean }

const clip = (id: number, name: string, values: Partial<Item> = {}): Item => ({ id, kind: "video", name, duration_ms: 4_000, ...values });
const library = (): Item[] => [
  clip(12, "a-1.mp4", { duration_ms: 12_000 }), clip(30, "neu.webm", { duration_ms: 9_500, trim_start_ms: 2_000, trim_end_ms: 8_000 }),
  clip(15, "a-2.mp4", { volume: 0.5 }), clip(18, "b-1.mp4"), { id: 40, kind: "image", name: "logo.png" }, { id: 41, kind: "audio", name: "gong.ogg", duration_ms: 900 }
];

let media: Item[];
let trash: Array<{ id: number; name: string; kind: string }>;
let answer: (path: string) => Promise<Response> | Response | undefined;
let fetchMock: ReturnType<typeof vi.fn>;
let play: ReturnType<typeof vi.spyOn>;
let pause: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  media = library();
  trash = [];
  answer = () => undefined;
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace("/api/c/fixture", "");
    const own = answer(path);
    if (own) return own;
    return Response.json({ media: path === "/media/trash" ? trash : media.map((item) => ({ ...item, url: `/m/${String(item.id)}` })) });
  });
  vi.stubGlobal("fetch", fetchMock);
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event("pause"));
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const onApply = vi.fn();
const onCancel = vi.fn();
beforeEach(() => { onApply.mockReset(); onCancel.mockReset(); });

function Harness({ selected }: { selected: number[] }) {
  const [open, setOpen] = useState(false);
  const source = usePersonalMediaLibrary("fixture", true);
  return <>
    <button type="button" onClick={() => setOpen(true)}>Öffnen</button>
    {open && <VideoPickerDialog channelId="fixture" personName="Person_A" source={source} selected={selected}
      onApply={(ids) => { onApply(ids); setOpen(false); }} onCancel={() => { onCancel(); setOpen(false); }} />}
  </>;
}

function open(selected: number[] = []) {
  renderDashboard(<Harness selected={selected} />);
  const trigger = screen.getByRole("button", { name: "Öffnen" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}
async function openReady(selected: number[] = []) {
  const trigger = open(selected);
  await waitFor(() => expect(screen.queryByText("Medien werden geladen …")).toBeNull());
  return trigger;
}

const dialog = () => screen.getByRole("dialog", { name: "Videos für Person_A" });
const rows = () => within(dialog()).getAllByRole("listitem");
const names = () => rows().map((row) => row.querySelector("[data-video-name]")!.textContent);
const box = (name: string | RegExp) => within(dialog()).getByRole<HTMLInputElement>("checkbox", { name });
const button = (name: string) => within(dialog()).getByRole("button", { name });
const search = () => within(dialog()).getByRole("searchbox", { name: "Videos suchen" });
const line = () => dialog().querySelector<HTMLElement>("[data-video-picker-line]")!;
const player = () => dialog().querySelector("video");

describe("VideoPickerDialog: Lautstärke", () => {
  it("spielt ein Video so laut wie eingestellt", async () => {
    await openReady();
    fireEvent.click(button("a-2.mp4 abspielen"));
    expect(player()!.volume).toBe(0.5);
    fireEvent.click(button("a-1.mp4 abspielen"));
    expect(player()!.volume).toBe(1);
  });
});

describe("VideoPickerDialog: Liste", () => {
  it("zeigt nur Videos, gewählte zuerst und dann die neuesten; Anhaken sortiert nicht um", async () => {
    await openReady([12]);
    expect(names()).toEqual(["a-1.mp4", "neu.webm", "b-1.mp4", "a-2.mp4"]);
    expect(box("a-1.mp4")).toBeChecked();
    expect(dialog()).toHaveTextContent("1 gewählt");
    fireEvent.click(box("a-2.mp4"));
    expect(names()).toEqual(["a-1.mp4", "neu.webm", "b-1.mp4", "a-2.mp4"]);
    expect(dialog()).toHaveTextContent("2 gewählt");
  });

  it("nennt Länge und Zuschnitt", async () => {
    await openReady();
    expect(box("a-1.mp4").closest("li")).toHaveTextContent("12,0 s");
    expect(box("neu.webm").closest("li")).toHaveTextContent("0:02–0:08 · zugeschnitten");
    expect(box("a-2.mp4").closest("li")).toHaveTextContent("50 % Lautstärke");
    expect(box("neu.webm").closest("li")).not.toHaveTextContent("Lautstärke");
  });

  it("sucht nach dem Namen und behält die Wahl", async () => {
    await openReady([12]);
    expect(search()).toHaveFocus();
    expect(search()).toHaveAttribute("placeholder", "Suchen …");
    fireEvent.change(search(), { target: { value: " NEU" } });
    expect(names()).toEqual(["neu.webm"]);
    fireEvent.change(search(), { target: { value: "gibt es nicht" } });
    expect(within(dialog()).queryAllByRole("listitem")).toHaveLength(0);
    expect(dialog()).toHaveTextContent("Keine passenden Medien.");
    expect(dialog()).toHaveTextContent("1 gewählt");
  });

  it("sperrt den elften Haken und nennt den Grund", async () => {
    media = Array.from({ length: 12 }, (_, index) => clip(100 + index, `v-${String(index)}.mp4`));
    await openReady([100, 101, 102, 103, 104, 105, 106, 107, 108]);
    expect(line()).toBeEmptyDOMElement();
    fireEvent.click(box("v-9.mp4"));
    expect(dialog()).toHaveTextContent("10 gewählt");
    expect(line()).toHaveTextContent("Höchstens 10 Videos je Person.");
    expect(box("v-10.mp4")).toBeDisabled();
    expect(box("v-9.mp4")).toBeEnabled();
    fireEvent.click(box("v-0.mp4"));
    expect(line()).toBeEmptyDOMElement();
    expect(box("v-10.mp4")).toBeEnabled();
  });

  it("zeigt fehlende Medien und solche im Papierkorb oben und lässt sie abwählen", async () => {
    trash = [{ id: 21, name: "alt.mp4", kind: "video" }];
    await openReady([12, 20, 21, 40]);
    expect(names().slice(0, 4)).toEqual(["Medium fehlt", "alt.mp4", "Medium fehlt", "a-1.mp4"]);
    expect(rows()[1]).toHaveTextContent("Video liegt im Papierkorb");
    expect(within(rows()[0]!).queryByRole("button")).toBeNull();
    expect(within(rows()[1]!).queryByRole("button")).toBeNull();
    for (const row of rows().slice(0, 3)) fireEvent.click(within(row).getByRole("checkbox"));
    expect(dialog()).toHaveTextContent("1 gewählt");
    fireEvent.click(button("Übernehmen"));
    expect(onApply).toHaveBeenCalledExactlyOnceWith([12]);
  });

  it("sperrt ein Video ohne Datei, außer es ist gewählt", async () => {
    media = [clip(12, "a-1.mp4", { file_missing: true }), clip(15, "a-2.mp4", { file_missing: true })];
    await openReady([12]);
    for (const row of rows()) {
      expect(row).toHaveTextContent("Datei fehlt");
      expect(row).not.toHaveTextContent("4,0 s");
      expect(within(row).queryByRole("button")).toBeNull();
    }
    expect(box("a-2.mp4")).toBeDisabled();
    fireEvent.click(box("a-1.mp4"));
    expect(box("a-1.mp4")).not.toBeChecked();
    fireEvent.click(button("Übernehmen"));
    expect(onApply).toHaveBeenCalledExactlyOnceWith([]);
  });

  it("sagt, dass es noch keine Videos gibt", async () => {
    media = [{ id: 40, kind: "image", name: "logo.png" }];
    await openReady();
    expect(dialog()).toHaveTextContent("Noch keine Videos hochgeladen.");
  });

  it("zeigt den Ladezustand und nach einem Fehler „Neu laden“, ohne ein Medium fehlend zu nennen", async () => {
    let failing = true;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    answer = (path) => !failing ? undefined : path === "/media/trash"
      ? gate.then(() => Response.json({ error: "internal" }, { status: 500 })) : undefined;
    open([12, 20]);
    expect(within(dialog()).getByText("Medien werden geladen …")).toBeInTheDocument();
    expect(button("Übernehmen")).toBeDisabled();
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onApply).not.toHaveBeenCalled();
    release();
    expect(await within(dialog()).findByText("Die Medien konnten nicht geladen werden.")).toBeInTheDocument();
    expect(dialog()).not.toHaveTextContent("Medium fehlt");
    failing = false;
    fireEvent.click(button("Neu laden"));
    expect(await within(dialog()).findByRole("checkbox", { name: "a-1.mp4" })).toBeChecked();
    expect(dialog()).toHaveTextContent("Medium fehlt");
    expect(search()).toHaveFocus();
  });
});

describe("VideoPickerDialog: Übernehmen und Abbrechen", () => {
  it("übernimmt vorhandene zuerst unverändert, neue in der Reihenfolge des Anhakens", async () => {
    await openReady([18, 12]);
    fireEvent.click(box("neu.webm"));
    fireEvent.click(box("a-2.mp4"));
    fireEvent.click(box("neu.webm"));
    fireEvent.click(box("neu.webm"));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(button("Übernehmen"));
    expect(onApply).toHaveBeenCalledExactlyOnceWith([18, 12, 15, 30]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("übernimmt mit Enter im Suchfeld und auf einem Haken, aber nicht auf einem Knopf und nicht bei gehaltener Taste", async () => {
    await openReady();
    fireEvent.click(box("a-1.mp4"));
    fireEvent.keyDown(button("a-1.mp4 abspielen"), { key: "Enter" });
    fireEvent.keyDown(search(), { key: "Enter", repeat: true });
    fireEvent.keyDown(search(), { key: "Enter", isComposing: true });
    expect(onApply).not.toHaveBeenCalled();
    const enter = createEvent.keyDown(box("a-1.mp4"), { key: "Enter" });
    fireEvent(box("a-1.mp4"), enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(onApply).toHaveBeenCalledExactlyOnceWith([12]);
  });

  it("lässt der Leertaste den Haken", async () => {
    await openReady();
    const space = createEvent.keyDown(box("a-1.mp4"), { key: " " });
    fireEvent(box("a-1.mp4"), space);
    expect(space.defaultPrevented).toBe(false);
    expect(onApply).not.toHaveBeenCalled();
  });

  it.each(["Escape", "Abbrechen"])("verwirft mit %s und gibt den Fokus zurück", async (way) => {
    const trigger = await openReady([12]);
    fireEvent.click(box("a-2.mp4"));
    if (way === "Escape") fireEvent.keyDown(search(), { key: "Escape" });
    else fireEvent.click(button("Abbrechen"));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });
});

describe("VideoPickerDialog: Vorschau und Mediathek", () => {
  it("spielt erst auf Knopfdruck, hält beim zweiten an und wechselt zum anderen Video", async () => {
    await openReady();
    expect(player()).toBeNull();
    expect(play).not.toHaveBeenCalled();
    fireEvent.click(button("a-1.mp4 abspielen"));
    expect(player()).toHaveAttribute("src", "/m/12");
    expect(player()).toHaveAttribute("controls");
    expect(player()!.muted).toBe(false);
    expect(play).toHaveBeenCalledOnce();
    expect(button("a-1.mp4 abspielen")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("a-1.mp4 abspielen"));
    expect(pause).toHaveBeenCalled();
    expect(button("a-1.mp4 abspielen")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button("a-1.mp4 abspielen"));
    expect(play).toHaveBeenCalledTimes(2);
    fireEvent.click(button("a-2.mp4 abspielen"));
    expect(player()).toHaveAttribute("src", "/m/15");
    expect(button("a-1.mp4 abspielen")).toHaveAttribute("aria-pressed", "false");
    expect(button("a-2.mp4 abspielen")).toHaveAttribute("aria-pressed", "true");
    expect(play).toHaveBeenCalledTimes(3);
  });

  it("hält beim Schließen an", async () => {
    await openReady();
    fireEvent.click(button("a-1.mp4 abspielen"));
    pause.mockClear();
    fireEvent.click(button("Abbrechen"));
    expect(pause).toHaveBeenCalled();
  });

  it("nimmt den Druck zurück, wenn das Video nicht startet", async () => {
    await openReady();
    play.mockImplementation(() => Promise.reject(new Error("NotSupportedError")));
    fireEvent.click(button("a-1.mp4 abspielen"));
    await waitFor(() => expect(button("a-1.mp4 abspielen")).toHaveAttribute("aria-pressed", "false"));
  });

  it("öffnet die Mediathek in einem neuen Tab und lädt danach neu", async () => {
    await openReady([12]);
    const link = within(dialog()).getByRole("link", { name: "Neue Dateien in der Mediathek hochladen" });
    expect(link).toHaveAttribute("href", "/settings/fixture#material/medien");
    expect(link).toHaveAttribute("target", "_blank");
    media = [clip(50, "frisch.mp4"), clip(15, "a-2.mp4")];
    fireEvent.click(box("a-2.mp4"));
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(await within(dialog()).findByRole("checkbox", { name: "frisch.mp4" })).not.toBeChecked();
    // Das gewählte Video ist inzwischen weg: Es steht oben und bleibt gewählt.
    expect(names()).toEqual(["Medium fehlt", "frisch.mp4", "a-2.mp4"]);
    expect(dialog()).toHaveTextContent("2 gewählt");
  });
});
