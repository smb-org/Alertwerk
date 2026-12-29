import { useId } from "react";
import type { WidgetView } from "../../shared/widgets";
import { Icon } from "../shell/icons";
import { useWidgetWrites } from "./widget-data";
import { chatStateText, isWidgetEmpty, overlayOutdatedText, widgetStateText } from "./widget-texts";
import "../styles/widgets.css";

/**
 * Zustand eines Widgets in Worten, Ein- und Ausblenden, „Erneut versuchen“; für Seite und Pult. Den Namen des Widgets
 * zeigt der Aufrufer. `canRetry`: Den Abgleich dürfen nur Besitzer und Admin anstoßen.
 */
export function WidgetSwitch({ channelId, widget, canRetry }: { channelId: string; widget: WidgetView; canRetry: boolean }) {
  const { showWidget, hideWidget, retryChat } = useWidgetWrites(channelId);
  const stateId = useId();
  const chat = chatStateText(widget.chat, canRetry);
  const isShown = widget.live !== null;
  const label = isShown ? "Ausblenden" : "Einblenden";
  // Einen Fehler hat der Schreibweg schon gemeldet. Einen zweiten Klick, während einer läuft, lässt er aus.
  const toggle = () => { void (isShown ? hideWidget : showWidget).run({ id: widget.id }).catch(() => undefined); };

  return <div className="wg-switch">
    <button type="button" className="wg-toggle" aria-label={`${label}: ${widget.name}`} aria-describedby={stateId}
      disabled={!isShown && (chat.blocksShow || isWidgetEmpty(widget))} onClick={toggle}>{label}</button>
    <div className="wg-state">
      <p id={stateId} aria-live="polite">{widgetStateText(widget, chat.text)}</p>
      {chat.action === "retry" && <button type="button" className="wg-link" aria-label={`Erneut versuchen: ${widget.name}`}
        disabled={retryChat.isPending} onClick={() => { void retryChat.run().catch(() => undefined); }}>Erneut versuchen</button>}
      {isShown && widget.overlay_outdated && <p className="wg-outdated"><Icon name="warning" size={16} />
        <span>{overlayOutdatedText(widget.kind)}</span></p>}
    </div>
  </div>;
}
