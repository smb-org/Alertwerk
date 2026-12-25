import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type SyntheticEvent } from "react";
/**
 * Bis zu dieser Breite ist die Spalte eingeklappt. Dieselbe Abfrage steht in `legacy.css`. Die breite
 * Lage ist ihre Verneinung, damit auch gebrochene Breiten (Browserzoom) zwischen 1279 und 1280 px
 * eindeutig sind.
 */
const NARROW = "(max-width: 1279px)";
const CONTROLS = "a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)";

type MountRef = (element: HTMLDivElement | null) => void;
type AsideSection = "rules" | "voice";

/** Aufklappzeile unter 1280 px und ob sie dort zu Beginn offen ist. */
const columns: Record<AsideSection, { summary: string; open: boolean }> = {
  rules: { summary: "Vorschau und Test", open: false },
  voice: { summary: "Vorhören", open: true }
};

/**
 * Rahmen der Seitenspalte. Bereiche füllen ihren Platz per Portal, `on…Mount` reicht das Element dafür
 * hinaus. Die Stimme hat nur dann eine Spalte, wenn jemand ihren Platz abnimmt.
 */
export function Aside({ activeSection, onRulePreviewMount, onRuleTestMount, onVoiceMount }: {
  channelId: string; activeSection: string;
  onRulePreviewMount?: MountRef; onRuleTestMount?: MountRef; onVoiceMount?: MountRef;
}) {
  const filled = activeSection === "voice" ? onVoiceMount !== undefined : Object.hasOwn(columns, activeSection);
  const section = filled ? activeSection as AsideSection : null;
  const { detailsRef, contentRef, summaryProps, onToggle } = useColumnState(section);
  return <aside className="section-aside" data-settings-aside hidden={section === null}>
    <details ref={detailsRef} onToggle={onToggle}>
      <summary {...summaryProps}>{section && columns[section].summary}</summary>
      <div className="aside-content" ref={contentRef} tabIndex={-1}>
        <section className="card aside-card" hidden={section !== "rules"}>
          <h2>Vorschau</h2>
          <div className="contents" data-rule-preview-mount ref={onRulePreviewMount} />
        </section>
        <section className="card aside-card" data-rule-test hidden={section !== "rules"}>
          <h2>Testen</h2>
          <div className="contents" data-rule-test-mount ref={onRuleTestMount} />
        </section>
        <div className="contents" data-aside-slot="voice" hidden={section !== "voice"} ref={onVoiceMount} />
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
