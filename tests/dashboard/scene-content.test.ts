import { describe, expect, it } from "vitest";
import { contentPrint } from "../../src/channel/changes/print";
import { conflictsOf, isContested, keepMine, reconcileDraft, takeTheirs } from "../../src/dashboard/scenes/scene-conflicts";
import { autoChangeText, autoStates } from "../../src/dashboard/scenes/scene-auto-shown";
import type { ContentPatch } from "../../src/dashboard/scenes/scene-content";
import {
  applyDraft, contentBlock, contentElsewhere, contentView, dropRemoved, emptyDraft, isBlankDraft, isEmptyDraft, placeWidget, pruneDraft,
  refuseContent, requestBody, setWidgetContent, setWidgetPlaced, setWidgetShown, showBlock, type SceneData, type SceneDraft
} from "../../src/dashboard/scenes/scene-draft";
import { rowLabel, sceneRows } from "../../src/dashboard/scenes/scene-rows";
import { conflictLineText, contentBlockText, conflictText, contentElsewhereText, showBlockText } from "../../src/dashboard/scenes/scene-texts";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import type { WidgetView } from "../../src/shared/widgets";
import { irl, scene, widget as sceneWidget } from "./scene-editor-utils";

const inMain = { overlay: "main", place: { x: 10, y: 20, sw: 20 } };
const inIrl = { overlay: "irl", place: { x: 50, y: 60, sw: 30 } };
const address = "https://example.com/box?key=geheim";

/** Wie der Server: Der Abdruck folgt Name und Einstellungen. */
const widget = (patch: Partial<WidgetView> = {}, places = [inMain]): WidgetView => {
  const made = sceneWidget(places, patch);
  return { ...made, content_print: contentPrint({ name: made.name, settings: made.settings }) };
};
const hot = (settings: Record<string, unknown> = {}, patch: Partial<WidgetView> = {}, places = [inMain]) =>
  widget({ settings: { ...defaultHotWordsSettings(), ...settings }, ...patch }, places);
const item = (text: string) => ({ ...defaultTextImageItem(), text });
const banner = (settings: Record<string, unknown> = {}, patch: Partial<WidgetView> = {}, places = [inMain]) => widget({ id: 8, record_id: "record-b",
  kind: "text_image", name: "Banner", shown_in: [], settings: { ...defaultTextImageSettings(), ...settings }, ...patch }, places);
const page = (patch: Partial<WidgetView> = {}, places = [inMain]) => widget({ id: 9, record_id: "record-c", kind: "web_page", name: "Chat-Box",
  shown_in: [], settings: { w: 800, h: 600 }, address_host: "alt.example.com", address_revision: 4, ...patch }, places);

const stand = (...widgets: WidgetView[]): SceneData =>
  ({ alerts: [], widgets, scenes: [scene(), irl()], mainSize: { w: 1920, h: 1080 }, topfi: { x: 60, y: 30, sw: 20 } });
const main = () => emptyDraft("main");
const edit = (draft: SceneDraft, saved: SceneData, id: string, inputs: ContentPatch["inputs"]) => setWidgetContent(draft, saved, id, { inputs });
const sent = (draft: SceneDraft, saved: SceneData) => requestBody(draft, saved)?.widgets;
const rowsOf = (draft: SceneDraft, saved: SceneData) => {
  const view = applyDraft(draft, saved);
  return sceneRows({ sceneKey: "main", alerts: [], widgets: view.widgets!, topfiScene: "irl", draft, saved,
    conflicts: conflictsOf(draft, saved), isPeeking: false }).map((row) => rowLabel(row));
};
const isBlocked = (draft: SceneDraft, saved: SceneData) => conflictsOf(draft, saved).length > 0 || contentBlock(draft, saved) !== null;

