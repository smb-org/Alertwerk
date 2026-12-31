import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeMediaUsage, trashShare, type ReportedUsage } from "../../src/dashboard/sections/MediaUsage";
import { MediaSection } from "../../src/dashboard/sections/MediaSection";
import { keys } from "../../src/dashboard/data/keys";
import type { MediaUsage } from "../../src/shared/media-limits";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { getDraftSnapshot, hasDirtyDrafts } from "../../src/dashboard/shell/drafts";
import { renderDashboard } from "./test-utils";

const KB = 1024;
const MB = 1024 * KB;
const MINUTE = 60 * 1000;

function usage(values: Partial<MediaUsage> = {}): MediaUsage {
  return { count: 12, bytes: 184 * MB, deleting: 0, trashed: { count: 0, bytes: 0 }, max_count: 100, max_bytes: 500 * MB, ...values };
}

function clip(values: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 14, name: "Clip.mp4", kind: "video", mime: "video/mp4", bytes: 100, duration_ms: 1000,
    url: "/clip", used_by: [], ...values };
}

function stubApi(handler: (method: string, path: string, body: unknown) => Response | Promise<Response>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace("/api/c/fixture", "");
    return handler(init.method ?? "GET", path, typeof init.body === "string" ? JSON.parse(init.body) : undefined);
  }));
}

/** Vorschau, Name, Zuschnitt und Löschen stehen rechts, sobald das Medium in der Bibliothek gewählt ist. */
async function pick(name: string): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name }));
}

/** Öffnet das Namensfeld der gewählten Datei, falls es nicht schon offen ist. */
function rename(name: string): HTMLInputElement {
  const button = screen.queryByRole("button", { name: `Umbenennen: ${name}` });
  if (button) fireEvent.click(button);
  return screen.getByRole<HTMLInputElement>("textbox", { name: `Name von ${name}` });
}

