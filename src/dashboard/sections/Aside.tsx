import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type SyntheticEvent } from "react";
import { EVENT_TYPES } from "../../shared/types";
import { displayError, request } from "../data/api";
import { eventLabels } from "../labels";
import { useWrite } from "../data/writes";
import { toast } from "../shell/toast";
import { useSavedSceneSize } from "../data/scene-size";
import { useConnectionLinks, useConnectionStatus } from "./connection-data";
import { AlertPreview } from "./AlertPreview";

const genericTestTypes = EVENT_TYPES.filter((type) => type !== "stream.online" && type !== "stream.offline");

/**
 * Bis zu dieser Breite ist die Spalte eingeklappt. Dieselbe Abfrage steht in `legacy.css`. Die breite
 * Lage ist ihre Verneinung, damit auch gebrochene Breiten (Browserzoom) zwischen 1279 und 1280 px
 * eindeutig sind.
 */
const NARROW = "(max-width: 1279px)";
const CONTROLS = "a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)";

type MountRef = (element: HTMLDivElement | null) => void;
type AsideSection = "rules" | "topfi" | "voice" | "connection";

/** Aufklappzeile unter 1280 px und ob sie dort zu Beginn offen ist. */
const columns: Record<AsideSection, { summary: string; open: boolean }> = {
  rules: { summary: "Vorschau und Test", open: false },
  topfi: { summary: "Vorschau, Verbindung und letzte Delegation", open: false },
  voice: { summary: "Vorhören", open: true },
  connection: { summary: "OBS-Hilfe, Test und Status", open: false }
};

/**
 * Rahmen der Seitenspalte. Bereiche füllen ihren Platz per Portal, `on…Mount` reicht das Element dafür
 * hinaus. Topfi und Stimme haben nur dann eine Spalte, wenn jemand ihren Platz abnimmt.
 */
export function Aside({ channelId, activeSection, rulePreviewCaption, onRuleTestMount, onTopfiMount, onVoiceMount }: {
  channelId: string; activeSection: string; rulePreviewCaption?: string | null;
  onRuleTestMount?: MountRef; onTopfiMount?: MountRef; onVoiceMount?: MountRef;
}) {
  const filled = activeSection === "topfi" ? onTopfiMount !== undefined
    : activeSection === "voice" ? onVoiceMount !== undefined : Object.hasOwn(columns, activeSection);
  const section = filled ? activeSection as AsideSection : null;
  const { detailsRef, contentRef, summaryProps, onToggle } = useColumnState(section);
  const [eventType, setEventType] = useState<string>(genericTestTypes[0] ?? "alertwerk.test");
  const testWrite = useWrite<{ event_type: string }, unknown>({
    channelId,
    resource: "test",
    fn: ({ event_type }) => fetchTest(channelId, event_type),
    onSaved: () => toast("Test gesendet.")
  });

  async function sendGenericTest(): Promise<void> {
    try {
      await testWrite.run({ event_type: eventType });
    } catch (error) {
      toast(`Test konnte nicht gesendet werden: ${displayError(error)}`, "error");
    }
  }

  return <aside className="section-aside" data-settings-aside hidden={section === null}>
    <details ref={detailsRef} onToggle={onToggle}>
      <summary {...summaryProps}>{section && columns[section].summary}</summary>
      <div className="aside-content" ref={contentRef} tabIndex={-1}>
        <section className="card aside-card" hidden={section !== "rules"}>
          <h2>Vorschau</h2>
          <AlertPreview channelId={channelId} caption={section === "rules" ? rulePreviewCaption : null} />
        </section>
        <section className="card aside-card" data-rule-test hidden={section !== "rules"}>
          <h2>Testen</h2>
          <div className="contents" data-rule-test-mount ref={onRuleTestMount} />
        </section>
        <div className="contents" data-aside-slot="topfi" hidden={section !== "topfi"} ref={onTopfiMount} />
        <div className="contents" data-aside-slot="voice" hidden={section !== "voice"} ref={onVoiceMount} />
        {section === "connection" && <ObsHelp channelId={channelId} />}
        <section className="card aside-card" data-generic-test hidden={section !== "connection"}>
          <h2>Testen</h2>
          <label>Ereignis<select data-test-type value={eventType} onChange={(event) => setEventType(event.currentTarget.value)}>
            {genericTestTypes.map((type) => <option value={type} key={type}>{eventLabels[type] ?? "Ereignis"}</option>)}
          </select></label>
          <button type="button" className="btn-primary" data-test-send disabled={testWrite.isPending}
            onClick={() => { void sendGenericTest(); }}>{testWrite.isPending ? "Wird gesendet …" : "Test senden"}</button>
        </section>
        {section === "connection" && <StatusCard channelId={channelId} />}
      </div>
    </details>
  </aside>;
}

/**
 * Ab 1280 px ist die Spalte immer offen. Darunter gilt je Bereich, was der Nutzer zuletzt gewählt hat.
 * Umgeschaltet wird nur beim Überschreiten der Grenze, nicht bei jedem `resize`: Auf dem Handy löst
 * schon die Bildschirmtastatur eines aus.
 */