describe("Inhalt im Entwurf", () => {
  it("schickt nur die geänderten Teile, die Einstellungen als Ganzes", () => {
    const saved = stand(hot());
    const { content_print: from } = saved.widgets![0]!;
    const named = edit(main(), saved, "record-a", { name: " Neu " });
    expect(sent(named, saved)).toEqual([{ id: 7, record_id: "record-a", content: { from, name: "Neu" } }]);
    const both = placeWidget(edit(main(), saved, "record-a", { entries: "7" }), saved, "record-a", { x: 40 });
    expect(sent(both, saved)).toEqual([{ id: 7, record_id: "record-a", x: { from: 10, to: 40 },
      content: { from, settings: { ...defaultHotWordsSettings(), entries: 7 } } }]);
  });

  it("fällt weg, sobald alles wie an der Grundlage steht", () => {
    const saved = stand(hot());
    const changed = edit(main(), saved, "record-a", { entries: "7" });
    expect(isEmptyDraft(changed)).toBe(false);
    expect(isBlankDraft(edit(changed, saved, "record-a", { entries: String(defaultHotWordsSettings().entries) }))).toBe(true);
  });

  it("behält eine Eingabe, die nichts ändert, ohne sie als Änderung zu zählen", () => {
    const saved = stand(hot(), banner());
    // Wer nach „Wortliste“ ein Leerzeichen tippt, will weiterschreiben.
    const typing = edit(main(), saved, "record-a", { name: "Wortliste " });
    expect(contentView(typing, saved, "record-a")!.inputs.name).toBe("Wortliste ");
    expect(isEmptyDraft(typing)).toBe(true);
    expect(isBlankDraft(typing)).toBe(false);
    expect(requestBody(typing, saved)).toBeNull();
    expect(rowsOf(typing, saved)[0]).toBe("Wortliste, an");
    // Ohne Zeitplan zählen dessen Zahlen nicht.
    expect(isEmptyDraft(edit(main(), saved, "record-b", { every_min: "5" }))).toBe(true);
  });

  it("nimmt nichts für ein Widget an, das nicht hier liegt, das es nicht gibt oder dessen Art unbekannt ist", () => {
    const saved = stand(hot({}, {}, []), widget({ id: 5, record_id: "record-x", kind: "etwas_neues" }));
    for (const id of ["record-a", "record-x", "fehlt"]) expect(edit(main(), saved, id, { name: "Neu" }).widgets).toEqual({});
    expect(contentView(main(), saved, "record-x")).toBeNull();
  });

  it("legt Name und Einstellungen über die Anzeige, aber nichts Ungültiges", () => {
    const saved = stand(banner({ items: [item("Alt")] }));
    let draft = edit(main(), saved, "record-b", { name: "Neu", items: [{ ...item("Hallo"), isClear: false }, { ...item(""), isClear: false }], rotate_s: "x" });
    const [shown] = applyDraft(draft, saved).widgets!;
    expect(shown).toMatchObject({ name: "Neu", settings: { rotate_s: 10, items: [{ text: "Hallo" }] } });
    draft = edit(draft, saved, "record-b", { name: "  " });
    expect(applyDraft(draft, saved).widgets![0]!.name).toBe("Banner");
  });

  it("nennt die Zeile", () => {
    const saved = stand(hot());
    const changed = edit(main(), saved, "record-a", { entries: "7" });
    expect(rowsOf(changed, saved)).toEqual(["Wortliste, Inhalt geändert, an"]);
    expect(rowsOf(placeWidget(changed, saved, "record-a", { x: 40 }), saved)).toEqual(["Wortliste, neuer Platz, Inhalt geändert, an"]);
    expect(rowsOf(setWidgetPlaced(changed, saved, "record-a", false), saved)).toEqual(["Wortliste, wird entfernt, Inhalt wird nicht gespeichert"]);
  });

  it("nennt die anderen Szenen, in denen er gilt", () => {
    const saved = stand(hot({}, {}, [inMain, inIrl]), banner());
    expect(contentElsewhere(placeWidget(main(), saved, "record-a", { x: 40 }), saved)).toEqual([]);
    expect(contentElsewhere(edit(main(), saved, "record-b", { name: "Neu" }), saved)).toEqual([]);
    const draft = edit(main(), saved, "record-a", { name: "Neu" });
    expect(contentElsewhereText(contentElsewhere(draft, saved), saved.scenes)).toBe("Geänderter Inhalt gilt auch in IRL.");
    expect(contentElsewhere(setWidgetPlaced(draft, saved, "record-a", false), saved)).toEqual([]);
    expect(contentElsewhereText([], saved.scenes)).toBeUndefined();
  });
});

