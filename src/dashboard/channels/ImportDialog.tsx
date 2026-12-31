import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { ApiError, request } from "../data/api";
import { channelError } from "../sections/channel-errors";
import { useLiveSince } from "../shell/LiveBlock";
import { LIVE_MAX_AGE_MS } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { exportConfig } from "./export-config";
import { liveLabel } from "./live-label";

interface Missing { missing_media?: Array<{ name?: string | null; id: number }>; missing_webhook_targets?: Array<{ name?: string | null; id: string }> }
interface Skipped { widgets: Array<{ name: string }>; places: Array<{ kind: "alert" | "widget"; name: string }> }
interface Imported extends Missing { skipped?: Skipped; imported: { rules: number; alerts: number; lists: number; counters: number } }
interface ExportFile { content: Record<string, unknown>; counts: string }

const count = (value: unknown) => Array.isArray(value) ? value.length : 0;
/** Ein Export nennt immer auch die erste Szene, oft ist sie die einzige. */
const scenesText = (scenes: number) => `${String(scenes)} ${scenes === 1 ? "Szene" : "Szenen"}`;

function missingText(missing: Missing): string {
  const media = (missing.missing_media ?? []).map((item) => item.name ?? `Medium ${String(item.id)}`);
  const targets = (missing.missing_webhook_targets ?? []).map((item) => item.name ?? item.id);
  return [media.length ? `Medien: ${media.join(", ")}` : "", targets.length ? `Webhook-Ziele: ${targets.join(", ")}` : ""]
    .filter(Boolean).join(" · ");
}

/** Was der Import ohne Rückfrage weglässt, jeder Name nur einmal. */
function skippedText({ widgets, places }: Skipped = { widgets: [], places: [] }): string {
  const placed = new Set(places.map(({ kind, name }) => `${kind === "alert" ? "Alert" : "Widget"} „${name}“`));
  return [widgets.length ? `Widgets unbekannter Art: ${widgets.map(({ name }) => name || "ohne Namen").join(", ")}` : "",
    placed.size ? `Plätze in unbekannten Szenen: ${[...placed].join(", ")}` : ""].filter(Boolean).join(" · ");
}

/** Der Pfad eines ungültigen Eintrags; eine Szene steht mit ihrem Namen da, denn in der Datei heißt sie anders. */
function fieldLabel(field: string, content: Record<string, unknown>): string {
  const [match, index] = /^overlays(?:\[(\d+)\])?/u.exec(field) ?? [];
  if (match === undefined) return field.replace(/\.overlay$/u, "");
  if (index === undefined) return "Szenen";
  const scene = Array.isArray(content.overlays) ? content.overlays[Number(index)] as { name?: unknown } | null : null;
  return typeof scene?.name === "string" && scene.name.trim() ? `Szene „${scene.name.trim()}“` : `Szene ${String(Number(index) + 1)}`;
}

/** `?allow_missing=1` samt dem, was die Rückfrage genannt hat: Fehlt inzwischen mehr, fragt der Server erneut. */
function confirmedQuery(missing: Missing): string {
  const ids = (items: Array<{ id: number | string }> | undefined) =>
    encodeURIComponent((items ?? []).map((item) => item.id).join(","));
  return `?allow_missing=1&missing_media=${ids(missing.missing_media)}&missing_webhooks=${ids(missing.missing_webhook_targets)}`;
}