function useColumnState(section: AsideSection | null) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(() => !window.matchMedia(NARROW).matches);
  const [chosen, setChosen] = useState<Partial<Record<AsideSection, boolean>>>({});
  const open = wide || section !== null && (chosen[section] ?? columns[section].open);
  const shownOpen = useRef(false);
  const summaryFocused = useRef(false);
  const focusBefore = useRef<"summary" | "content" | null>(null);

  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const change = () => {
      const focused = document.activeElement;
      focusBefore.current = contentRef.current?.contains(focused) ? "content"
        : summaryFocused.current || summaryRef.current?.contains(focused) ? "summary" : null;
      summaryFocused.current = false;
      setWide(!query.matches);
    };
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);

  // `toggle` feuert auch, wenn der Code `open` setzt. Der Wert steht deshalb vorher in `shownOpen`,
  // nur eine Abweichung davon kommt vom Nutzer.
  useLayoutEffect(() => {
    shownOpen.current = open;
    if (detailsRef.current) detailsRef.current.open = open;
  }, [open]);

  // Die Aufklappzeile verschwindet ab 1280 px, der Inhalt beim Zuklappen: Der Fokus wandert dann mit.
  useLayoutEffect(() => {
    const from = focusBefore.current;
    focusBefore.current = null;
    if (from === "summary" && wide) {
      const content = contentRef.current;
      const control = [...content?.querySelectorAll<HTMLElement>(CONTROLS) ?? []].find((item) => !item.closest("[hidden]"));
      (control ?? content)?.focus();
    } else if (from === "content" && !open) summaryRef.current?.focus();
  }, [wide, open]);

  // Chromium nimmt der Aufklappzeile den Fokus teils schon, bevor `change` kommt. So ein Verlust zählt
  // nicht als Weggehen: Die Grenze ist dann überschritten, `wide` aber noch alt.
  function onSummaryBlur(event: FocusEvent): void {
    if (event.relatedTarget !== null || !window.matchMedia(NARROW).matches === wide) summaryFocused.current = false;
  }

  function onToggle(event: SyntheticEvent<HTMLDetailsElement>): void {
    const next = event.currentTarget.open;
    if (next === shownOpen.current || section === null) return;
    shownOpen.current = next;
    setChosen((current) => ({ ...current, [section]: next }));
  }

  const summaryProps = { ref: summaryRef, onFocus: () => { summaryFocused.current = true; }, onBlur: onSummaryBlur };
  return { detailsRef, contentRef, summaryProps, onToggle };
}

/** Die URL steht nicht hier, sondern im Feld auf der Seite. Der Feldname führt dorthin. */
function ObsHelp({ channelId }: { channelId: string }) {
  const size = useSavedSceneSize(channelId);
  const links = useConnectionLinks(channelId);
  const hasUrl = typeof links.data?.links?.overlay === "string";
  const failed = links.isError && !hasUrl;
  const settled = !links.isPending && !failed;
  const field = "Overlay-Browserquelle";
  return <section className="card aside-card" data-obs-help>
    <h2>OBS einrichten</h2>
    <ol className="obs-steps">
      <li>In OBS unter Quellen eine Browserquelle hinzufügen.</li>
      <li>{failed ? "Die URL konnte nicht geladen werden." : settled && !hasUrl ? "Die URL erscheint hier nach der Freischaltung." : <>
        Die URL aus dem Feld <span className="no-break">„{hasUrl ? <button type="button" className="aside-link aside-link-button" data-obs-url-link
          onClick={() => document.querySelector<HTMLElement>("[data-copy-connection-overlay-url]")?.focus()}>{field}</button>
          : field}“</span> auf dieser Seite einfügen.</>}</li>
      <li>{size ? `Breite ${String(size.w)} und Höhe ${String(size.h)} eintragen.` : "Die Größe steht in der Szene."}</li>
    </ol>
  </section>;
}

function StatusCard({ channelId }: { channelId: string }) {
  const status = useConnectionStatus(channelId);
  const queueSize = status.data?.queue_size;
  const lastAlert = status.data?.last_alert;
  let lastAlertText = "—";
  if (typeof lastAlert === "string") lastAlertText = lastAlert;
  else if (lastAlert && Number.isSafeInteger(lastAlert.at) && typeof lastAlert.type === "string") {
    const label = eventLabels[lastAlert.type] ?? "Weiteres Ereignis";
    const time = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(new Date(lastAlert.at!));
    lastAlertText = `${label} · ${time}`;
  }

  return <section className="card aside-card">
    <h2>Status</h2>
    <div className="status-list">
      <div className="status-line"><span>Warteschlange</span>
        <span className="mono" data-aside-queue>{Number.isFinite(queueSize) ? queueSize : "—"}</span>
      </div>
      <div className="status-line"><span>Letzter Alert</span>
        <span className="mono" data-aside-last-alert>{lastAlertText}</span>
      </div>
    </div>
  </section>;
}

async function fetchTest(channelId: string, eventType: string): Promise<unknown> {
  return request(`/api/c/${encodeURIComponent(channelId)}/test`, { method: "POST", body: { event_type: eventType } });
}