describe("Ungültig oder noch nicht hinzugefügt", () => {
  it("sperrt mit Feld und Grund", () => {
    const saved = stand(hot());
    const draft = edit(main(), saved, "record-a", { entries: "99" });
    expect(contentBlockText(contentBlock(draft, saved)!)).toBe("„Wortliste“, Einträge: Eine ganze Zahl von 3 bis 10.");
    expect(contentView(draft, saved, "record-a")!.problems).toEqual({ entries: "range" });
  });

  it("sperrt Getipptes mit dem Hinweis, es hinzuzufügen oder zu leeren", () => {
    const saved = stand(hot());
    const draft = setWidgetContent(main(), saved, "record-a", { typed: { extra_fillers: "ähm" } });
    expect(isEmptyDraft(draft)).toBe(false);
    expect(contentBlockText(contentBlock(draft, saved)!))
      .toBe("„Wortliste“, Eigene Füllwörter: Dort steht noch etwas, das nicht hinzugefügt ist. Füge es hinzu oder leere das Feld.");
    expect(isBlankDraft(setWidgetContent(draft, saved, "record-a", { typed: { extra_fillers: "" } }))).toBe(true);
  });

  it("ruht mit dem Entfernen und gilt nach dem Zurückholen wieder", () => {
    const saved = stand(hot());
    const gone = setWidgetPlaced(edit(main(), saved, "record-a", { entries: "99" }), saved, "record-a", false);
    expect(isBlocked(gone, saved)).toBe(false);
    expect(sent(gone, saved)).toEqual([{ id: 7, record_id: "record-a", placed: false }]);
    expect(contentBlock(setWidgetPlaced(gone, saved, "record-a", true), saved)).not.toBeNull();
  });

  it("ruht auch bei einem Hinzugefügten, das wieder entfernt ist", () => {
    const saved = stand(hot({}, {}, [inIrl]));
    const added = edit(setWidgetPlaced(main(), saved, "record-a", true), saved, "record-a", { entries: "99" });
    const gone = setWidgetPlaced(added, saved, "record-a", false);
    expect([isEmptyDraft(gone), isBlankDraft(gone), contentBlock(gone, saved)]).toEqual([true, false, null]);
    expect(contentView(setWidgetPlaced(gone, saved, "record-a", true), saved, "record-a")!.inputs.entries).toBe("99");
  });

  it("zeigt einen Fehler des Servers am Feld, bis es sich ändert, und sperrt damit nicht", () => {
    const saved = stand(hot(), banner({ items: [item("Alt")] }));
    let draft = refuseContent(edit(main(), saved, "record-a", { name: "Banner" }), 7, [{ field: "widgets[0].name", code: "duplicate" }]);
    expect(contentView(draft, saved, "record-a")!.problems).toEqual({ name: "duplicate" });
    expect(contentBlock(draft, saved)).toBeNull();
    draft = edit(draft, saved, "record-a", { entries: "7" });
    expect(contentView(draft, saved, "record-a")!.problems).toEqual({ name: "duplicate" });
    expect(contentView(edit(draft, saved, "record-a", { name: "Anders" }), saved, "record-a")!.problems).toEqual({});
    const image = refuseContent(edit(main(), saved, "record-b", { format: "wide" }), 8,
      [{ field: "widgets[1].settings.items[0].media_id", code: "media_missing" }]);
    expect(contentView(image, saved, "record-b")!.problems).toEqual({ "items[0].media_id": "media_missing" });
  });
});

