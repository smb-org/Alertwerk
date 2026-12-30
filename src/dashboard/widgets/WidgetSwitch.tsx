import { useId, useLayoutEffect, useRef } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import type { WidgetView } from "../../shared/widgets";
import { Icon } from "../shell/icons";
import { useWidgetWrites } from "./widget-data";
import { widgetScenes, widgetWhereText } from "./widget-scenes";
import { chatStateText, isWidgetEmpty, overlayDeniedText, overlayOutdatedText, widgetStateText } from "./widget-texts";
import "../styles/widgets.css";

/**
 * Zustand eines Widgets in Worten, Ein- und Ausblenden, „Erneut versuchen“; für Seite und Pult. Den Namen des Widgets
 * zeigt der Aufrufer. `canRetry`: Den Abgleich dürfen nur Besitzer und Admin anstoßen. Geschaltet wird in allen Szenen,
 * in denen das Widget liegt. `scenes` fehlt, solange die Liste nicht gelesen ist; `onPlace` führt in den Editor und fehlt,
 * wo der Aufrufer die Szenen selbst zur Wahl stellt.
 */
export function WidgetSwitch({ channelId, widget, canRetry, scenes, onPlace }: {
  channelId: string; widget: WidgetView; canRetry: boolean; scenes?: OverlayInfo[]; onPlace?: () => void;
}) {
  const { showWidget, hideWidget, retryChat } = useWidgetWrites(channelId);
  const stateId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const everywhereRef = useRef<HTMLButtonElement>(null);
  /** „Überall einblenden“ ist gelungen, der Link steht aber noch da. */
  const handsOver = useRef(false);
  const chat = chatStateText(widget.chat, canRetry);
  const isShown = widget.live !== null;
  const label = isShown ? "Ausblenden" : "Einblenden";
  const places = widgetScenes(widget, scenes);
  const isNowhere = places.isNowhere && !isShown;
  const blocksShow = chat.blocksShow || isWidgetEmpty(widget);
  // Einen Fehler hat der Schreibweg schon gemeldet. Einen zweiten Klick, während einer läuft, lässt er aus.
  const show = () => { void showWidget.run({ widget }).catch(() => undefined); };
  const toggle = () => { if (isShown) void hideWidget.run({ widget }).catch(() => undefined); else show(); };
  // Der Link verschwindet erst mit dem neuen Stand. Ein Fokus, der inzwischen woanders liegt, bleibt dort.
  const passFocus = () => {
    if (!handsOver.current || everywhereRef.current) return;
    handsOver.current = false;
    if (document.activeElement === document.body) toggleRef.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(passFocus);
  const showEverywhere = async () => {
    const shown = await showWidget.run({ widget }).catch(() => undefined);
    if (shown !== undefined) {
      handsOver.current = true;
      passFocus();
    } else if (document.activeElement === document.body) everywhereRef.current?.focus({ preventScroll: true });
  };
  const [state, ...rest] = widgetStateText(widget, chat.text).split(" · ");
  const where = widgetWhereText(state!, widget, places);
  // In keiner Szene zählt nur, was auch den Knopf „Erneut versuchen“ erklärt.
  const further = (isNowhere ? (chat.blocksShow ? [chat.text] : []) : rest).join(" · ");

  return <div className="wg-switch">
    <button ref={toggleRef} type="button" className="wg-toggle" aria-label={`${label}: ${widget.name}`} aria-describedby={stateId}
      disabled={!isShown && (blocksShow || isNowhere)} onClick={toggle}>{label}</button>
    <div className="wg-state">
      <p id={stateId} aria-live="polite">{places.isMulti || isNowhere
        // Lange Namen kürzt nur das Pult; Vorleser und Tooltip bekommen sie ganz.
        ? <><span className="wg-where" title={where}>{where}</span>
          {further && <><span className="wg-sep"> · </span><span>{further}</span></>}</>
        : [where, further].filter(Boolean).join(" · ")}</p>
      {places.isPartial && <button ref={everywhereRef} type="button" className="wg-link" aria-label={`Überall einblenden: ${widget.name}`}
        aria-describedby={stateId} disabled={blocksShow}
        onClick={() => { void showEverywhere(); }}>Überall einblenden</button>}
      {isNowhere && onPlace && <button type="button" className="wg-link" onClick={onPlace}>In einer Szene platzieren</button>}
      {chat.action === "retry" && <button type="button" className="wg-link" aria-label={`Erneut versuchen: ${widget.name}`}
        disabled={retryChat.isPending} onClick={() => { void retryChat.run().catch(() => undefined); }}>Erneut versuchen</button>}
      {isShown && widget.overlay_outdated && <p className="wg-outdated"><Icon name="warning" size={16} />
        <span>{overlayOutdatedText(widget.kind)}</span></p>}
      {isShown && widget.overlay_denied && <p className="wg-outdated"><Icon name="warning" size={16} />
        <span>{overlayDeniedText}</span></p>}
    </div>
  </div>;
}
