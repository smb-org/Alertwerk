import { WIDGET_NAME_MAX, type WidgetView } from "../../shared/widgets";
import { addressBlockedText, isAddressBlocked, webPageHints } from "./widget-texts";
import type { WebPageValues } from "./widget-values";
import { Field, FieldHelp, problemText, type InputsProps } from "./WidgetField";

/** `widget` ist das gespeicherte: Von seiner Adresse kennt das Dashboard nur den Host. */
type Props = InputsProps<WebPageValues> & { widget: WidgetView | undefined };

/** Alle Gruppen offen. */
export function WebPageInputs(props: Props) {
  return <div className="wg-web-page">
    <WebPageBasics {...props} />
    <WebPageHint />
  </div>;
}

/** Gruppe: Name, Adresse, Größe. */
export function WebPageBasics({ values, edit, problems, widget, idPrefix = "wg" }: Props) {
  const host = widget?.address_host ?? null;
  const isBlocked = widget !== undefined && isAddressBlocked(widget);
  const sizeError = problemText(problems, "w") || problemText(problems, "h");
  const side = (field: "w" | "h", label: string) =>
    <input className="wg-number" inputMode="numeric" autoComplete="off" aria-label={label}
      aria-describedby={`${idPrefix}-page-size-help`} aria-invalid={problems[field] !== undefined} value={values[field]}
      onChange={(event) => edit({ [field]: event.currentTarget.value })} />;

  return <div className="wg-form">
    <Field id={`${idPrefix}-name`} label="Name" error={problemText(problems, "name")}>
      {(aria) => <input {...aria} className="wg-name" data-widget-name maxLength={WIDGET_NAME_MAX} autoComplete="off"
        value={values.name} onChange={(event) => edit({ name: event.currentTarget.value })} />}
    </Field>
    <Field id={`${idPrefix}-address`} label={host === null && !isBlocked ? "Adresse" : "Neue Adresse"}
      error={problemText(problems, "address")}
      help={isBlocked ? addressBlockedText : host === null ? "" : <span className="wg-host">{host} ist eingetragen.</span>}>
      {(aria) => <input {...aria} type="url" autoComplete="off" spellCheck={false} placeholder="https://…" value={values.address}
        onChange={(event) => edit({ address: event.currentTarget.value })} />}
    </Field>
    <fieldset className="wg-operators wg-schedule">
      <legend>Größe</legend>
      <div className="wg-sentence">
        {side("w", "Breite in Pixeln")}<span aria-hidden="true">×</span>{side("h", "Höhe in Pixeln")}<span>Pixel</span>
      </div>
      <FieldHelp id={`${idPrefix}-page-size`} error={sizeError} help="So groß wie die Browserquelle, die der Dienst vorschlägt." />
    </fieldset>
  </div>;
}

/** Gruppe: Vor dem Stream prüfen. */
export function WebPageHint({ isCompact = false }: { isCompact?: boolean }) {
  return <div className="wg-note">{(isCompact ? webPageHints : [webPageHints.join(" ")]).map((text) =>
    <p key={text} className="mt-help">{text}</p>)}</div>;
}