describe("Nebenan geändert", () => {
  it("führt verschiedene Felder zusammen und schickt nur das eigene gegen den neuen Stand", () => {
    const before = stand(hot());
    const draft = edit(main(), before, "record-a", { entries: "7" });
    const after = stand(hot({ min_persons: 5 }, { name: "Von nebenan" }));
    const merged = pruneDraft(draft, after);
    expect(isBlocked(merged, after)).toBe(false);
    expect(contentView(merged, after, "record-a")!.inputs).toMatchObject({ name: "Von nebenan", entries: "7", min_persons: "5" });
    expect(sent(merged, after)).toEqual([{ id: 7, record_id: "record-a", content: { from: after.widgets![0]!.content_print,
      settings: { ...defaultHotWordsSettings(), entries: 7, min_persons: 5 } } }]);
    // Auch nach einer Ablehnung durch den Server.
    expect(reconcileDraft(draft, after).conflicts).toEqual([]);
  });

  it("fragt beim selben Feld und gibt beide Wege", () => {
    const before = stand(hot());
    const draft = edit(main(), before, "record-a", { entries: "7", min_persons: "4" });
    const after = stand(hot({ entries: 9 }));
    const merged = pruneDraft(draft, after);
    const conflicts = conflictsOf(merged, after);
    expect(conflicts).toMatchObject([{ kind: "content", record_id: "record-a", fields: ["entries"] }]);
    expect(isContested(conflicts, { kind: "widget", record_id: "record-a" })).toBe(true);
    expect(conflictLineText(conflicts[0]!, () => undefined)).toBe("Wortliste: Einträge nebenan geändert");
    expect(rowsOf(merged, after)).toEqual(["Wortliste, nebenan geändert, an"]);
    expect(contentView(merged, after, "record-a")).toMatchObject({ inputs: { entries: "7" }, contested: ["entries"] });
    const from = after.widgets![0]!.content_print;
    const settings = { ...defaultHotWordsSettings(), min_persons: 4 };
    const mine = keepMine(merged, after, conflicts);
    expect(isBlocked(mine, after)).toBe(false);
    expect(sent(mine, after)).toEqual([{ id: 7, record_id: "record-a", content: { from, settings: { ...settings, entries: 7 } } }]);
    const theirs = takeTheirs(merged, after, conflicts);
    expect(sent(theirs, after)).toEqual([{ id: 7, record_id: "record-a", content: { from, settings: { ...settings, entries: 9 } } }]);
  });

  it("nennt nach der Ablehnung Widget und Ausweg", () => {
    const after = stand(hot({}, { name: "Von nebenan" }));
    const reconciled = reconcileDraft(edit(main(), stand(hot()), "record-a", { name: "Meins" }), after);
    expect(conflictText(reconciled)).toBe("„Von nebenan“ wurde inzwischen geändert. Nichts ist gespeichert. Entscheide über der Bühne, was gilt.");
  });

  it("fragt nach „Meine Eingaben behalten“ nur, wenn sich dasselbe Feld noch einmal ändert", () => {
    const draft = edit(main(), stand(hot()), "record-a", { entries: "7" });
    const first = stand(hot({ entries: 9 }));
    const merged = pruneDraft(draft, first);
    const mine = keepMine(merged, first, conflictsOf(merged, first));
    const third = stand(hot({ entries: 9, operators: "broadcaster" }));
    expect(isBlocked(pruneDraft(mine, third), third)).toBe(false);
    expect(contentView(pruneDraft(mine, third), third, "record-a")!.inputs).toMatchObject({ entries: "7", operators: "broadcaster" });
    const again = stand(hot({ entries: 5 }));
    expect(conflictsOf(pruneDraft(mine, again), again)).toMatchObject([{ fields: ["entries"] }]);
  });

  it("entscheidet nur gegen genau den gezeigten Stand", () => {
    const draft = edit(main(), stand(hot()), "record-a", { entries: "7" });
    const first = stand(hot({ entries: 9 }));
    const shown = conflictsOf(pruneDraft(draft, first), first);
    const second = stand(hot({ entries: 5 }));
    const newer = pruneDraft(pruneDraft(draft, first), second);
    for (const decide of [keepMine, takeTheirs]) expect(conflictsOf(decide(newer, second, shown), second)).toMatchObject([{ fields: ["entries"] }]);
  });

  it("vergisst die Frage nicht, wenn nebenan ein weiterer Stand kommt oder man weiterschreibt", () => {
    const first = stand(hot({ entries: 9 }));
    let draft = pruneDraft(edit(main(), stand(hot()), "record-a", { entries: "7" }), first);
    const second = stand(hot({ entries: 9, min_persons: 5 }));
    draft = edit(pruneDraft(draft, second), second, "record-a", { entries: "8" });
    expect(conflictsOf(draft, second)).toMatchObject([{ fields: ["entries"] }]);
    // Steht hier dasselbe wie nebenan, ist nichts zu entscheiden; danach schon wieder.
    draft = edit(edit(draft, second, "record-a", { entries: "9", operators: "broadcaster" }), second, "record-a", {});
    expect(conflictsOf(draft, second)).toEqual([]);
    expect(conflictsOf(edit(draft, second, "record-a", { entries: "4" }), second)).toMatchObject([{ fields: ["entries"] }]);
  });

  it("fragt auch, wenn die eigene Eingabe gerade ungültig ist, und behält sie", () => {
    const after = stand(hot({ entries: 9 }));
    const merged = pruneDraft(edit(main(), stand(hot()), "record-a", { entries: "99" }), after);
    const conflicts = conflictsOf(merged, after);
    expect(conflicts).toMatchObject([{ fields: ["entries"] }]);
    const mine = keepMine(merged, after, conflicts);
    expect([conflictsOf(mine, after), contentBlock(mine, after)]).toMatchObject([[], { field: "entries", code: "range" }]);
    expect(isBlankDraft(takeTheirs(merged, after, conflicts))).toBe(true);
  });

  it("zählt eine Liste und den Zeitplan als je ein Feld", () => {
    const own = [{ ...item("Hier"), isClear: false }];
    const draft = edit(main(), stand(banner()), "record-b", { items: own, schedule: true, every_min: "30" });
    const after = stand(banner({ items: [item("Dort")], schedule: { every_min: 20, for_s: 60 } }));
    const conflicts = conflictsOf(pruneDraft(draft, after), after);
    expect(conflicts).toMatchObject([{ fields: ["items", "schedule"] }]);
    const taken = takeTheirs(pruneDraft(draft, after), after, conflicts);
    expect(isBlankDraft(taken)).toBe(true);
  });

  it("setzt einen ungültigen Wechsel zurück, sobald sein Feld nicht mehr zu sehen ist", () => {
    const three = [item("A"), item("B"), item("C")];
    const own = three.map((entry) => ({ ...entry, isClear: false }));
    const before = stand(banner({ items: three, rotate_s: 12 }));
    const typed = edit(main(), before, "record-b", { rotate_s: "x" });
    const wheel = (draft: SceneDraft, saved: SceneData) => contentView(draft, saved, "record-b")!.inputs.rotate_s;
    for (const items of [[], [item("A")]]) {
      const after = stand(banner({ items, rotate_s: 12 }));
      // Beim Abgleich: Die Liste ist hier nicht geändert.
      const synced = pruneDraft(typed, after);
      expect([wheel(synced, after), contentBlock(synced, after)]).toEqual(["12", null]);
      // Beim Übernehmen: Sie ist es auf beiden Seiten.
      const merged = pruneDraft(edit(typed, before, "record-b", { items: own.slice(0, 2) }), after);
      expect(wheel(merged, after)).toBe("x");
      const taken = takeTheirs(merged, after, conflictsOf(merged, after));
      expect([wheel(taken, after), contentBlock(taken, after)]).toEqual(["12", null]);
    }
    // Ab zwei Einträgen steht das Feld da, und Gültiges bleibt immer.
    const two = stand(banner({ items: three.slice(0, 2), rotate_s: 12 }));
    expect(contentBlock(pruneDraft(typed, two), two)).toMatchObject({ field: "rotate_s" });
    const one = stand(banner({ items: [item("A")], rotate_s: 12 }));
    expect(wheel(pruneDraft(edit(typed, before, "record-b", { rotate_s: "20" }), one), one)).toBe("20");
  });

  it("behält Getipptes, wenn nebenan die Liste wächst; mit dem fremden Stand des Felds fällt es weg", () => {
    const after = stand(hot({ extra_fillers: ["öhm"] }));
    const typed = setWidgetContent(main(), stand(hot()), "record-a", { typed: { extra_fillers: "ähm" } });
    const merged = pruneDraft(typed, after);
    expect(contentView(merged, after, "record-a")).toMatchObject({ typed: { extra_fillers: "ähm" }, inputs: { extra_fillers: ["öhm"] }, contested: [] });
    const both = pruneDraft(edit(typed, stand(hot()), "record-a", { extra_fillers: ["hmm"] }), after);
    expect(isBlankDraft(takeTheirs(both, after, conflictsOf(both, after)))).toBe(true);
  });

  it("kennt keinen Konflikt, wenn nebenan nur der Platz oder dasselbe geändert ist", () => {
    const before = stand(hot());
    const draft = edit(main(), before, "record-a", { entries: "7" });
    const moved = stand(hot({}, { revision: 9 }, [{ ...inMain, place: { x: 70, y: 20, sw: 20 } }]));
    expect(pruneDraft(draft, moved)).toBe(draft);
    expect(isBlankDraft(pruneDraft(draft, stand(hot({ entries: 7 }))))).toBe(true);
  });

  it("ruht am entfernten Widget und fragt erst nach dem Zurückholen", () => {
    const before = stand(hot());
    const after = stand(hot({}, { name: "Von nebenan" }));
    const gone = pruneDraft(setWidgetPlaced(edit(main(), before, "record-a", { name: "Meins" }), before, "record-a", false), after);
    expect(isBlocked(gone, after)).toBe(false);
    expect(sent(gone, after)).toEqual([{ id: 7, record_id: "record-a", placed: false }]);
    expect(applyDraft(gone, after).widgets![0]!.name).toBe("Von nebenan");
    const back = setWidgetPlaced(gone, after, "record-a", true);
    expect(conflictsOf(back, after)).toMatchObject([{ fields: ["name"] }]);
    // Geprüft wird gegen den Stand von dann: Nebenan ist es wieder wie am Anfang.
    expect(conflictsOf(setWidgetPlaced(gone, before, "record-a", true), before)).toEqual([]);
  });

  it("bleibt stehen, wenn das Widget nebenan aus der Szene genommen ist, und fällt mit Meldung, wenn es gelöscht ist", () => {
    const draft = edit(main(), stand(hot()), "record-a", { name: "Meins" });
    const out = stand(hot({}, {}, []));
    expect(rowsOf(draft, out)).toEqual(["Wortliste, nebenan entfernt, deine Änderung ist nicht gespeichert"]);
    expect(contentView(setWidgetPlaced(draft, out, "record-a", true), out, "record-a")!.inputs.name).toBe("Meins");
    expect(dropRemoved(draft, stand())).toMatchObject({ removed: [{ name: "Wortliste" }], draft: { widgets: {} } });
  });
});

