/** Texte zu den Szenen. */
import { OVERLAY_NAME_MAX, OVERLAY_SIZE_MAX, OVERLAY_SIZE_MIN, SCENE_RULE_LIMIT, type OverlayInfo } from "../../shared/overlays";
import { WIDGET_PLACE_LIMIT, type WidgetKind } from "../../shared/widgets";
import { ApiError } from "../data/api";
import { channelError, sceneMessages } from "../sections/channel-errors";
import { contentFieldLabel, widgetErrorText, widgetFieldText } from "../widgets/widget-texts";
import { scenesOfAlert, type PlacedAlert } from "./scene-places";
import type { Conflict, Reconciled } from "./scene-conflicts";
import { contentFieldOf } from "./scene-content";
import { isEmptyDraft, type ContentBlock, type NamedItem, type RowChange, type ShowBlock, type TakenContent } from "./scene-draft";

const sizeText = `Breite und Höhe müssen zwischen ${String(OVERLAY_SIZE_MIN)} und ${String(OVERLAY_SIZE_MAX)} Pixeln liegen.`;
export const SCENE_RULE_LIMIT_TEXT = `Mit einem „Speichern“ gehen höchstens ${String(SCENE_RULE_LIMIT)} neue Auslöser. Speichere die Szene, dann geht der nächste.`;

const fieldTexts: Record<string, string> = {
  "name text": `Gib einen Namen mit 1 bis ${String(OVERLAY_NAME_MAX)} Zeichen ein.`,
  "name duplicate": "Eine andere Szene heißt schon so.",
  "w range": sizeText,
  "h range": sizeText
};

/** Der Text zu einem abgelehnten Schreibweg der Szenen. */
export function sceneErrorText(error: unknown): string {
  if (error instanceof ApiError && error.code === "validation_failed") {
    const fields = error.data?.fields ?? [];
    // Der Code steht am Feld (`alerts[i].doc`).
    if (fields.some(({ code }) => code === "document_too_large")) return sceneMessages.document_too_large;
    const key = `${fields[0]?.field ?? ""} ${fields[0]?.code ?? ""}`;
    if (Object.hasOwn(fieldTexts, key)) return fieldTexts[key]!;
  }
  return channelError(error);
}

/** Warum eine Szene nicht gelöscht werden kann, solange Topfi in ihr liegt. */
export const TOPFI_BLOCKS_DELETE_TEXT = "Topfi liegt hier. Lege Topfi erst in eine andere Szene.";

/** Steht in der ersten Szene statt „Szene löschen“, solange es weitere gibt. */
export const MAIN_KEEPS_TEXT = "Die erste Szene lässt sich nicht löschen, solange es weitere gibt.";

const counted = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/** „Szene · 3 Widgets, 5 Alerts, Topfi“ */
export function sceneContentText({ widgets, alerts, hasTopfi }: { widgets: number; alerts: number; hasTopfi: boolean }): string {
  const parts = [widgets > 0 && counted(widgets, "Widget", "Widgets"), alerts > 0 && counted(alerts, "Alert", "Alerts"),
    hasTopfi && "Topfi"].filter(Boolean);
  return `Szene · ${parts.length > 0 ? parts.join(", ") : "leer"}`;
}

/** „in Gaming“ für die Szene, die gerade zu sehen ist. */
export const inSceneText = (key: string, scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "name">> | undefined): string =>
  `in ${scenes?.find((scene) => scene.key === key)?.name ?? "dieser Szene"}`;

/** „in Gaming, IRL“; leer ohne Szene. */
export function sceneNamesText(keys: readonly string[], scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "name">>): string {
  if (keys.length === 0) return "";
  return `in ${keys.map((key) => scenes.find((scene) => scene.key === key)?.name ?? "gelöschte Szene").join(", ")}`;
}

/** Warnung, wo ein Alert steht, der nirgends spielt; `null`, wenn er irgendwo an ist. */
export function alertNowhereText(alert: PlacedAlert): string | null {
  if (scenesOfAlert(alert).length > 0) return null;
  return `${alert.places?.length ? "In keiner Szene eingeschaltet" : "Liegt in keiner Szene"}, spielt nirgends`;
}

