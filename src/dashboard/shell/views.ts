// Die acht Orte der Leiste und ihre Ansichten. Die Ids der Ansichten sind die alten Bereichsnamen.
export const places = [
  { id: "live", label: "Live", views: [
    { id: "desk", label: "Pult", hash: "#live" }, { id: "event-log", label: "Ereignisse", hash: "#live/ereignisse" }
  ] },
  { id: "rules", label: "Regeln", views: [{ id: "rules", label: "Regeln", hash: "#regeln" }] },
  { id: "alerts", label: "Alerts", views: [{ id: "alerts", label: "Alerts", hash: "#alerts" }] },
  { id: "widgets", label: "Widgets", views: [{ id: "widgets", label: "Widgets", hash: "#widgets" }] },
  { id: "scenes", label: "Szenen", views: [{ id: "scene", label: "Szenen", hash: "#szenen" }] },
  { id: "material", label: "Material", views: [
    { id: "media", label: "Medien", hash: "#material/medien" }, { id: "counters", label: "Zähler", hash: "#material/zaehler" },
    { id: "lists", label: "Listen", hash: "#material/listen" }, { id: "voice", label: "Stimme", hash: "#material/stimme" }
  ] },
  { id: "channel", label: "Kanal", views: [
    { id: "connection", label: "Verbindung", hash: "#kanal/verbindung" }, { id: "topfi", label: "Topfi", hash: "#kanal/topfi" },
    { id: "team", label: "Team", hash: "#kanal/team" }
  ] },
  { id: "changes", label: "Änderungen", views: [
    { id: "changes", label: "Alle", hash: "#changes" }, { id: "trash", label: "Papierkorb", hash: "#changes/papierkorb" }
  ] }
] as const;

export type Place = typeof places[number];
export type ViewId = Place["views"][number]["id"];

/** Eine Ansicht und, wo es das gibt, ein Stück davon: bei `scene` der Schlüssel der Szene, ohne ihn die Liste. */
export interface ViewAddress { view: ViewId; detail: string | null }

export const startView: ViewId = "desk";

/** Ansichten, deren Adresse ein Stück dahinter tragen kann. */
const viewsWithDetail: readonly ViewId[] = ["scene"];
/** Frühere Adressen, die in Lesezeichen und im Verlauf stehen. */
const formerHashes: Readonly<Record<string, ViewId>> = { "#alerts/szene": "scene" };

export function placeOf(view: string): Place {
  return places.find((place) => place.views.some((item) => item.id === view)) ?? places[1];
}

export function hashOf(view: string, detail: string | null = null): string {
  const { hash } = placeOf(view).views.find((item) => item.id === view)!;
  return detail === null ? hash : `${hash}/${encodeURIComponent(detail)}`;
}

export const isSameAddress = (a: ViewAddress, b: ViewAddress): boolean => a.view === b.view && a.detail === b.detail;

/** `#material` führt zur ersten Ansicht des Orts, alles Unbekannte zur Startansicht. */
export function addressFromHash(hash: string): ViewAddress {
  for (const place of places) {
    const view = place.views.find((item) => item.hash === hash);
    if (view) return { view: view.id, detail: null };
  }
  if (Object.hasOwn(formerHashes, hash)) return { view: formerHashes[hash]!, detail: null };
  for (const view of viewsWithDetail) {
    const start = `${hashOf(view)}/`;
    if (hash.startsWith(start)) return { view, detail: decode(hash.slice(start.length)) || null };
  }
  const place = places.find((item) => hash === `#${item.views[0].hash.slice(1).split("/")[0]!}`);
  return { view: place?.views[0].id ?? startView, detail: null };
}

export const viewFromHash = (hash: string): ViewId => addressFromHash(hash).view;

/** Eine von Hand eingetippte Adresse muss keine gültige Kodierung haben. */
function decode(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}