describe("Adresse einer fremden Seite", () => {
  it("geht mit der gesehenen Revision mit und ist geleert keine Änderung", () => {
    const saved = stand(page());
    const draft = edit(main(), saved, "record-c", { address: ` ${address} ` });
    expect(sent(draft, saved)).toEqual([{ id: 9, record_id: "record-c", address: { to: address, from_revision: 4 } }]);
    expect(isBlankDraft(edit(draft, saved, "record-c", { address: "" }))).toBe(true);
    const first = stand(page({ address_host: null, address_revision: null }));
    expect(sent(edit(main(), first, "record-c", { address }), first)![0]!.address).toEqual({ to: address, from_revision: null });
  });

  it("fragt bei einer neueren Adresse nebenan, auch wenn deren Host gleich bleibt", () => {
    const draft = edit(main(), stand(page()), "record-c", { address, w: "900" });
    const after = stand(page({ address_revision: 7 }));
    const merged = pruneDraft(draft, after);
    const conflicts = conflictsOf(merged, after);
    expect(conflicts).toMatchObject([{ kind: "content", fields: ["address"] }]);
    expect(conflictLineText(conflicts[0]!, () => undefined)).toBe("Chat-Box: neuere Adresse nebenan (alt.example.com)");
    expect(sent(keepMine(merged, after, conflicts), after)).toMatchObject([{ address: { to: address, from_revision: 7 } }]);
    const taken = takeTheirs(merged, after, conflicts);
    expect(contentView(taken, after, "record-c")!.inputs).toMatchObject({ address: "", w: "900" });
    expect(sent(taken, after)![0]).not.toHaveProperty("address");
  });

  it("stört nicht, wenn hier keine getippt ist", () => {
    const after = stand(page({ address_host: "neu.example.com", address_revision: 7 }));
    const merged = pruneDraft(edit(main(), stand(page()), "record-c", { w: "900" }), after);
    expect(conflictsOf(merged, after)).toEqual([]);
    expect(sent(edit(merged, after, "record-c", { address }), after)![0]!.address).toEqual({ to: address, from_revision: 7 });
  });

  it("steht in keinem Text; nach außen geht nur ihr Host", () => {
    const before = stand(page());
    const after = stand(page({ address_revision: 7, name: "Anders" }));
    for (const typed of [address, "http://example.com/geheim", "https://ich:geheim@example.com/"]) {
      const draft = edit(main(), before, "record-c", { address: typed, name: "Meine Seite" });
      const merged = pruneDraft(draft, after);
      const conflicts = conflictsOf(merged, after);
      const block = contentBlock(draft, before);
      const texts = [rowsOf(draft, before), rowsOf(merged, after), conflicts, conflicts.map((conflict) => conflictLineText(conflict, () => undefined)),
        conflictText(reconcileDraft(draft, after)), block && contentBlockText(block), applyDraft(draft, before), applyDraft(merged, after),
        contentElsewhere(draft, before), autoStates(draft, applyDraft(draft, before).widgets!), contentView(draft, before, "record-c")!.problems];
      expect(JSON.stringify(texts)).not.toContain("geheim");
    }
    const shown = applyDraft(edit(main(), before, "record-c", { address }), before).widgets![0]!;
    expect(shown.address_host).toBe("example.com");
  });
});