/** Meldung nach „An Inhalt anpassen“ im Alert-Editor, wenn der Alert auch in weiteren Szenen an ist. */
export function cropElsewhereText(further: readonly string[], scenes: Parameters<typeof sceneNamesText>[1] | undefined): string {
  const where = scenes ? sceneNamesText(further, scenes) : "in weiteren Szenen";
  return `Rahmen angepasst. Nach dem Speichern hat der Alert ${where} eine andere Höhe: Prüfe dort den Platz.`;
}

const rowChangeTexts: Record<RowChange, string> = {
  added: "kommt dazu",
  copy: "neue Kopie",
  taken_out: "wird entfernt",
  taken_out_elsewhere: "nebenan entfernt",
  switched_on: "wird eingeschaltet",
  switched_off: "wird ausgeschaltet",
  moved: "neuer Platz",
  moved_here: "zieht hierher",
  content: "Inhalt geändert"
};

/** Was sich an einer Zeile der Liste beim Speichern ändert. */
export const rowChangeText = (change: RowChange): string => rowChangeTexts[change];

/* Der Zustand einer Zeile, solange sich nichts ändert. */
export const PLAYS_HERE_TEXT = "spielt hier";
export const OFF_TEXT = "aus";
export const ON_TEXT = "an";
export const TOPFI_STATE_TEXT = "wenn Topfi spricht";
/** An einem entfernten Widget, dessen Inhalt geändert ist. */
export const CONTENT_NOT_SAVED_TEXT = "Inhalt wird nicht gespeichert";
/** Dasselbe rechts. */
export const CONTENT_RESTS_TEXT = "Geänderter Inhalt wird nicht gespeichert, solange es entfernt ist.";
/** An der Zeile eines Widgets, dessen Inhalt so nicht gilt. Was fehlt, steht am Feld. */
export const INVALID_CONTENT_TEXT = "Eingabe prüfen";
export const UNSAVED_CHANGE_TEXT = "deine Änderung ist nicht gespeichert";

/** An der Zeile eines Alerts, der in keiner Szene an ist. `isNew`: erst mit dem Entwurf. */
export const playsNowhereText = (isNew: boolean): string => `spielt ${isNew ? "dann " : ""}nirgends`;

/** Über der Bühne. */
export const nowhereCountText = (count: number): string =>
  `${count === 1 ? "1 Alert spielt" : `${String(count)} Alerts spielen`} dann nirgends`;

/* Was man mit einem Element machen kann, das nicht mehr oder bald nicht mehr hier liegt. */
export const RESTORE_LABEL = "Zurückholen";
export const ADD_BACK_LABEL = "Wieder hinzufügen";
export const DROP_CHANGE_LABEL = "Änderung verwerfen";

/** Rechts zu einem Entfernten. */
export const removedHereText = (kind: "alert" | "widget", scene: string): string =>
  `Liegt nach dem Speichern nicht mehr in ${scene}. ${kind === "alert" ? "Der Alert bleibt unter „Alerts“." : "Das Widget bleibt unter „Widgets“."}`;

/** Rechts zu etwas, das nebenan entfernt wurde, während es hier geändert ist. */
export const goneElsewhereText = (scene: string): string => `Liegt nicht mehr in ${scene}. Deine Änderung ist nicht gespeichert.`;
export const NO_SCENE_LEFT_TEXT = "Spielt dann in keiner Szene.";
export const NOT_ON_STAGE_TEXT = "Im Szenenbild nicht zu sehen.";

/** Die Statuszeile nach einem Handgriff: das eine Element oder, bei mehreren Alerts, ihre Zahl. */
export const doneText = (names: readonly string[], done: "entfernt" | "zurückgeholt" | "eingeschaltet" | "ausgeschaltet"): string =>
  `${names.length === 1 ? `„${names[0]!}“` : `${String(names.length)} Alerts`} ${done}.`;

