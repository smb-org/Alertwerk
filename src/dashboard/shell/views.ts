// Die sieben Orte der Leiste und ihre Ansichten. Die Ids der Ansichten sind die alten Bereichsnamen.
export const places = [
  { id: "live", label: "Live", views: [
    { id: "desk", label: "Pult", hash: "#live" }, { id: "event-log", label: "Ereignisse", hash: "#live/ereignisse" }
  ] },
  { id: "rules", label: "Regeln", views: [{ id: "rules", label: "Regeln", hash: "#regeln" }] },
  { id: "alerts", label: "Alerts", views: [
    { id: "alerts", label: "Galerie", hash: "#alerts" }, { id: "scene", label: "Szene", hash: "#alerts/szene" }
  ] },
  { id: "widgets", label: "Widgets", views: [{ id: "widgets", label: "Widgets", hash: "#widgets" }] },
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

export const startView: ViewId = "desk";

export function placeOf(view: string): Place {
  return places.find((place) => place.views.some((item) => item.id === view)) ?? places[1];
}

export function hashOf(view: string): string {
  return placeOf(view).views.find((item) => item.id === view)!.hash;
}

/** `#material` führt zur ersten Ansicht des Orts, alles Unbekannte zur Startansicht. */
export function viewFromHash(hash: string): ViewId {
  for (const place of places) {
    const view = place.views.find((item) => item.hash === hash);
    if (view) return view.id;
  }
  const place = places.find((item) => hash === `#${item.views[0].hash.slice(1).split("/")[0]!}`);
  return place?.views[0].id ?? startView;
}