describe("Auge eines hinzugefügten Widgets", () => {
  it("folgt dem Inhalt im Entwurf und meldet den Wechsel", () => {
    const saved = stand(banner({}, {}, []), page({ address_host: null, address_revision: null }, []));
    const states = (draft: SceneDraft) => autoStates(draft, applyDraft(draft, saved).widgets!);
    const empty = setWidgetPlaced(setWidgetPlaced(main(), saved, "record-b", true), saved, "record-c", true);
    const filled = edit(empty, saved, "record-b", { items: [{ ...item("Hallo"), isClear: false }] });
    expect(autoChangeText(states(empty), states(filled))).toBe("„Banner“ ist dann an.");
    expect(sent(filled, saved)).toMatchObject([{ record_id: "record-b", placed: true, shown: "auto" }, { record_id: "record-c", shown: "auto" }]);
    const half = edit(filled, saved, "record-c", { address: "https:/" });
    expect(autoChangeText(states(filled), states(half))).toBeNull();
    expect(autoChangeText(states(half), states(edit(half, saved, "record-c", { address })))).toBe("„Chat-Box“ ist dann an.");
    expect(autoChangeText(states(filled), states(empty))).toBe("„Banner“ ist dann aus: Noch kein Eintrag.");
    // Hinzufügen allein ist kein Wechsel, und wer das Auge selbst anfasst, hat entschieden.
    expect(autoChangeText(states(main()), states(filled))).toBeNull();
    expect(states(setWidgetShown(filled, saved, "record-b", false))).not.toHaveProperty("record-b");
  });
});

