import { judgeLoudness, type MediaLoudness } from "../../shared/loudness";
import { LoudnessMark } from "./LoudnessMark";

interface DialogLineProps {
  id: string;
  /** Where the slider stands, 0..100; the line judges that, not the stored value. */
  percent: number;
  trimEdited: boolean;
  measuring: boolean;
  /** The measurement that was asked for last failed. */
  failed: boolean;
  loudness: MediaLoudness | null;
  reference: number | null;
  disabled: boolean;
  onApply: (percent: number) => void;
  onMeasure: () => void;
}

/** Line under the slider of „Zuschnitt und Ton“. It keeps its height, so the dialog does not jump. */
export function DialogLine({ id, percent, trimEdited, measuring, failed, loudness, reference, disabled, onApply, onMeasure }: DialogLineProps) {
  let text: string;
  let button: { label: string; run: () => void } | null = null;
  let loud = false;
  if (percent === 0) text = "Das Video ist stumm.";
  else if (trimEdited) text = "Wird nach dem Speichern neu gemessen.";
  else if (measuring) text = "Lautstärke wird gemessen …";
  else if (failed && loudness?.state !== "ok") {
    text = "Das Video konnte nicht gemessen werden.";
    button = { label: loudness ? "Erneut messen" : "Lautstärke messen", run: onMeasure };
  } else if (!loudness) {
    text = "Noch nicht gemessen.";
    button = { label: "Lautstärke messen", run: onMeasure };
  } else if (loudness.state !== "ok") {
    if (loudness.state === "silent") text = "Das Video hat keinen Ton.";
    else {
      text = "Die Lautstärke lässt sich nicht messen. Der Regler geht trotzdem.";
      button = { label: "Erneut messen", run: onMeasure };
    }
  } else if (reference === null) text = "Für einen Vergleich müssen mindestens 3 Videos mit Ton gemessen sein.";
  else {
    const verdict = judgeLoudness(loudness.lufs, percent / 100, reference);
    loud = verdict.tooLoud;
    const suggested = verdict.suggestedPercent;
    text = !loud ? "Nicht lauter als die anderen Videos."
      : `Deutlich lauter als die anderen Videos.${suggested === null ? "" : ` Vorschlag: ${String(suggested)} %`}`;
    if (suggested !== null) button = { label: "Übernehmen", run: () => onApply(suggested) };
  }
  return <div className="trim-dialog-loudness" data-loudness-line>
    {loud && <LoudnessMark />}
    <p id={id} role="status">{text}</p>
    {button && <button type="button" className="btn-small" disabled={disabled} onClick={button.run}>{button.label}</button>}
  </div>;
}