const usageBox = () => document.querySelector<HTMLElement>("[data-media-usage]")!;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("describeMediaUsage", () => {
  it.each([
    ["empty", { count: 0, bytes: 0 }, "0 von 100 eigenen Medien", "0 von 500 MB belegt, 500 MB frei", "ok"],
    ["some", {}, "12 von 100 eigenen Medien", "184 von 500 MB belegt, 316 MB frei", "ok"],
    ["tiny files", { count: 1, bytes: 9 }, "1 von 100 eigenen Medien", "1 kB von 500 MB belegt, 499,9 MB frei", "ok"],
    ["used is rounded like on the cards", { bytes: 183.96 * MB }, "12 von 100 eigenen Medien", "184 von 500 MB belegt, 316 MB frei", "ok"],
    ["free is never rounded up", { bytes: 183.91 * MB }, "12 von 100 eigenen Medien", "183,9 von 500 MB belegt, 316 MB frei", "ok"],
    ["just below the warning", { count: 89, bytes: 449 * MB }, "89 von 100 eigenen Medien", "449 von 500 MB belegt, 51 MB frei", "ok"],
    ["count is tight", { count: 90, bytes: MB }, "90 von 100 eigenen Medien", "1 von 500 MB belegt, 499 MB frei", "low"],
    ["storage is tight", { count: 3, bytes: 450 * MB }, "3 von 100 eigenen Medien", "450 von 500 MB belegt, 50 MB frei", "low"],
    ["a few bytes left", { bytes: 500 * MB - 30.9 * KB }, "12 von 100 eigenen Medien", "500 von 500 MB belegt, 30 kB frei", "low"],
    ["storage is full", { bytes: 500 * MB }, "12 von 100 eigenen Medien", "500 von 500 MB belegt, 0 MB frei", "full"],
    ["count is full", { count: 100, bytes: MB }, "100 von 100 eigenen Medien", "1 von 500 MB belegt, 499 MB frei", "full"]
  ])("%s", (_name, values, count, storage, level) => {
    const result = describeMediaUsage(usage(values));
    expect([result.count, result.storage, result.level]).toEqual([count, storage, level]);
  });

  it("shows the tighter of both limits in the bar", () => {
    expect(describeMediaUsage(usage({ count: 50, bytes: 5 * MB })).percent).toBe(50);
    expect(describeMediaUsage(usage({ count: 5, bytes: 400 * MB })).percent).toBe(80);
    expect(describeMediaUsage(usage({ count: 100, bytes: 600 * MB })).percent).toBe(100);
  });

  it("says in words that space is tight or gone and what to do", () => {
    expect(describeMediaUsage(usage()).hint).toBe("");
    expect(describeMediaUsage(usage({ count: 95 })).hint).toBe("Fast voll.");
    expect(describeMediaUsage(usage({ count: 100 })).hint).toMatch(/^Voll: .*100 eigene Medien.*Lösche/u);
    expect(describeMediaUsage(usage({ bytes: 500 * MB })).hint).toMatch(/^Voll: .*Speicher.*Lösche/u);
  });

  it("explains media that still count although the list no longer shows them", () => {
    expect(describeMediaUsage(usage({ deleting: 1 })).hint).toBe("1 davon wird noch gelöscht.");
    expect(describeMediaUsage(usage({ deleting: 2, count: 95 })).hint).toBe("Fast voll. 2 davon werden noch gelöscht.");
  });

  it("leaves the share of the trash to the trash itself", () => {
    expect(describeMediaUsage(usage({ count: 95, trashed: { count: 1, bytes: 4 * KB } }), true).hint).toBe("Fast voll.");
    expect(trashShare({ count: 12, bytes: 140 * MB })).toBe("12 Medien mit 140 MB");
    expect(trashShare({ count: 1, bytes: 4 * KB })).toBe("1 Medium mit 4 kB");
  });

  it.each([
    ["the count", { count: 100 }],
    ["the storage", { bytes: 500 * MB }]
  ])("does not advise to delete when %s is used up and the trash holds media", (_name, full) => {
    const values = usage({ ...full, trashed: { count: 3, bytes: 30 * MB } });
    const owner = describeMediaUsage(values, true).hint;
    expect(owner).toMatch(/^Voll: .*„Endgültig löschen“/u);
    expect(owner).not.toMatch(/Lösche|Besitzer/u);
    const manager = describeMediaUsage(values, false).hint;
    expect(manager).toMatch(/^Voll: .*der Besitzer im Papierkorb „Endgültig löschen“/u);
    expect(manager).not.toMatch(/Lösche/u);
  });

  it("reads a usage without a trash, as the worker of the fallback version sends it", async () => {
    const old: Partial<MediaUsage> = usage({ count: 100 });
    delete old.trashed;
    expect(describeMediaUsage(old as ReportedUsage, true).hint).toMatch(/^Voll: .*Lösche/u);
    expect(describeMediaUsage(old as ReportedUsage, true).hint).not.toContain("davon im Papierkorb");
    stubApi(() => Response.json({ media: [], usage: old }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    await screen.findByRole("meter");
    expect(usageBox()).toHaveTextContent("100 von 100 eigenen Medien");
  });

  it("says that space also becomes free by itself after 30 days", () => {
    for (const trashed of [{ count: 0, bytes: 0 }, { count: 1, bytes: MB }]) {
      for (const canPurge of [true, false]) {
        const { hint } = describeMediaUsage(usage({ count: 100, trashed }), canPurge);
        expect(hint).toContain("sonst nach 30 Tagen von selbst");
        expect(hint).not.toContain("erst");
      }
    }
  });

  it("says that deleting alone frees nothing when space is gone and the trash is empty", () => {
    const values = usage({ count: 100 });
    expect(describeMediaUsage(values, true).hint).toMatch(/Lösche .*Papierkorb „Endgültig löschen“/u);
    expect(describeMediaUsage(values, false).hint).toMatch(/Lösche .*der Besitzer im Papierkorb „Endgültig löschen“/u);
  });
});

describe("Medien usage", () => {
  it.each([
    [true, /du im Papierkorb „Endgültig löschen“/u],
    [false, /der Besitzer im Papierkorb „Endgültig löschen“/u]
  ])("tells the owner and a manager (%s) who can make room", async (canPurge, expected) => {
    stubApi(() => Response.json({ media: [], usage: usage({ count: 100, trashed: { count: 2, bytes: MB } }) }));
    renderDashboard(<MediaSection channelId="fixture" active canPurge={canPurge} />);
    await screen.findByRole("meter");
    expect(usageBox()).toHaveTextContent(expected);
  });

  it("shows the usage with a bar for screen readers and names the channel limits only there", async () => {
    stubApi(() => Response.json({ media: [], usage: usage({ count: 95 }) }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    const meter = await screen.findByRole("meter", { name: "Belegung der Medien" });
    expect(meter).toHaveAttribute("aria-valuenow", "95");
    expect(meter).toHaveAttribute("aria-valuetext", "95 von 100 eigenen Medien, 184 von 500 MB belegt, 316 MB frei");
    expect(usageBox()).toHaveAttribute("data-level", "low");
    expect(usageBox()).toHaveTextContent("Fast voll.");
    const zone = document.querySelector("[data-media-drop]")!;
    expect(zone).toHaveTextContent("Bis zu 50 MB je Datei");
    expect(zone).not.toHaveTextContent("500 MB");
  });

  it.each([
    ["the worker does not send a usage yet", () => Response.json({ media: [clip()] })],
    ["the request fails", () => Response.json({ error: "unavailable" }, { status: 503 })]
  ])("shows only the limits when %s", async (_name, respond) => {
    const handler = vi.fn(respond);
    stubApi(handler);
    renderDashboard(<MediaSection channelId="fixture" active />);
    await waitFor(() => expect(handler).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector("[data-media-list]")!.childElementCount).toBe(1));
    expect(usageBox()).toHaveTextContent("Bis zu 100 eigene Medien, 500 MB je Kanal");
    expect(usageBox()).not.toHaveTextContent(/belegt|frei/u);
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("does not claim an empty library when loading failed", async () => {
    stubApi(() => Response.json({ error: "unavailable" }, { status: 503 }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    expect(await screen.findByText(/Medien konnten nicht geladen werden/u)).toBeVisible();
    expect(screen.queryByText(/Noch keine Medien/u)).toBeNull();
  });

  it("drops a usage that a later failed request can no longer confirm", async () => {
    let fail = false;
    stubApi(() => fail ? Response.json({ error: "unavailable" }, { status: 503 }) : Response.json({ media: [clip()], usage: usage() }));
    const { client } = renderDashboard(<MediaSection channelId="fixture" active />);
    await screen.findByRole("meter");
    await pick("Clip.mp4");
    fail = true;
    await client.refetchQueries({ queryKey: keys.media("fixture") });
    await waitFor(() => expect(screen.queryByRole("meter")).toBeNull());
    expect(screen.getByRole("heading", { name: "Clip.mp4" })).toBeVisible();
  });

  it("follows a deletion", async () => {
    vi.stubGlobal("confirm", () => true);
    let items = [clip()];
    stubApi((method) => {
      if (method === "DELETE") { items = []; return new Response(null, { status: 204 }); }
      return Response.json({ media: items, usage: usage({ count: items.length, bytes: items.length * 20 * MB }) });
    });
    renderDashboard(<MediaSection channelId="fixture" active />);
    await waitFor(() => expect(usageBox()).toHaveTextContent("1 von 100 eigenen Medien"));
    await pick("Clip.mp4");
    fireEvent.click(screen.getByRole("button", { name: "Medium Clip.mp4 löschen" }));
    await waitFor(() => expect(usageBox()).toHaveTextContent("0 von 100 eigenen Medien"));
    expect(usageBox()).toHaveTextContent("500 MB frei");
  });

  it("saves a name at once while an upload is still running", async () => {
    const uploads: unknown[] = [];
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      status = 0;
      responseText = "";
      open(): void {}
      setRequestHeader(): void {}
      send(): void { uploads.push(this); }
    });
    let name = "Clip.mp4";
    stubApi((method, _path, body) => {
      if (method === "PATCH") name = (body as { name: string }).name;
      return method === "PATCH" ? Response.json({ id: 14, name }) : Response.json({ media: [clip({ name })], usage: usage() });
    });
    renderDashboard(<MediaSection channelId="fixture" active />);
    await pick("Clip.mp4");
    const field = rename("Clip.mp4");
    fireEvent.change(document.querySelector("[data-media-upload]")!,
      { target: { files: [new File(["a"], "a.png", { type: "image/png" })] } });
    await waitFor(() => expect(uploads).toHaveLength(1));
    fireEvent.change(field, { target: { value: "Neu" } });
    fireEvent.submit(field.closest("form")!);

    await waitFor(() => expect(name).toBe("Neu"));
    expect(uploads).toHaveLength(1);
  });

  it("keeps renaming and trimming away from a medium whose deletion is running", async () => {
    vi.stubGlobal("confirm", () => true);
    let finish!: (response: Response) => void;
    const deletion = new Promise<Response>((resolve) => { finish = resolve; });
    const patches: string[] = [];
    stubApi((method, path) => {
      if (method === "PATCH") { patches.push(path); return Response.json({ id: 14, name: "Neu" }); }
      if (method === "DELETE") return deletion;
      return Response.json({ media: [clip({ duration_ms: 18_000 })], usage: usage() });
    });
    renderDashboard(<MediaSection channelId="fixture" active />);
    await pick("Clip.mp4");
    const field = rename("Clip.mp4");
    fireEvent.click(screen.getByRole("button", { name: "Medium Clip.mp4 löschen" }));
    await waitFor(() => expect(field).toHaveAttribute("readonly"));
    fireEvent.change(field, { target: { value: "Neu" } });
    fireEvent.submit(field.closest("form")!);

    fireEvent.click(screen.getByRole("button", { name: "Clip.mp4: Zuschnitt und Ton" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Start bei" }), { target: { value: "0,5" } });
    expect(document.querySelector("[data-trim-error-line]")).toHaveTextContent("Das Video wird gerade gelöscht.");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    expect(patches).toEqual([]);

    finish(Response.json({ error: "unavailable" }, { status: 503 }));
    await waitFor(() => expect(document.querySelector("[data-trim-error-line]")).toHaveTextContent(""));
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
  });

  it("follows an upload and explains a refusal because of the quota", async () => {
    const uploads: Array<{ status: number; responseText: string; onload: (() => void) | null }> = [];
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      status = 0;
      responseText = "";
      open(): void {}
      setRequestHeader(): void {}
      send(): void { uploads.push(this); }
    });
    let count = 98;
    stubApi(() => Response.json({ media: [], usage: usage({ count }) }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    await waitFor(() => expect(usageBox()).toHaveTextContent("98 von 100"));
    const input = document.querySelector<HTMLInputElement>("[data-media-upload]")!;
    fireEvent.change(input, { target: { files: [new File(["a"], "a.png", { type: "image/png" })] } });
    await waitFor(() => expect(uploads).toHaveLength(1));
    count = 100;
    uploads[0]!.status = 201;
    uploads[0]!.onload?.();
    await waitFor(() => expect(usageBox()).toHaveTextContent("100 von 100"));
    expect(usageBox()).toHaveAttribute("data-level", "full");

    fireEvent.change(input, { target: { files: [new File(["b"], "b.png", { type: "image/png" })] } });
    await waitFor(() => expect(uploads).toHaveLength(2));
    uploads[1]!.status = 413;
    uploads[1]!.responseText = JSON.stringify({ error: "media_limit" });
    uploads[1]!.onload?.();
    await waitFor(() => expect(document.querySelector("[data-media-status]")).toHaveTextContent(
      "b.png passt nicht mehr in die Medien dieses Kanals (höchstens 100 Medien und 500 MB). Gelöschte Medien zählen mit, solange sie im Papierkorb liegen."));
  });
});

describe("Medien upload without an answer", () => {
  // Bei großen Dateien trennt der Server nach der Absage die Verbindung, der Browser sieht dann nur einen Netzwerkfehler.
  it.each([
    ["the count is used up", { count: 100 }, /^gross\.png passt nicht mehr/u],
    ["the file is larger than the free space", { bytes: 500 * MB - 2 }, /^gross\.png passt nicht mehr/u],
    ["there is enough space", {}, /^Upload fehlgeschlagen/u]
  ])("names the likely reason when %s", async (_name, values, expected) => {
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      onerror: (() => void) | null = null;
      open(): void {}
      setRequestHeader(): void {}
      send(): void { this.onerror?.(); }
    });
    stubApi(() => Response.json({ media: [], usage: usage(values) }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    await screen.findByRole("meter");
    fireEvent.change(document.querySelector("[data-media-upload]")!,
      { target: { files: [new File(["drei"], "gross.png", { type: "image/png" })] } });
    await waitFor(() => expect(document.querySelector("[data-media-status]")!.textContent).toMatch(expected));
  });
});

it.each([
  [408, "upload_timeout", "Das Hochladen hat zu lange gedauert."],
  [403, "forbidden", "Du darfst in diesem Kanal keine Medien hochladen."],
  [503, "authorization_unavailable", "Die Berechtigung ließ sich gerade nicht prüfen."]
])("explains an upload that ended with %i %s", async (status, error, expected) => {
  vi.stubGlobal("XMLHttpRequest", class {
    upload = { onprogress: null };
    onload: (() => void) | null = null;
    status = status;
    responseText = JSON.stringify({ error });
    open(): void {}
    setRequestHeader(): void {}
    send(): void { this.onload?.(); }
  });
  stubApi(() => Response.json({ media: [], usage: usage() }));
  renderDashboard(<MediaSection channelId="fixture" active />);
  await screen.findByRole("meter");
  fireEvent.change(document.querySelector("[data-media-upload]")!,
    { target: { files: [new File(["a"], "a.png", { type: "image/png" })] } });
  await waitFor(() => expect(document.querySelector("[data-media-status]")).toHaveTextContent(expected));
});

describe("Medien upload without an answer and an unreliable list", () => {
  function failingUpload(): void {
    vi.stubGlobal("XMLHttpRequest", class {
      upload = { onprogress: null };
      onerror: (() => void) | null = null;
      open(): void {}
      setRequestHeader(): void {}
      send(): void { this.onerror?.(); }
    });
  }
  const status = () => document.querySelector("[data-media-status]")!;

  it("blames the quota only when the list could be reloaded after the failure", async () => {
    failingUpload();
    let loads = 0;
    stubApi(() => {
      loads += 1;
      return loads === 1 ? Response.json({ media: [], usage: usage({ count: 100 }) }) : Response.json({ error: "down" }, { status: 503 });
    });
    renderDashboard(<MediaSection channelId="fixture" active />);
    await screen.findByRole("meter");
    fireEvent.change(document.querySelector("[data-media-upload]")!,
      { target: { files: [new File(["drei"], "gross.png", { type: "image/png" })] } });
    await waitFor(() => expect(loads).toBeGreaterThan(1));
    await waitFor(() => expect(status().textContent).toMatch(/^Upload fehlgeschlagen/u));
    expect(status().textContent).not.toMatch(/passt nicht mehr/u);
  });

  it("does not count a file twice that has arrived although the answer was lost", async () => {
    failingUpload();
    let arrived = false;
    stubApi(() => Response.json({ media: [], usage: usage({ bytes: arrived ? 491 * MB : 480 * MB }) }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    await screen.findByRole("meter");
    arrived = true;
    const file = Object.defineProperty(new File(["drei"], "gross.png", { type: "image/png" }), "size", { value: 10 * MB });
    fireEvent.change(document.querySelector("[data-media-upload]")!, { target: { files: [file] } });
    await waitFor(() => expect(status().textContent).toMatch(/^Upload fehlgeschlagen/u));
    expect(status().textContent).not.toMatch(/passt nicht mehr/u);
  });
});

describe("Medien upload refused before sending", () => {
  it.each([
    ["too large", "image/png", 51 * MB, "Datei ist größer als 50 MB."],
    ["empty", "image/png", 0, "Datei ist leer."],
    ["an unknown type", "text/plain", 4, "Dateityp wird nicht unterstützt."]
  ])("names the reason for a file that is %s", async (_name, type, size, expected) => {
    stubApi(() => Response.json({ media: [], usage: usage({ count: 100 }) }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    await screen.findByRole("meter");
    const file = Object.defineProperty(new File(["drei"], "datei", { type }), "size", { value: size });
    fireEvent.change(document.querySelector("[data-media-upload]")!, { target: { files: [file] } });
    await waitFor(() => expect(document.querySelector("[data-media-status]")).toHaveTextContent(expected));
  });
});

describe("Medien rename", () => {
  interface Options { patch?: (name: string) => Response | Promise<Response>; names?: () => string[] }
  const renames: string[] = [];

  async function open({ patch, names }: Options = {}) {
    renames.length = 0;
    let name = "Clip.mp4";
    stubApi(async (method, _path, body) => {
      if (method === "PATCH") {
        const next = (body as { name: string }).name;
        renames.push(next);
        const response = await (patch?.(next) ?? Response.json({ id: 14, name: next }));
        if (response.ok) name = next;
        return response;
      }
      return Response.json({ media: (names?.() ?? [name]).map((entry, index) => clip({ id: 14 + index, name: entry })), usage: usage() });
    });
    const view = renderDashboard(<><MediaSection channelId="fixture" active /><Toasts /></>);
    await pick("Clip.mp4");
    const field = rename("Clip.mp4");
    return { ...view, field };
  }
  const type = (field: HTMLElement, value: string) => { field.focus(); fireEvent.change(field, { target: { value } }); };
  const save = () => screen.queryByRole<HTMLButtonElement>("button", { name: /^Speichern/u });
  const cancel = () => screen.queryByRole("button", { name: /^Abbrechen/u });
  // SettingsPage warns before leaving the page for every dirty entry in the registry.
  const leaveWarning = () => hasDirtyDrafts(getDraftSnapshot());

  it("neither saves nor discards a typed name when the field loses focus", async () => {
    const { field } = await open();
    expect([save(), cancel()]).not.toContain(null);
    type(field, "Jubel.mp4");
    field.blur();
    expect(field).toHaveValue("Jubel.mp4");
    expect(save()).toBeEnabled();
    expect(cancel()).toBeEnabled();
    expect(renames).toEqual([]);
    // Unverändert gespeichert schließt das Feld, ohne etwas zu senden.
    type(field, "Clip.mp4");
    fireEvent.click(save()!);
    expect(save()).toBeNull();
    expect(renames).toEqual([]);
  });

  it("saves with the button, confirms, and puts the focus back on „Umbenennen“", async () => {
    const { field } = await open();
    type(field, "  Jubel.mp4 ");
    save()!.focus();
    fireEvent.click(save()!);
    expect(await screen.findByText("Medienname gespeichert.")).toBeVisible();
    await waitFor(() => expect(save()).toBeNull());
    expect(renames).toEqual(["Jubel.mp4"]);
    expect(screen.getByRole("heading", { name: "Jubel.mp4" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Umbenennen: Jubel.mp4" })).toHaveFocus();
  });

  it("restores the stored name with Escape and with the button", async () => {
    const { field } = await open();
    type(field, "Jubel.mp4");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Umbenennen: Clip.mp4" })).toHaveFocus();
    expect(save()).toBeNull();
    const again = rename("Clip.mp4");
    expect(again).toHaveValue("Clip.mp4");
    type(again, "Jubel.mp4");
    cancel()!.focus();
    fireEvent.click(cancel()!);
    expect(again).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Umbenennen: Clip.mp4" })).toHaveFocus();
    expect(renames).toEqual([]);
  });

  it("follows the name rules of the server", async () => {
    const { field } = await open();
    expect(field.maxLength).toBe(120);
    for (const empty of ["", "   "]) {
      type(field, empty);
      expect(save()).toBeDisabled();
      expect(field).toHaveAttribute("aria-invalid", "true");
      fireEvent.submit(field.form!);
    }
    type(field, "Ju\tbel\u007f.mp4");
    expect(field).toHaveValue("Jubel.mp4");
    expect(renames).toEqual([]);
  });

  it("sends a name only once while it is being saved", async () => {
    let finish!: (response: Response) => void;
    const { field } = await open({ patch: () => new Promise((resolve) => { finish = resolve; }) });
    type(field, "Jubel.mp4");
    fireEvent.click(save()!);
    await waitFor(() => expect(renames).toHaveLength(1));
    expect(screen.getByRole("button", { name: /^Speichert/u })).toBeDisabled();
    expect(cancel()).toBeDisabled();
    expect(field.readOnly).toBe(true);
    fireEvent.submit(field.form!);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field).toHaveValue("Jubel.mp4");
    finish(Response.json({ id: 14, name: "Jubel.mp4" }));
    await waitFor(() => expect(cancel()).toBeNull());
    expect(renames).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Jubel.mp4" })).toBeVisible();
  });

  it("keeps the typed name when saving fails", async () => {
    const { field } = await open({ patch: () => Response.json({ error: "media_not_found" }, { status: 404 }) });
    type(field, "Jubel.mp4");
    fireEvent.submit(field.form!);
    expect(await screen.findByRole("alert")).toBeVisible();
    await waitFor(() => expect(save()).toBeEnabled());
    expect(field).toHaveValue("Jubel.mp4");
  });

  it("keeps a typed name when a new list arrives and otherwise shows the new stored name", async () => {
    let names = ["Clip.mp4", "Zweites.png"];
    const { client, field } = await open({ names: () => names });
    type(field, "Jubel.mp4");
    names = ["Extern.mp4", "Extern.png", "Neu.gif"];
    await client.refetchQueries({ queryKey: keys.media("fixture") });
    await pick("Extern.png");
    expect(screen.getByRole("heading", { name: "Extern.png" })).toBeVisible();
    // Ein offener Name bleibt stehen, auch wenn inzwischen ein anderes Medium gewählt war.
    expect(field).toHaveValue("Jubel.mp4");
    await pick("Extern.mp4");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.getByRole("heading", { name: "Extern.mp4" })).toBeVisible();

    const again = rename("Extern.mp4");
    type(again, "Extern.mp");
    type(again, "Extern.mp4");
    names = ["Nochmal.mp4"];
    await client.refetchQueries({ queryKey: keys.media("fixture") });
    await waitFor(() => expect(again).toHaveValue("Nochmal.mp4"));
  });

  it("shows the saved name even when the list cannot be reloaded", async () => {
    let saved = false;
    const { field } = await open({ patch: (name) => { saved = true; return Response.json({ id: 14, name }); },
      names: () => { if (saved) throw new Error("offline"); return ["Clip.mp4"]; } });
    type(field, "Jubel.mp4");
    fireEvent.submit(field.form!);
    await waitFor(() => expect(renames).toHaveLength(1));
    await waitFor(() => expect(cancel()).toBeNull());
    expect(field).toHaveValue("Jubel.mp4");
  });

  it("warns before leaving the page only while a typed name is open", async () => {
    const { field } = await open();
    expect(leaveWarning()).toBe(false);
    type(field, "Jubel.mp4");
    expect(leaveWarning()).toBe(true);
    fireEvent.click(cancel()!);
    expect(leaveWarning()).toBe(false);
  });
});

describe("Medien previews", () => {
  it("loads images lazily and a video only when its card comes near the view", async () => {
    const observed = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(element: Element): void { observed.set(element, this.callback); }
      disconnect(): void {}
    });
    stubApi(() => Response.json({ media: [clip(), clip({ id: 15, name: "Bild.png", kind: "image", url: "/bild" })], usage: usage() }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    await screen.findByRole("button", { name: "Bild.png" });
    expect(document.querySelector(".media-tile img")).toHaveAttribute("loading", "lazy");
    const video = document.querySelector("video")!;
    expect(video).not.toHaveAttribute("src");
    const notify = (isIntersecting: boolean) => act(() => observed.get(video)!(
      [{ target: video, isIntersecting } as unknown as IntersectionObserverEntry], {} as IntersectionObserver));
    notify(false);
    expect(video).not.toHaveAttribute("src");
    notify(true);
    expect(video).toHaveAttribute("src", "/clip");
    expect(video).toHaveAttribute("preload", "metadata");
  });
});

describe("Medien trim", () => {
  it("offers Zuschneiden only for videos and marks trimmed ones", async () => {
    stubApi(() => Response.json({ media: [
      clip({ duration_ms: 18_000, trim_start_ms: null, trim_end_ms: null }),
      clip({ id: 15, name: "Kurz.webm", mime: "video/webm", duration_ms: 18_000, trim_start_ms: 2_000, trim_end_ms: 8_000 }),
      clip({ id: 16, name: "Offen.webm", mime: "video/webm", duration_ms: 18_000, trim_start_ms: 2_500, trim_end_ms: null }),
      clip({ id: 17, name: "Bild.png", kind: "image", mime: "image/png", url: "/bild", duration_ms: null }),
      clip({ id: 18, name: "Ton.mp3", kind: "audio", mime: "audio/mpeg", url: "/ton", duration_ms: 4_000 })
    ], usage: usage() }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    const card = async (name: string) => {
      await pick(name);
      return screen.getByRole("button", { name: `Medium ${name} löschen` }).closest(".media-card")!;
    };
    await pick("Clip.mp4");
    expect(screen.getByRole("button", { name: "Clip.mp4: Zuschnitt und Ton" })).toHaveTextContent("Zuschnitt und Ton");
    expect((await card("Clip.mp4")).querySelector("[data-trim-label]")).toBeNull();
    expect((await card("Clip.mp4")).querySelector(".media-meta")).toHaveTextContent("18,0 s");
    expect((await card("Bild.png")).querySelector(".media-trim-button")).toBeNull();
    // Der Name einer Tonzeile nennt auch ihre Länge.
    fireEvent.click(screen.getByRole("button", { name: /^Ton\.mp3/u }));
    const sound = screen.getByRole("button", { name: "Medium Ton.mp3 löschen" }).closest(".media-card")!;
    expect(sound.querySelector(".media-meta")).toHaveTextContent("4,0 s");
    expect(sound.querySelector(".media-trim-button")).toBeNull();
    const open = await card("Offen.webm");
    expect(screen.getByRole("button", { name: "Offen.webm: Zuschnitt und Ton" })).toHaveClass("btn-small");
    expect(open.querySelector("[data-trim-label]")).toHaveTextContent("0:02,5–Ende · zugeschnitten");
    expect(open.querySelector(".media-meta")).toHaveTextContent("15,5 s");

    const short = await card("Kurz.webm");
    const trimButton = screen.getByRole("button", { name: "Kurz.webm: Zuschnitt und Ton" });
    expect(short.querySelector("[data-trim-label]")).toHaveTextContent("0:02–0:08 · zugeschnitten");
    expect(short.querySelector("[data-trim-label] .mono")).toHaveTextContent("0:02–0:08");
    expect(short.querySelector(".media-meta")).toHaveTextContent("6,0 s");
    // The button sits below "Benutzt von", the label right above it.
    const parts = [...short.children].map((element) => element.matches("[data-trim-label]") ? "label"
      : element.contains(trimButton) ? "button" : element.textContent?.startsWith("Nicht verwendet") ? "used" : "");
    expect(parts.filter(Boolean)).toEqual(["used", "label", "button"]);

    // A click does not focus the button in every browser (Safari); the dialog still hands the focus back to it.
    (document.activeElement as HTMLElement | null)?.blur();
    expect(trimButton).not.toHaveFocus();
    fireEvent.click(trimButton);
    const dialog = screen.getByRole("dialog", { name: "Zuschnitt und Ton" });
    expect(dialog).toHaveTextContent("Kurz.webm");
    expect(screen.getByRole("spinbutton", { name: "Start bei" })).toHaveValue(2);
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trimButton).toHaveFocus();
  });
});

describe("Medien volume", () => {
  it("spielt ein Video nach dem Aufheben der Stummschaltung so laut wie eingestellt, auch aus dem Papierkorb", async () => {
    stubApi((_method, path) => Response.json(path === "/media/trash"
      ? { media: [{ id: 21, name: "weg.mp4", kind: "video", bytes: MB, duration_ms: 4_000, trim_start_ms: null, trim_end_ms: null,
        volume: 0.2, trashed_at: Date.now(), expires_at: Date.now() + 86_400_000,
        actor: { kind: "system", id: null, login: null, role: null } }] }
      : { media: [clip({ name: "Leise.mp4", volume: 0.5 })], usage: usage({ trashed: { count: 1, bytes: MB } }) }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    await pick("Leise.mp4");
    const card = screen.getByRole("button", { name: "Medium Leise.mp4 löschen" }).closest(".media-card")!;
    expect(card.querySelector("video")!.volume).toBe(0.5);
    const trashed = (await screen.findByRole("heading", { name: "weg.mp4" })).closest("li")!;
    expect(trashed.querySelector("video")!.volume).toBe(0.2);
  });

  it("marks quieter videos on the card", async () => {
    stubApi(() => Response.json({ media: [
      clip({ name: "Leise.mp4", volume: 0.5 }), clip({ id: 15, name: "Stumm.mp4", volume: 0 }),
      clip({ id: 16, name: "Voll.mp4", volume: null })
    ], usage: usage() }));
    renderDashboard(<MediaSection channelId="fixture" active />);
    for (const [name, label] of [["Leise.mp4", "50 % Lautstärke"], ["Stumm.mp4", "stumm"], ["Voll.mp4", null]] as const) {
      await pick(name);
      const card = screen.getByRole("button", { name: `Medium ${name} löschen` }).closest(".media-card")!;
      expect(card.querySelector("[data-volume-label]")?.textContent ?? null).toBe(label);
    }
  });
});

describe("Medien names in the save bar", () => {
  const entry = () => getDraftSnapshot().get("media");
  const type = (field: HTMLElement, value: string) => { field.focus(); fireEvent.change(field, { target: { value } }); };

  async function open(section = "media") {
    let name = "Clip.mp4";
    stubApi((method, _path, body) => {
      if (method === "PATCH") name = (body as { name: string }).name;
      return method === "PATCH" ? Response.json({ id: 14, name }) : Response.json({ media: [clip({ name })], usage: usage() });
    });
    const view = renderDashboard(<><MediaSection channelId="fixture" active /><Toasts /><SaveBar activeSection={section} /></>);
    await pick("Clip.mp4");
    const field = rename("Clip.mp4");
    return { ...view, field };
  }

  it("registers one entry while a name is open and drops it after cancel", async () => {
    const { field } = await open();
    expect(entry()).toBeUndefined();
    type(field, "Jubel.mp4");
    expect(entry()).toMatchObject({ dirty: true, pending: false, valid: true });
    fireEvent.click(screen.getByRole("button", { name: /^Abbrechen/u }));
    expect(entry()).toBeUndefined();
  });

  it("drops the entry after saving", async () => {
    const { field } = await open();
    type(field, "Jubel.mp4");
    fireEvent.submit(field.form!);
    await waitFor(() => expect(entry()).toBeUndefined());
    expect(field).toHaveValue("Jubel.mp4");
  });

  it("drops the entry when the card with an open name disappears", async () => {
    const { field, client } = await open();
    type(field, "Jubel.mp4");
    expect(entry()?.dirty).toBe(true);
    client.setQueryData(keys.media("fixture"), { media: [], usage: usage() });
    await waitFor(() => expect(entry()).toBeUndefined());
  });

  it("tells the bar about an open name and keeps its own buttons disabled", async () => {
    const { field } = await open();
    expect(document.querySelector("[data-page-save-state]")).toHaveTextContent("Alle Änderungen gespeichert");
    type(field, "Jubel.mp4");
    expect(document.querySelector("[data-page-save-state]")).toHaveTextContent("Ungespeicherte Änderungen");
    expect(document.querySelector(".savebar")).toHaveAttribute("data-readonly", "true");
    expect(document.querySelector("[data-page-save]")).toBeDisabled();
  });

  it("tells another section about an open name", async () => {
    const { field } = await open("rules");
    type(field, "Jubel.mp4");
    expect(document.querySelector("[data-page-save-state]")).toHaveTextContent("Ungespeicherte Änderungen in einem anderen Bereich");
  });
});

describe("Papierkorb", () => {
  const DAY = 24 * 60 * MINUTE;
  const person = (values: Record<string, unknown> = {}) =>
    ({ kind: "user", id: "person-1", login: "beispiel_mod", role: "manager", ...values });
  const nobody = (kind: string) => ({ kind, id: null, login: null, role: null });
  const inTrash = (id: number, values: Record<string, unknown> = {}) => ({ id, name: `weg-${String(id)}.mp4`, kind: "video",
    bytes: 3 * MB, duration_ms: 4_000, trim_start_ms: null, trim_end_ms: null, trashed_at: Date.now() - DAY, expires_at: Date.now() + 29 * DAY, actor: person(), ...values });

  /** The trash as the server keeps it; `media` follows what is restored. */
  function stubTrash(items: Array<ReturnType<typeof inTrash>>, answer?: (action: string) => Response | undefined) {
    let trash = [...items];
    const writes: string[] = [];
    const bodies: unknown[] = [];
    let loads = 0;
    let deleting = 0;
    stubApi((method, path, body) => {
      if (path === "/media/trash") return Response.json({ media: trash });
      const action = path.match(/^\/media\/([0-9]+)\/(restore|purge)$/u);
      if (method === "POST" && action) {
        writes.push(path);
        bodies.push(body);
        const refused = answer?.(action[2]!);
        if (refused) return refused;
        trash = trash.filter((item) => item.id !== Number(action[1]));
        if (action[2] === "restore") return Response.json(clip({ id: Number(action[1]) }));
        deleting += 1;
        return new Response(null, { status: 204 });
      }
      loads += 1;
      return Response.json({ media: [], usage: usage({ deleting,
        trashed: { count: trash.length, bytes: trash.length * 3 * MB } }) });
    });
    return { writes, bodies, loads: () => loads };
  }

  const card = () => screen.queryByRole("region", { name: "Papierkorb" });
  const open = (canPurge: boolean) =>
    renderDashboard(<><MediaSection channelId="fixture" active canPurge={canPurge} /><Toasts /></>);
  const row = async (name: string) => (await screen.findByRole("heading", { name })).closest("li")!;

  it("shows no card and asks for nothing while the trash is empty", async () => {
    const paths: string[] = [];
    stubApi((_method, path) => { paths.push(path); return Response.json({ media: [clip()], usage: usage() }); });
    open(true);
    await screen.findByRole("meter");
    expect(card()).toBeNull();
    expect(paths).not.toContain("/media/trash");
  });

  it("names every medium with size, person, time left and preview", async () => {
    // Without an observer a video gets its source at once.
    vi.stubGlobal("IntersectionObserver", undefined);
    stubTrash([inTrash(1), inTrash(2, { kind: "image", bytes: 2 * KB, duration_ms: null, actor: nobody("unknown"),
      expires_at: Date.now() + 60 * MINUTE }), inTrash(3, { kind: "audio", actor: person({ login: "chefin", role: "admin" }) })]);
    open(true);
    const first = await row("weg-1.mp4");
    expect(first).toHaveTextContent("Video3,0 MB · 4,0 s");
    expect(first).toHaveTextContent("Gelöscht von: beispiel_mod · Manager");
    expect(first).toHaveTextContent("Noch 29 Tage");
    expect(first.querySelector("video")).toHaveAttribute("src", "/api/c/fixture/changes/media/1");
    const second = await row("weg-2.mp4");
    expect(second).toHaveTextContent("Gelöscht von: Unbekannt (während eines Rückfalls)");
    expect(second).toHaveTextContent("Noch weniger als 1 Tag");
    expect(second.querySelector("img")).toHaveAttribute("src", "/api/c/fixture/changes/media/2");
    const third = await row("weg-3.mp4");
    expect(third).toHaveTextContent("Gelöscht von: chefin · Super-Admin");
    expect(third.querySelector("audio")).toHaveAttribute("src", "/api/c/fixture/changes/media/3");
    expect(card()).toHaveTextContent("30 Tage");
  });

  it("restores a medium; the card goes with the last one", async () => {
    const server = stubTrash([inTrash(1)]);
    open(false);
    fireEvent.click(await screen.findByRole("button", { name: "Zurückholen: weg-1.mp4" }));
    await waitFor(() => expect(card()).toBeNull());
    expect(server.writes).toEqual(["/media/1/restore"]);
    expect(server.bodies).toEqual([{}]);
    expect(await screen.findByText("Medium zurückgeholt.")).toBeVisible();
  });

  it.each([
    ["restore", "Zurückholen"],
    ["purge", "Endgültig löschen"]
  ])("keeps the keyboard focus in reach after a %s: next entry, then the trash, then the library", async (_action, label) => {
    vi.stubGlobal("confirm", () => true);
    stubTrash([inTrash(1), inTrash(2), inTrash(3)]);
    open(true);
    for (const [name, target] of [["weg-2.mp4", "weg-3.mp4"], ["weg-3.mp4", "Papierkorb"], ["weg-1.mp4", "Medien"]] as const) {
      const button = await screen.findByRole("button", { name: `${label}: ${name}` });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(screen.queryByRole("heading", { name })).toBeNull());
      await waitFor(() => expect(screen.getByRole("heading", { name: target })).toHaveFocus());
    }
    expect(card()).toBeNull();
  });

  it("does not take the focus away from somebody who has moved on", async () => {
    stubTrash([inTrash(1), inTrash(2)]);
    open(true);
    fireEvent.click(await screen.findByRole("button", { name: "Zurückholen: weg-1.mp4" }));
    const other = document.querySelector<HTMLElement>("[data-media-upload]")!;
    other.focus();
    expect(await screen.findByText("Medium zurückgeholt.")).toBeVisible();
    expect(other).toHaveFocus();
  });

  it("offers no jump to a card without entries", async () => {
    // What has expired still counts in the usage of an older answer, but the trash no longer lists it.
    stubApi((_method, path) => Response.json(path === "/media/trash" ? { media: [] }
      : { media: [], usage: usage({ trashed: { count: 1, bytes: MB } }) }));
    open(true);
    await screen.findByRole("meter");
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Papierkorb \(\d+\)$/u })).toBeNull());
    expect(card()).toBeNull();
  });

  it("shows the length of the clip of a trimmed video, like the library", async () => {
    stubTrash([inTrash(1, { trim_start_ms: 500, trim_end_ms: 2_000 })]);
    open(true);
    expect(await row("weg-1.mp4")).toHaveTextContent("Video3,0 MB · 1,5 s");
  });

  it("offers „Endgültig löschen“ only to who may, and asks first", async () => {
    const items = [inTrash(1), inTrash(2)];
    const server = stubTrash(items);
    const view = open(false);
    await row("weg-1.mp4");
    expect(screen.queryByRole("button", { name: /^Endgültig löschen/u })).toBeNull();
    view.unmount();

    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    open(true);
    const button = await screen.findByRole("button", { name: "Endgültig löschen: weg-1.mp4" });
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/weg-1\.mp4.*endgültig löschen.*nicht rückgängig/su));
    expect(server.writes).toEqual([]);

    confirm.mockReturnValue(true);
    fireEvent.click(button);
    expect(await screen.findByText(/Der Platz wird gleich frei/u, { selector: "[data-toast] *, [data-toast]" })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "weg-1.mp4" })).toBeNull());
    expect(server.writes).toEqual(["/media/1/purge"]);
    // The deletion the person saw, so that a later one is not confirmed by accident.
    expect(server.bodies).toEqual([{ trashed_at: items[0]!.trashed_at }]);
  });

  it("loads the usage again after emptying, until the file is gone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal("confirm", () => true);
    const server = stubTrash([inTrash(1), inTrash(2)]);
    open(true);
    fireEvent.click(await screen.findByRole("button", { name: "Endgültig löschen: weg-1.mp4" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "weg-1.mp4" })).toBeNull());
    const before = server.loads();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(server.loads()).toBeGreaterThanOrEqual(before + 2);
  });

  it.each([
    ["restore", 409, "media_not_in_trash", "Das Medium liegt nicht mehr im Papierkorb."],
    ["restore", 503, "authorization_unavailable", "Die Berechtigung ließ sich gerade nicht prüfen. Bitte erneut versuchen."],
    ["purge", 403, "forbidden", "Du darfst diese Änderung nicht vornehmen."]
  ])("explains a refused %s (%s %s)", async (action, status, error, text) => {
    vi.stubGlobal("confirm", () => true);
    stubTrash([inTrash(1)], () => Response.json({ error }, { status }));
    open(true);
    fireEvent.click(await screen.findByRole("button",
      { name: `${action === "restore" ? "Zurückholen" : "Endgültig löschen"}: weg-1.mp4` }));
    expect(await screen.findByText(text)).toBeVisible();
    expect(screen.getByRole("heading", { name: "weg-1.mp4" })).toBeVisible();
  });

  it("asks to move a medium to the trash instead of deleting it", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    stubApi(() => Response.json({ media: [clip()], usage: usage() }));
    open(true);
    await pick("Clip.mp4");
    fireEvent.click(screen.getByRole("button", { name: "Medium Clip.mp4 löschen" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("In den Papierkorb legen? 30 Tage zurückholbar"));
  });

  it("jumps from the usage to the card", async () => {
    stubTrash([inTrash(1)]);
    open(true);
    await row("weg-1.mp4");
    fireEvent.click(screen.getByRole("button", { name: /^Papierkorb \(\d+\)$/u }));
    expect(screen.getByRole("heading", { name: "Papierkorb" })).toHaveFocus();
    // Der Anteil am Kontingent steht im Papierkorb, nicht mehr in der Belegungszeile.
    expect(card()).toHaveTextContent(/zurzeit \d+ (Medium|Medien) mit /u);
    expect(usageBox()).not.toHaveTextContent("Papierkorb");
  });

  it("says so if the trash cannot be loaded", async () => {
    stubApi((_method, path) => path === "/media/trash" ? Response.json({ error: "unavailable" }, { status: 503 })
      : Response.json({ media: [], usage: usage({ trashed: { count: 1, bytes: MB } }) }));
    open(true);
    expect(await screen.findByText(/Der Papierkorb konnte nicht geladen werden/u)).toBeVisible();
    expect(screen.getByRole("button", { name: "Erneut laden" })).toBeVisible();
  });

  it("hides the card with the worker of the fallback version, and advises only to delete", async () => {
    let old = false;
    const paths: string[] = [];
    stubApi((_method, path) => {
      paths.push(path);
      if (path === "/media/trash") {
        return old ? Response.json({ error: "not_found" }, { status: 404 }) : Response.json({ media: [inTrash(1)] });
      }
      const values: Partial<MediaUsage> = usage({ count: 100, trashed: { count: 1, bytes: MB } });
      if (old) delete values.trashed;
      return Response.json({ media: [], usage: values });
    });
    const { client } = open(true);
    await row("weg-1.mp4");
    old = true;
    await act(() => client.refetchQueries({ queryKey: keys.media("fixture") }));
    await waitFor(() => expect(card()).toBeNull());
    expect(screen.queryByRole("button", { name: /^Papierkorb \(\d+\)$/u })).toBeNull();
    expect(usageBox()).toHaveTextContent("Lösche Medien, die du nicht brauchst.");
    expect(usageBox()).not.toHaveTextContent(/Endgültig löschen|Papierkorb/u);
  });
});

describe("Medien usage links", () => {
  async function openCard(used_by: unknown[]): Promise<ReturnType<typeof vi.fn>> {
    stubApi(() => Response.json({ media: [clip({ used_by })] }));
    const onJump = vi.fn();
    renderDashboard(<MediaSection channelId="fixture" onJump={onJump} />);
    await pick("Clip.mp4");
    return onJump;
  }

  it("jumps to the alert, the scene and the Topfi settings", async () => {
    const onJump = await openCard([
      { kind: "alert", id: 3, name: "Sub Alerts" },
      { kind: "scene", id: 0, name: "Szene" },
      { kind: "topfi", id: 0, name: "Topfi" }
    ]);
    for (const [button, target] of [
      ["Alert Sub Alerts öffnen", { kind: "alert", alertId: 3 }],
      ["Szene öffnen", { kind: "scene", scene: "main" }],
      ["Topfi-Einstellungen öffnen", { kind: "view", view: "topfi" }]
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: button }));
      expect(onJump).toHaveBeenLastCalledWith(target);
    }
  });

  it("lists an alert once per id and keeps two alerts of the same name apart", async () => {
    const onJump = await openCard([
      { kind: "alert", id: 3, name: "Raid", layer: "sound" },
      { kind: "alert", id: 3, name: "Raid", layer: "Bild" },
      { kind: "alert", id: 4, name: "Raid" }
    ]);
    const buttons = screen.getAllByRole("button", { name: "Alert Raid öffnen" });
    expect(buttons).toHaveLength(2);
    buttons.forEach((button) => fireEvent.click(button));
    expect(onJump.mock.calls).toEqual([[{ kind: "alert", alertId: 3 }], [{ kind: "alert", alertId: 4 }]]);
  });

  it("keeps entries without a known target as text", async () => {
    await openCard([{ kind: "später", id: 9, name: "Unbekannt" }, { name: "Ohne Art" }]);
    const list = screen.getByRole("list", { name: "Benutzt von" });
    expect([...list.children].map((entry) => entry.textContent)).toEqual(["Unbekannt", "Ohne Art"]);
    expect(list.querySelector("button")).toBeNull();
  });

  it("names a rule with a person table, links it and does not call the medium unused", async () => {
    const onJump = await openCard([
      { kind: "alert", id: 9, name: "Sub Alerts" },
      { kind: "rule", id: 9, name: "Persönliche Videos", people: ["Person_A", "Person_B"] }
    ]);
    const list = screen.getByRole("list", { name: "Benutzt von" });
    expect([...list.children].map((entry) => entry.textContent))
      .toEqual(["Sub Alerts", "Regel „Persönliche Videos“ · 2 Personen"]);
    expect(list.querySelectorAll("button")).toHaveLength(2);
    expect(screen.queryByText("Nicht verwendet")).toBeNull();
    expect(onJump).not.toHaveBeenCalled();
  });

  it("says when a medium is not used", async () => {
    await openCard([]);
    expect(screen.getByText("Nicht verwendet")).toBeVisible();
    expect(screen.queryByRole("list", { name: "Benutzt von" })).toBeNull();
  });
});

describe("Medien usage link with an open alert draft", () => {
  it("returns to the same draft and asks before another alert replaces it", { timeout: 20_000 }, async () => {
    const none = { type: "none", delay_ms: 0, duration_ms: 0 };
    const alert = (id: number, name: string) => ({ id, record_id: `alert-${String(id)}`, name, revision: 1, doc: {
      v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
      tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
      duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 }, frame: { w: 1920, h: 1080, x: 0, y: 0, sw: 100 },
      layers: [{ id: "a", name: "Bild", type: "image", media_id: 8, fit: "cover", x: 0, y: 0, w: 50, h: 50, z: 0,
        opacity: 1, enter: none, exit: none, states: ["normal", "neutral"] }]
    } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
      ] });
      if (path.endsWith("/alerts")) return Response.json({ alerts: [alert(41, "Raid"), alert(42, "Follow")] });
      if (path.endsWith("/media")) return Response.json({ media: [{ id: 8, name: "Wolken", kind: "image", mime: "image/png",
        bytes: 42, url: "/clouds", used_by: [{ kind: "alert", id: 41, name: "Raid" }, { kind: "alert", id: 42, name: "Follow" }] }] });
      if (path.endsWith("/config")) return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } },
        block_terms: [], revision: 1 });
      if (path.endsWith("/rules")) return Response.json({ rules: [] });
      if (path.endsWith("/links")) return Response.json({ links: {} });
      return Response.json({});
    }));
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    window.history.pushState(null, "", "/settings/1234#alerts");
    renderDashboard(<SettingsPage channelId="1234" />);
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    const nameField = () => document.querySelector<HTMLInputElement>("[data-alert-name]")!;
    fireEvent.change(nameField(), { target: { value: "Raid neu" } });
    const toMedia = async (): Promise<void> => {
      fireEvent.click(document.querySelector<HTMLAnchorElement>("[data-media-open]")!);
      await pick("Wolken");
    };

    await toMedia();
    fireEvent.click(screen.getByRole("button", { name: "Alert Raid öffnen" }));
    await waitFor(() => expect(document.body.dataset.editorOpen).toBe("true"));
    expect(nameField().value).toBe("Raid neu");
    expect(confirm).not.toHaveBeenCalled();

    await toMedia();
    fireEvent.click(screen.getByRole("button", { name: "Alert Follow öffnen" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(
      "Im Alert-Editor gibt es ungespeicherte Änderungen. Alert trotzdem wechseln?"));
    expect(document.body.dataset.editorOpen).toBe("true");
    expect(nameField().value).toBe("Raid neu");

    confirm.mockReturnValue(true);
    await toMedia();
    fireEvent.click(screen.getByRole("button", { name: "Alert Follow öffnen" }));
    await waitFor(() => expect(nameField().value).toBe("Follow"));
    await waitFor(() => expect(document.body.dataset.editorOpen).toBe("true"));
  });
});