describe("Nur im Entwurf an und nicht zu zeigen", () => {
  const filled = [{ ...item("Hallo"), isClear: false }];
  const label = (draft: SceneDraft, saved: SceneData) => rowsOf(draft, saved)[0];

  it.each([["hier aus", [inMain], undefined], ["eben hinzugefügt", [], true]])("sperrt das Speichern mit Grund und lässt das Auge an: %s", (_, places, isNew) => {
    const saved = stand(banner({}, {}, places));
    const start = isNew ? setWidgetPlaced(main(), saved, "record-b", true) : main();
    const on = setWidgetShown(edit(start, saved, "record-b", { items: filled }), saved, "record-b", true);
    expect(showBlock(on, saved)).toBeNull();
    const empty = edit(on, saved, "record-b", { items: [] });
    expect(showBlock(empty, saved)).toEqual({ name: "Banner", reason: "Noch kein Eintrag." });
    expect(showBlockText(showBlock(empty, saved)!))
      .toBe("„Banner“ ist eingeschaltet, lässt sich aber nicht zeigen: Noch kein Eintrag. Schalte es aus oder behebe das.");
    expect(applyDraft(empty, saved).widgets![0]!.shown_in).toEqual(["main"]);
    expect(label(empty, saved)).toMatch(/Noch kein Eintrag\.$/u);
    expect(showBlock(setWidgetShown(empty, saved, "record-b", false), saved)).toBeNull();
    expect(showBlock(setWidgetPlaced(empty, saved, "record-b", false), saved)).toBeNull();
  });

  it("gilt nicht, wenn es gespeichert schon an ist oder nur von selbst angeht", () => {
    const shown = stand(banner({ items: [item("Alt")] }, { shown_in: ["main"] }));
    const emptied = edit(main(), shown, "record-b", { items: [] });
    expect([showBlock(emptied, shown), label(emptied, shown)]).toEqual([null, "Banner, Inhalt geändert, an"]);
    const away = stand(banner({}, {}, []));
    expect(showBlock(setWidgetPlaced(main(), away, "record-b", true), away)).toBeNull();
  });
});
