import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, historyError, request } from "../data/api";
import { keys } from "../data/keys";
import { eventLabels } from "../labels";
import { getDraftSnapshot } from "../shell/drafts";
import type { EditorAlert } from "./preview";
import { useLiveHint } from "../shell/live-ask";

interface UsingRule {
  id: number;
  record_id: string;
  revision: number;
  event_type: string;
  name: string;
  enabled: boolean;
  topfi_fallback: boolean;
  position?: number;
  is_fallback?: boolean;
}

interface Usage {
  alert: { id: number; revision: number; record_id: string };
  rules: UsingRule[];
  events: Array<{ seq: number; status: string }>;
}

export interface AlertDeleteBody {
  expected_revision: number;
  expected_record_id: string;
  rules?: Array<{ id: number; expected_revision: number; expected_record_id: string; replacement_alert_id: number | null;
    replacement_expected_record_id?: string }>;
}

/** Löschen eines Alerts: zeigt jede Regel, die ihn verwendet, und stellt sie im selben Schritt um. */
export function AlertDeleteDialog({ channelId, alert, alerts, onDelete, onClose }: {
  channelId: string;
  alert: EditorAlert;
  alerts: readonly EditorAlert[];
  onDelete: (body: AlertDeleteBody) => Promise<void>;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [note, setNote] = useState("");
  const [forAll, setForAll] = useState("");
  const [perRule, setPerRule] = useState<Record<number, string>>({});
  const streamHint = useLiveHint(channelId, "delete");
  const [ruleDraftOpen] = useState(() => getDraftSnapshot().get("rules")?.dirty === true);
  const others = alerts.filter((item) => item.id !== alert.id);

  const fetchUsage = useCallback(() => request<Usage>(`/api/c/${encodeURIComponent(channelId)}/alerts/${String(alert.id)}/usage`),
    [alert.id, channelId]);
  // Numbers are handed out again, so the answer may describe another alert than the one named in the title.
  const accept = useCallback((next: Usage, message = ""): void => {
    const replaced = next.alert.record_id !== alert.record_id;
    const changed = next.alert.revision !== alert.revision;
    if (replaced || changed) void queryClient.invalidateQueries({ queryKey: keys.alerts(channelId) });
    setUsage(replaced ? null : next);
    setNote(replaced ? "Dieser Alert wurde inzwischen ersetzt. Wähle ihn in der Galerie neu aus."
      : message || (changed ? "Der Alert wurde inzwischen geändert. Bestätige nur, wenn er trotzdem weg soll." : ""));
  }, [alert.record_id, alert.revision, channelId, queryClient]);
  const load = useCallback((message = ""): void => {
    setLoading(true);
    setNote(message);
    void fetchUsage().then((next) => accept(next, message), () => {
      setUsage(null);
      setNote("Die Verwendung konnte nicht geladen werden.");
    }).finally(() => setLoading(false));
  }, [accept, fetchUsage]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = dialog?.ownerDocument.activeElement as HTMLElement | null | undefined;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    let current = true;
    void fetchUsage().then((next) => { if (current) accept(next); },
      () => { if (current) setNote("Die Verwendung konnte nicht geladen werden."); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
    // Once per alert: `accept` changes with every saved revision of the gallery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchUsage]);

  const rules = usage?.rules ?? [];
  const busy = (usage?.events.length ?? 0) > 0;
  // Gewählt wird nach record_id. Eine verschwundene Wahl sperrt das Löschen, bis neu gewählt ist.
  const known = (value: string): string => others.some((item) => item.record_id === value) ? value : "";
  const gone = (value = ""): boolean => value !== "" && value !== "none" && !known(value);
  const goneOption = (value = ""): React.ReactNode => gone(value) &&
    <option value={value} disabled>nicht mehr vorhanden</option>;
  const replacementFor = (rule: UsingRule): EditorAlert | null => {
    const own = perRule[rule.id];
    const value = own === "none" && !rule.topfi_fallback ? "" : known(own ?? "") || known(forAll);
    return others.find((item) => item.record_id === value) ?? null;
  };
  const missing = rules.length > 0 && (gone(forAll) ||
    rules.some((rule) => gone(perRule[rule.id]) || (rule.topfi_fallback && replacementFor(rule) === null)));

  async function confirmDelete(): Promise<void> {
    if (!usage || deleting) return;
    setDeleting(true);
    setNote("");
    try {
      await onDelete({ expected_revision: usage.alert.revision, expected_record_id: usage.alert.record_id,
        ...(rules.length > 0 ? { rules: rules.map((rule) => {
          const replacement = replacementFor(rule);
          return { id: rule.id, expected_revision: rule.revision, expected_record_id: rule.record_id,
            replacement_alert_id: replacement?.id ?? null,
            ...(replacement ? { replacement_expected_record_id: replacement.record_id } : {}) };
        }) } : {}) });
    } catch (error) {
      explain(error);
    } finally { setDeleting(false); }
  }

  function explain(error: unknown): void {
    const code = error instanceof ApiError ? error.code : "";
    const reload = (queryKey: readonly unknown[]): void => { void queryClient.invalidateQueries({ queryKey }); };
    if (code === "usage_changed" && error instanceof ApiError && Array.isArray(error.data?.rules)) {
      setUsage((current) => current && { ...current, rules: error.data!.rules as UsingRule[] });
      setNote("Die Regeln haben sich inzwischen geändert. Prüfe die neue Liste und bestätige erneut.");
      reload(keys.rules(channelId));
    } else if (code === "in_use") {
      load("Der Alert wird gerade wieder verwendet. Prüfe die Lage und bestätige erneut.");
    } else if (code === "revision_conflict" || code === "record_identity_conflict") {
      reload(keys.alerts(channelId));
      load("Der Alert wurde inzwischen geändert. Bestätige erneut, wenn er trotzdem weg soll.");
    } else if (code === "replacement_not_found") {
      // Die Wahl bleibt stehen; die neue Galerie zeigt sie als „nicht mehr vorhanden“.
      reload(keys.alerts(channelId));
      load("Der gewählte Ersatz-Alert existiert nicht mehr. Wähle neu.");
    } else if (code === "alert_not_found") {
      reload(keys.alerts(channelId));
      setUsage(null);
      setNote("Dieser Alert ist schon gelöscht.");
    } else if (code === "delete_locked") {
      setNote("Löschen ist gerade gesperrt. Es wurde nichts geändert.");
    } else if (code === "validation_failed") {
      setNote("So lässt sich eine der Regeln nicht speichern. Wähle dort einen anderen Alert. Es wurde nichts geändert.");
    } else setNote(historyError(error) ?? "Alert konnte nicht gelöscht werden. Es wurde nichts geändert.");
  }

  const ruleCount = usage ? rules.length : alert.used_by?.length ?? 0;
  const options = others.map((item) => <option key={item.record_id} value={item.record_id}>{item.name}</option>);
  return <dialog ref={dialogRef} className="alert-delete" aria-labelledby="alert-delete-title" data-alert-delete-dialog
    style={ruleCount > 0 ? { height: `min(640px, calc(100dvh - 32px), ${String((streamHint ? 370 : 318) + ruleCount * 53)}px)` } : undefined}
    onCancel={(event) => { event.preventDefault(); if (!deleting) onClose(); }}>
    <header><h2 id="alert-delete-title" title={alert.name}>„{alert.name}“ löschen</h2>
      <p data-alert-delete-summary>{ruleCount === 1 ? "1 Regel nutzt ihn. " : ruleCount > 1 ? `${String(ruleCount)} Regeln nutzen ihn. ` : ""}
        Der Alert ist danach 90 Tage unter „Änderungen“ zurückholbar, seine Medien bleiben erhalten.</p>
      {streamHint && <p className="live-hint" data-live-hint>{streamHint}</p>}</header>
    <div className="alert-delete-body">
      {!usage ? <p className="muted">{loading ? "Verwendung wird geprüft …" : ""}</p>
        : rules.length === 0 ? <p>Keine Regel nutzt diesen Alert.</p>
          : <>
            <label className="alert-delete-all">{rules.length === 1 ? "In der Regel stattdessen" : `In allen ${String(rules.length)} Regeln stattdessen`}
              <select value={forAll} onChange={(event) => { setForAll(event.currentTarget.value); setPerRule({}); }}>
                <option value="">Nichts abspielen</option>{goneOption(forAll)}{options}
              </select></label>
            <ul>{rules.map((rule) => {
              const rank = rule.is_fallback || !rule.position ? "" : `, Regel ${String(rule.position)}`;
              const label = `${eventLabels[rule.event_type] ?? "Weiteres Ereignis"}${rank}: ${
                rule.is_fallback ? "Sonst" : rule.name || "Sonst"}`;
              const own = perRule[rule.id] === "none" && rule.topfi_fallback ? "" : perRule[rule.id] ?? "";
              return <li key={rule.id} data-alert-delete-rule={rule.id}>
                <span className="alert-delete-rule">{label}{!rule.enabled && <em> ausgeschaltet</em>}</span>
                <select aria-label={label} value={own} onChange={(event) => {
                  const value = event.currentTarget.value;
                  setPerRule((current) => ({ ...current, [rule.id]: value }));
                }}>
                  <option value="">{rule.topfi_fallback && !known(forAll) ? "Alert wählen …" : "Wie oben"}</option>
                  {!rule.topfi_fallback && <option value="none">Nichts abspielen</option>}
                  {goneOption(own)}{options}
                </select>
                {rule.topfi_fallback && <span className="alert-delete-reason">{others.length > 0
                  ? "Topfi spricht hier und braucht einen Ersatz-Alert."
                  : "Topfi spricht hier und braucht einen Ersatz-Alert. Lege erst einen anderen Alert an oder stelle die Regel um."}</span>}
              </li>;
            })}</ul>
          </>}
      {ruleDraftOpen && rules.length > 0 && <p className="muted">Im Regel-Editor liegen ungespeicherte Änderungen. Sie bleiben dort stehen; vor dem Speichern musst du die Regel neu laden, falls sie hier umgestellt wird.</p>}
    </div>
    <p className="alert-delete-note" role="alert">{note || (busy ? "Dieser Alert wartet oder läuft gerade. Löschen geht erst danach." : "")}</p>
    <footer>
      <button type="button" disabled={deleting} onClick={onClose}>Abbrechen</button>
      {busy || (!usage && !loading)
        ? <button type="button" className="btn-primary" disabled={loading} onClick={() => load()}>Erneut prüfen</button>
        : <button type="button" className="danger" data-alert-delete-confirm disabled={!usage || loading || deleting || missing}
          onClick={() => { void confirmDelete(); }}>Löschen</button>}
    </footer>
  </dialog>;
}