export function ImportDialog({ channelId, login, name, active, liveSince, onClose }: {
  channelId: string; login: string; name: string; active: boolean; liveSince: number | null; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<ExportFile | null>(null);
  const [problem, setProblem] = useState("");
  const [missing, setMissing] = useState<Missing | null>(null);
  const [busy, setBusy] = useState(false);
  /** Nur das Ergebnis der letzten Auswahl zählt: Eine große Datei kann nach der nächsten fertig werden. */
  const choice = useRef(0);
  const live = useLiveSince(channelId, active);
  const since = active ? live.since ?? liveSince : null;
  // Ein altes „nicht live“ sagt nichts mehr, etwa nach einer Pause im Hintergrund. Der Wecker zeichnet dann neu.
  const { dataUpdatedAt } = live.status;
  const [expired, setExpired] = useState<number | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(dataUpdatedAt), Math.max(0, dataUpdatedAt + LIVE_MAX_AGE_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [dataUpdatedAt]);
  const unknown = active && since === null && (live.failed || live.status.isPending || expired === dataUpdatedAt);

  useEffect(() => {
    const element = dialog.current!;
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
  }, []);

  /** Über `close()` gibt der Browser den Fokus an den Auslöser zurück. */
  function close(): void {
    if (typeof dialog.current?.close === "function") dialog.current.close();
    else onClose();
  }

  async function choose(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    setFile(null); setMissing(null); setProblem("");
    const turn = ++choice.current;
    const chosen = event.currentTarget.files?.[0];
    if (!chosen) return;
    try {
      const content = JSON.parse(await chosen.text()) as Record<string, unknown>;
      if (turn !== choice.current) return;
      setFile({ content, counts: `${String(count(content.rules))} Regeln, ${String(count(content.alerts))} Alerts, ` +
        `${String(count(content.lists))} Listen, ${String(count(content.counters))} Zähler, ` +
        `${String(count(content.widgets))} Widgets` + (content.overlays === undefined ? "" : `, ${scenesText(count(content.overlays))}`) });
    } catch { if (turn === choice.current) setProblem("Die Datei ist kein Alertwerk-Export."); }
  }

  async function run(): Promise<void> {
    if (!file) return;
    setBusy(true); setProblem("");
    try {
      const result = await request<Imported>(
        `/admin/c/${encodeURIComponent(channelId)}/import${missing ? confirmedQuery(missing) : ""}`,
        { method: "POST", body: file.content });
      const left = [missingText(result), skippedText(result.skipped)].filter(Boolean).join(" · ");
      toast(`Konfiguration in ${name} importiert. Der ersetzte Stand steht im Änderungsverlauf.` +
        (left ? ` Weggelassen: ${left}.` : ""));
      close();
    } catch (error) {
      if (error instanceof ApiError && error.code === "missing_references") {
        setMissing(error.data as Missing);
      } else if (error instanceof ApiError && error.code === "validation_failed") {
        const fields = error.data?.fields ?? [];
        const labels = [...new Set(fields.map(({ field = "" }) => fieldLabel(field, file.content)))].slice(0, 3).join(", ");
        const isNameTaken = fields.some(({ field = "", code }) => code === "duplicate" && /^overlays\[\d+\]\.name$/u.test(field));
        setProblem(`Die Datei enthält ungültige Einträge (${labels}). ` +
          `${isNameTaken ? "Zwei Szenen können nicht gleich heißen. " : ""}Nichts wurde geändert.`);
      } else setProblem(channelError(error));
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="ch-dialog" aria-labelledby="ch-import-title" onClose={onClose}
    onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <h2 id="ch-import-title">Konfiguration in {name} importieren</h2>
    <p><strong>Ersetzt:</strong> alle Regeln, Alerts, Listen, Zähler, Widgets und die Einstellungen (Grenzen,
      Zeitzone, Follow-Welle, Szene, Sperrbegriffe, Stimme).</p>
    {/* Fest statt nach dem Inhalt der Datei: So fehlt der Hinweis nie. */}
    <p>Adressen fremder Seiten gehen dabei verloren. Sie stehen weder in der Datei noch im Änderungsverlauf. Trage sie
      danach neu ein.</p>
    <p><strong>Bleibt:</strong> Medien, Zugangsdaten, Team, Links der Szenen, Ereignisse und Szenen, die nicht
      in der Datei stehen. Weitere Szenen werden nach dem Namen zugeordnet: Eine umbenannte wird neu angelegt und bekommt
      einen neuen Link. Nimmst du den Import zurück, bleiben neu angelegte Szenen stehen.</p>
    <p>Der ersetzte Stand wird im Änderungsverlauf gesichert. Ungespeicherte Änderungen in offenen Fenstern dieses
      Kanals lassen sich danach nicht mehr speichern.</p>
    {/* Die Zeile bleibt stehen, damit der Dialog nicht springt, wenn sich der Status ändert. */}
    {active && <p className="live-hint ch-import-live" {...(since !== null || unknown ? { "data-live-hint": "" } : {})}>
      {since !== null ? `${name} ist seit ${liveLabel(since)} live. Der Import wirkt sofort im Stream.`
        : unknown ? `Ob ${name} live ist, ist unbekannt. Läuft der Stream, wirkt der Import sofort dort.` : ""}</p>}
    <label>Export-Datei<input type="file" accept="application/json,.json" onChange={(event) => { void choose(event); }}
      disabled={busy} data-import-file /></label>
    <p className="ch-dialog-status" role="status" aria-live="polite" data-kind={problem || missing ? "error" : "ok"}>
      {problem || (missing ? `In diesem Kanal fehlt: ${missingText(missing)}. Beim Import trotzdem entfallen Ton und ` +
        "Ebenen mit diesen Medien, diese Bilder in Widgets und diese Webhook-Aktionen. Ein Widget-Eintrag ohne Text entfällt ganz." : file ? `In der Datei: ${file.counts}.` : "")}</p>
    <div className="ch-dialog-actions">
      <button type="button" className="ch-link" disabled={busy}
        onClick={() => { void exportConfig(channelId, login).catch((error: unknown) => setProblem(channelError(error))); }}>
        Jetzigen Stand exportieren</button>
      <button type="button" className="ch-button" disabled={busy} onClick={close}>Abbrechen</button>
      <button type="button" className="ch-primary" disabled={!file || busy} data-import-run
        onClick={() => { void run(); }}>
        {busy ? "Wird importiert …" : missing ? "Trotzdem importieren" : "Importieren"}</button>
    </div>
  </dialog>;
}