/** An der Zeile, solange nicht entschieden ist, welcher Platz gilt. */
export const CONTESTED_TEXT = "nebenan geändert";

/** „Name, Einträge und Zeigen“ */
function fieldsText(fields: readonly string[]): string {
  const labels = fields.map(contentFieldLabel);
  return labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} und ${labels.at(-1)!}`;
}

/** Die Statuszeile, wenn nebenan andere Felder eines hier geänderten Widgets gespeichert wurden. */
export const takenContentText = (taken: readonly TakenContent[]): string =>
  taken.map(({ name, fields }) => `„${name}“: ${fieldsText(fields)} von nebenan übernommen.`).join(" ");

/** „Wortliste: Name und Einträge nebenan geändert“. Den fremden Wert zeigen die Felder, von einer Adresse nur den Host. */
function contentLineText({ name, fields, theirs }: Extract<Conflict, { kind: "content" }>): string {
  const list = fieldsText(fields.filter((field) => field !== "address"));
  const address = `neuere Adresse nebenan${theirs.address_host === null ? "" : ` (${theirs.address_host})`}`;
  return `${name}: ${[...(list ? [`${list} nebenan geändert`] : []), ...(fields.includes("address") ? [address] : [])].join(", ")}`;
}

const numberText = (value: number): string => value.toLocaleString("de", { maximumFractionDigits: 2 });

/** Was nebenan gilt, für den Hinweis über der Bühne. `nameOf` nennt eine Szene, solange es sie gibt. */
export function conflictLineText(conflict: Conflict, nameOf: (key: string) => string | undefined): string {
  if (conflict.kind === "size") return `Größe nebenan ${String(conflict.theirs.w)} × ${String(conflict.theirs.h)}`;
  if (conflict.kind === "content") return contentLineText(conflict);
  const { x, y, sw } = conflict.theirs;
  const values = [x === undefined ? "" : `X ${numberText(x)}`, y === undefined ? "" : `Y ${numberText(y)}`,
    sw === undefined ? "" : `Breite ${numberText(sw)}`].filter(Boolean).join(", ");
  if (conflict.kind === "topfi" && conflict.scene !== undefined) {
    return `Topfi liegt jetzt in ${nameOf(conflict.scene) ?? "einer anderen Szene"}${values && `, bei ${values}`}`;
  }
  const what = `${conflict.kind === "topfi" ? "Topfi" : conflict.name} ${x ?? y ? "liegt nebenan bei" : "hat nebenan"} ${values}`;
  return conflict.kind === "topfi" && conflict.misfit ? `${what}, das passt nicht zu deinen Werten` : what;
}

/** Hinzugefügte Widgets, die nach dem Speichern nicht zu sehen sind. */
export const notShownText = (widgets: ReadonlyArray<{ name: string; reason: string | null }>): string =>
  widgets.map(({ name, reason }) => `„${name}“ ist aus geblieben${reason === null ? "." : `: ${reason}`}`).join(" ");

const NOT_SAVED = "Nichts ist gespeichert.";
const DECIDE = "Entscheide über der Bühne, was gilt.";

/** Ohne Antwort vom Server, nach dem Neuladen. */
export const unclearText = (hasConflicts: boolean): string =>
  `Ob gespeichert wurde, ist unklar. ${hasConflicts ? DECIDE : "Prüfe, was noch offen ist, und speichere noch einmal."}`;

/** Zu Elementen, die aus dem Entwurf fallen, weil es sie nicht mehr gibt. */
export const removedText = (removed: readonly NamedItem[]): string =>
  removed.map(({ name }) => `„${name}“ gibt es nicht mehr.`).join(" ");

/** Zu Elementen, die nebenan entfernt wurden, während sie hier geändert sind. */
export const takenOutText = (items: readonly NamedItem[]): string =>
  `${items.map(({ name }) => `„${name}“`).join(", ")} ${items.length === 1 ? "liegt" : "liegen"} nicht mehr in dieser Szene.`;

/** Nach dem Abgleich mit dem neu geladenen Stand, wenn der Server das Speichern abgelehnt hat. */
export function conflictText({ draft, removed, conflicts, takenOut }: Reconciled): string {
  const gone = removed.length > 0 ? `${removedText(removed)} ` : "";
  if (takenOut.length > 0) {
    const others = conflicts.length > 0 ? "Auch anderes wurde inzwischen geändert. " : "";
    const them = takenOut.length > 1 ? "sie" : takenOut[0]!.kind === "alert" ? "ihn" : "es";
    return `${takenOutText(takenOut)} ${gone}${others}${NOT_SAVED} Füge ${them} wieder hinzu oder verwirf die Änderung.`;
  }
  const isDone = isEmptyDraft(draft);
  if (conflicts.length > 0) {
    const only = conflicts.length === 1 ? conflicts[0]! : null;
    const what = !only || only.kind === "size" ? "Die Szene" : `„${only.kind === "topfi" ? "Topfi" : only.name}“`;
    return `${gone}${what} wurde inzwischen geändert. ${NOT_SAVED} ${DECIDE}`;
  }
  if (removed.length > 0) return `${gone}${NOT_SAVED}${isDone ? "" : " Speichere noch einmal."}`;
  return `Die Szene wurde inzwischen geändert. ${NOT_SAVED}${isDone ? "" : " Prüfe sie und speichere noch einmal."}`;
}

/** Codes, mit denen der Server das Einblenden eines Widgets ablehnt. */
const showRefused = new Set(["chat_unavailable", "widget_empty", "channel_suspended"]);

/**
 * Der Server hat das Speichern einer Szene aus eigenem Grund abgelehnt. `name` ist das Element, das er meint,
 * `widgetKind` seine Art, wenn es ein Widget ist.
 */
export function saveRefusedText(error: ApiError, name: string | undefined, widgetKind?: string): string {
  const { code, data } = error;
  if (code === "not_found") {
    return "Speichern geht mit dieser Version von Alertwerk nicht. Dein Entwurf bleibt hier, bis du die Seite neu lädst.";
  }
  if (code === "body_too_large") return `Das sind zu viele Änderungen auf einmal. ${NOT_SAVED}`;
  if (code === "topfi_busy") return `${sceneErrorText(error)} ${NOT_SAVED}`;
  const isRuleFieldError = code === "validation_failed" && (data?.fields ?? []).some(({ field = "" }) => /^rules(?:\[|$)/u.test(field));
  if (data?.kind === "rule" || isRuleFieldError) {
    const reason = code === "rule_limit" ? "Die maximale Anzahl an Regeln ist erreicht."
      : code === "validation_failed" ? "Die Regelangaben sind ungültig." : sceneErrorText(error);
    return `Die Regel${name ? ` „${name}“` : ""} konnte nicht angelegt werden: ${reason} ${NOT_SAVED} Lege sie unter „Regeln“ an.`;
  }
  if (name === undefined) return sceneErrorText(error);
  if (data?.kind === "widget" && showRefused.has(code)) {
    // Einer fremden Seite kann nur die Adresse fehlen.
    const reason = code === "widget_empty" && widgetKind === "web_page" ? "Adresse fehlt." : widgetErrorText(error);
    return `„${name}“ lässt sich nicht einblenden: ${reason} ${NOT_SAVED}`;
  }
  const fields = data?.fields ?? [];
  if (data?.kind === "widget" && code === "validation_failed" && fields.some(({ field = "" }) => contentFieldOf(field) !== "")) {
    const named = fields.map(({ field = "", code: problem }) => ({ field: contentFieldOf(field), code: problem }));
    return `„${name}“: ${widgetErrorText(new ApiError(error.status, code, { fields: named }))} ${NOT_SAVED}`;
  }
  return `„${name}“: ${sceneErrorText(error)} ${NOT_SAVED}`;
}

/** Die ausstehende Regel ließ sich nicht speichern, weil Alert oder Regel in einem anderen Tab geändert wurden. */
export function sceneRuleConflictText(name: string | undefined, code: string): string {
  const alert = name ? `„${name}“` : "Der Alert";
  return code === "rule_alert_off"
    ? `${alert} ist in der Szene inzwischen ausgeschaltet. Nichts ist gespeichert. Schalte ihn ein und speichere noch einmal.`
    : `${alert} oder seine Regel wurde inzwischen geändert. Nichts ist gespeichert. Prüfe den Alert und speichere noch einmal.`;
}

/** Warum sich geänderter Inhalt nicht speichern lässt. Nie mit dem, was im Feld steht. */
export function contentBlockText({ name, field, code }: ContentBlock): string {
  const item = /^items\[(\d+)\]/u.exec(field);
  const label = item ? `Eintrag ${String(Number(item[1]) + 1)}` : contentFieldLabel(field.split(".")[0]!);
  return `„${name}“, ${label}: ${code === undefined
    ? "Dort steht noch etwas, das nicht hinzugefügt ist. Füge es hinzu oder leere das Feld." : widgetFieldText(field, code)}`;
}

/** Warum sich nicht speichern lässt, was nur im Entwurf an ist. */
export const showBlockText = ({ name, reason }: ShowBlock): string =>
  `„${name}“ ist eingeschaltet, lässt sich aber nicht zeigen: ${reason.replace(/\.$/u, "")}. Schalte es aus oder behebe das.`;

/** In der Rückfrage bei laufendem Stream; `undefined`, wenn kein geänderter Inhalt anderswo gilt. */
export const contentElsewhereText = (keys: readonly string[], scenes: Parameters<typeof sceneNamesText>[1] | undefined): string | undefined =>
  keys.length === 0 ? undefined : `Geänderter Inhalt gilt auch ${scenes ? sceneNamesText(keys, scenes) : "in anderen Szenen"}.`;

/* Die Statuszeile, wenn der Inhalt eines hinzugefügten Widgets entscheidet, ob es an ist. */
export const autoOnText = (name: string): string => `„${name}“ ist dann an.`;
export const autoOffText = (name: string, reason: string | null): string => `„${name}“ ist dann aus${reason === null ? "." : `: ${reason}`}`;

/** Rechts statt der Felder, solange „Widgets“ für dieses Widget Eingaben hält. */
export const HELD_IN_WIDGETS_TEXT = "Unter „Widgets“ stehen ungespeicherte Eingaben zu diesem Widget. Speichere oder verwirf sie dort.";

/* Die rechte Spalte, sobald etwas gewählt ist. */
export const REMOVE_LABEL = "Entfernen";
export const OPEN_ALERT_LABEL = "Im Alert-Editor bearbeiten";
/** Nur zu einer Art, die diese Fassung nicht einstellen kann. */
export const OPEN_WIDGET_LABEL = "Unter „Widgets“ einstellen";
export const UNKNOWN_KIND_TEXT = "Diese Art lässt sich hier nicht einstellen.";
/** Neben `HELD_IN_WIDGETS_TEXT`. */
export const GO_TO_WIDGETS_LABEL = "Zu „Widgets“";
export const GO_TO_ALERTS_LABEL = "Zu „Alerts“";
export const GO_TO_RULES_LABEL = "Zu „Regeln“";
export const OPEN_TOPFI_LABEL = "Topfi einstellen";
export const ONLY_HERE_TEXT = "Liegt nur in dieser Szene.";
export const NO_RULE_TEXT = "In keiner Regel.";
export const TOPFI_KIND_TEXT = "Widget";
export const GROUP_DRAG_TEXT = "Ziehen im Szenenbild verschiebt alle zusammen.";

/** Der Schalter des Gewählten, in Worten. */
export const switchText = (kind: "alert" | "widget", isOn: boolean): string => kind === "alert"
  ? `Spielt hier${isOn ? "" : " nicht"}` : `${isOn ? "An" : "Aus"} in dieser Szene`;

export const topfiLimitText = (lowestY: number | null): string => lowestY === null ? "Festes Widget, immer quadratisch."
  : `In dieser Szene reicht Topfi höchstens bis Y ${lowestY.toLocaleString("de", { maximumFractionDigits: 1 })}.`;

/** Wie viele der Gewählten an sind. `isUniform`: Dann sagen es schon die Knöpfe. */
export function groupStateText(on: number, total: number): { text: string; isUniform: boolean } {
  const off = total - on;
  return { text: off === 0 ? "alle an" : on === 0 ? "alle aus" : `${String(on)} an, ${String(off)} aus`, isUniform: on === 0 || off === 0 };
}

/* Das Fenster „Hinzufügen“. */
export const ADD_LABEL = "Hinzufügen";
export const EMPTY_SCENE_TEXT = "Hier liegt noch nichts. Mit „Hinzufügen“ holst du Widgets und Alerts in die Szene.";
export const ADD_FOOT_TEXT = "Neues ist sofort angelegt und bleibt in seiner Bibliothek. In der Szene gilt alles erst mit „Speichern“.";

export const addTitle = (scene: string): string => `Zu ${scene} hinzufügen`;

export const peekingText = "Du siehst den gespeicherten Stand.";
export const lockedText = "Gesperrt, bis die Szene neu geladen ist.";
export const notReadyText = "Noch nicht geladen.";
export const widgetFullText = `Liegt schon in ${String(WIDGET_PLACE_LIMIT)} Szenen, mehr gehen nicht.`;

/** „liegt in Gaming, IRL“ oder, ohne Szene, `nowhere`. */
export const whereText = (keys: readonly string[], scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "name">> | undefined,
  nowhere: string): string => keys.length === 0 ? nowhere : `liegt ${sceneNamesText(keys, scenes ?? [])}`;

export const topfiAwayText = (scene: string | undefined): string => `liegt in ${scene ?? "einer anderen Szene"} · zieht hierher um`;

export const moreHereText = (count: number, scene: string): string =>
  `${count === 1 ? "1 weiteres liegt" : `${String(count)} weitere liegen`} schon in ${scene}.`;

/** Statt der Treffer. */
export function addNoneText(filter: "all" | "widgets" | "alerts", query: string): string {
  if (query.trim() !== "") return "Nichts gefunden.";
  return filter === "all" ? "Alles liegt schon in dieser Szene." : `Jedes ${filter === "widgets" ? "Widget" : "Alert"} liegt schon in dieser Szene.`;
}

/** `kinds`: so viele Arten findet eine Suche rechts. */
export const addCountText = (count: number, kinds = 0): string => (count === 0 ? "Nichts gefunden" : `${String(count)} Treffer`)
  + (kinds > 0 ? `, ${String(kinds)} unter „Neu anlegen“` : "");

/* „Neu anlegen“. */
export const newKindTexts: Readonly<Record<WidgetKind, string>> = { text_image: "Text oder Bild an festem Platz",
  hot_words: "Die häufigsten Wörter im Chat", web_page: "Seite eines anderen Dienstes" };
export const ONCE_FETCH_TEXT = "Nur einmal, holt das vorhandene dazu";
export const ONCE_HERE_TEXT = "Nur einmal, liegt schon hier";
export const CREATING_TEXT = "Wird angelegt …";
export const CREATE_UNCLEAR_TEXT = "Ob das Widget angelegt wurde, ist unklar. Steht es unter „Vorhandenes“, hole es von dort dazu.";
export const COPY_UNCLEAR_TEXT = "Ob die Kopie angelegt wurde, ist unklar. Prüfe „Vorhandenes“, bevor du es erneut versuchst.";
export const COPY_REVISION_TEXT = "Das Original hat sich geändert. Die Widgets wurden neu geladen. Prüfe den Konflikt und starte die Kopie erneut.";
export const COPY_GONE_TEXT = "Das Original gibt es nicht mehr. Die Widgets wurden neu geladen.";
export const COPY_EXISTS_TEXT = "Eine Kopie mit diesem Namen gibt es schon. Suche sie unter „Vorhandenes“.";
export const COPY_CREATED_TEXT = (copy: string, source: string): string =>
  `Kopie „${copy}“ angelegt. „${source}“ bleibt, wie es ist. In der Szene gilt sie erst mit „Speichern“.`;
export const COPY_CREATED_ELSEWHERE_TEXT = (copy: string): string =>
  `„${copy}“ ist angelegt und steht unter „Widgets“. In die Szene kam sie nicht.`;
export const COPY_CONFLICT_BLOCKED_TEXT = "Entscheide erst den Konflikt am Inhalt, bevor du kopierst.";
export const COPY_INPUT_BLOCKED_TEXT = "Prüfe den Inhalt, bevor du kopierst.";
export const COPY_REMOVED_BLOCKED_TEXT = "Das Widget ist in dieser Szene zum Entfernen vorgemerkt.";
/** Dasselbe, wenn das Fenster nicht mehr offen ist. */
export const CREATE_UNCLEAR_AWAY_TEXT = "Ob das Widget angelegt wurde, ist unklar. Sieh unter „Widgets“ nach.";
export const createdText = (name: string): string => `„${name}“ angelegt. In der Szene gilt es erst mit „Speichern“.`;
export const createdElsewhereText = (name: string): string => `„${name}“ ist angelegt und steht unter „Widgets“. In die Szene kam es nicht.`;
export const createdLockedText = (name: string): string =>
  `„${name}“ ist angelegt, kam aber nicht in die Szene: Der Editor ist gerade gesperrt. Es steht unter „Widgets“.`;
export const CREATE_ALERT_UNCLEAR_TEXT = "Ob der Alert angelegt wurde, ist unklar. Steht er unter „Vorhandenes“, hole ihn von dort dazu.";
export const CREATE_ALERT_UNCLEAR_AWAY_TEXT = "Ob der Alert angelegt wurde, ist unklar. Sieh unter „Alerts“ nach.";
export const createdAlertText = (name: string, hasRule: boolean): string =>
  `„${name}“ angelegt. In der Szene gilt er erst mit „Speichern“.${hasRule ? " Die Regel entsteht dann mit." : ""}`;
export const createdAlertElsewhereText = (name: string): string => `„${name}“ ist angelegt und steht unter „Alerts“. In die Szene kam er nicht.`;
export const createdAlertLockedText = (name: string): string =>
  `„${name}“ ist angelegt, kam aber nicht in die Szene: Der Editor ist gerade gesperrt. Er steht unter „Alerts“.`;
export function sceneAlertLeaveText(alerts: readonly { name: string; hasRule: boolean }[]): string | undefined {
  if (alerts.length === 0) return undefined;
  return alerts.map(({ name, hasRule }) => hasRule
    ? `Speichern legt „${name}“ in die Szene und legt die Regel an. Verwerfen lässt ihn unter „Alerts“, ohne Auslöser.`
    : `Speichern legt „${name}“ in die Szene. Verwerfen lässt ihn unter „Alerts“, ohne Auslöser.`).join(" ");
}
export const NO_ALERT_NAME_TEXT = "Gib einen Namen ein.";
export const ALERT_NAME_LONG_TEXT = "Der Name darf höchstens 80 Zeichen lang sein.";
/** Nach „Verwerfen“: Neu Angelegtes bleibt. */
export function staysInLibraryText(names: readonly string[]): string {
  const quoted = names.map((name) => `„${name}“`);
  return quoted.length === 1 ? `${quoted[0]!} bleibt unter „Widgets“.`
    : `${quoted.slice(0, -1).join(", ")} und ${quoted.at(-1)!} bleiben unter „Widgets“.`;
}

/** Nach dem Verwerfen: Ein neuer Alert bleibt ohne seine ausstehende Regel in der Bibliothek. */
export function staysInAlertsText(names: readonly string[]): string {
  const quoted = names.map((name) => `„${name}“`);
  const listed = quoted.length === 1 ? quoted[0]! : `${quoted.slice(0, -1).join(", ")} und ${quoted.at(-1)!}`;
  return `${listed} ${quoted.length === 1 ? "bleibt" : "bleiben"} unter „Alerts“, ohne Auslöser.`;
}

/** Nach dem Verwerfen bleibt der Alert in der Szene, seine ausstehende Regel fällt weg. */
export function staysInSceneWithoutTriggerText(names: readonly string[]): string {
  const quoted = names.map((name) => `„${name}“`);
  const listed = quoted.length === 1 ? quoted[0]! : `${quoted.slice(0, -1).join(", ")} und ${quoted.at(-1)!}`;
  return `${listed} ${quoted.length === 1 ? "hat" : "haben"} noch keinen Auslöser.`;
}

/** Die Statuszeile nach dem Wählen. */
export const addedText = (target: "topfi" | "other", name: string): string =>
  target === "topfi" ? "Topfi zieht mit „Speichern“ hierher." : `„${name}“ kommt mit „Speichern“ dazu.`;
export const RULE_COMES_TEXT = "Regel kommt dazu";
export const RULE_RESTING_TEXT = "Der Auslöser entsteht erst, wenn der Alert hier an ist.";

/* Das Fenster „Alert testen“. */
export const TEST_LABEL = "Testen";
export const TEST_TITLE = "Alert testen";
export const TEST_IN_OBS_LABEL = "Auch in OBS abspielen";
export const TEST_PLAY_LABEL = "Abspielen";
export const TEST_STOP_LABEL = "Anhalten";
export const TEST_EMPTY_TEXT = "In dieser Szene liegt kein Alert.";
export const TEST_RUNS_OUT_TEXT = "In OBS läuft der Test zu Ende.";
export const TEST_LOADING_TEXT = "Medien und Regeln werden noch geladen.";
export const TEST_NO_MEDIA_TEXT = "Die Medien konnten nicht geladen werden. Lade die Seite neu.";
export const SOUND_BLOCKED_TEXT = "Der Browser hat den Ton blockiert.";
export const PLAY_AGAIN_LABEL = "Noch einmal";

/** Was „Abspielen“ tut. `scenes`: wo der Alert gespeichert an ist. */
export function testText({ inObs, scenes, isDirty }: { inObs: boolean; scenes: readonly string[]; isDirty: boolean }): string {
  if (!inObs) return "Spielt nur hier, nicht in OBS.";
  if (scenes.length === 0) return "In OBS spielt er nicht: Er ist in keiner gespeicherten Szene an.";
  return `Spielt hier und in OBS, dort in jeder Szene, in der er an ist. Zurzeit: ${scenes.join(", ")}${
    isDirty ? ", ohne deine ungespeicherten Änderungen" : ""}.`;
}

/** Über der Bühne, solange er spielt. */
export const playingText = (name: string, inObs: boolean): string => `${name} spielt ${inObs ? "hier und in OBS" : "nur hier, nicht in OBS"}.`;
export const playLoadingText = (name: string): string => `${name}: Stimme wird geladen …`;
export const playEndedText = (name: string): string => `${name} ist zu Ende.`;
export const playStoppedText = (name: string): string => `${name} angehalten.`;

/** Warum „Speichern“ im Dialog beim Verlassen gesperrt ist; `undefined`, wenn es geht. */
export function saveBlockedText({ isBusy, isBackgroundPending, isUndecided, block, unshowable }: {
  isBusy: boolean; isBackgroundPending: boolean; isUndecided: boolean;
  /** Inhalt eines Widgets, der so nicht gilt. */
  block: ContentBlock | null;
  /** Nur im Entwurf an und nicht zu zeigen. */
  unshowable: ShowBlock | null;
}): string | undefined {
  if (isBusy) return "Die Szene wird gerade gespeichert oder neu geladen.";
  if (isBackgroundPending) return "Der Hintergrund wird noch gespeichert.";
  if (isUndecided) return "Entscheide erst, was bei den nebenan geänderten Werten gilt.";
  return block ? contentBlockText(block) : unshowable ? showBlockText(unshowable) : undefined;
}
