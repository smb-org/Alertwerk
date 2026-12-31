import { defaultWebPageSettings, type WebPageSettings } from "../../shared/web-page";
import { WIDGET_NAME_MAX, widgetKindInfo } from "../../shared/widgets";
import { useWidgetDraft, wholeNumber, type WidgetFields, type WidgetFormProps } from "./widget-draft";
import { addressBlockedText, isAddressBlocked, webPageHint, widgetFieldText } from "./widget-texts";
import { Field, FieldHelp } from "./WidgetField";

const webPage = widgetKindInfo("web_page")!;

/** `address` ist nur, was gerade eingegeben wird: Die gespeicherte kennt das Dashboard nicht. */
interface WebPageFields { address: string; w: string; h: string }

const fields: WidgetFields<WebPageFields> = {
  read(settings) {
    const { w, h } = { ...defaultWebPageSettings(), ...settings } as WebPageSettings;
    return { address: "", w: String(w), h: String(h) };
  },
  check: ({ w, h }) => webPage.validate({ w: wholeNumber(w), h: wholeNumber(h) }),
  address: ({ address }) => address.trim()
};

export function WebPageForm(props: WidgetFormProps) {
  const { draft, edit, problems } = useWidgetDraft(props, fields);
  if (!draft) return null;

  const errorOf = (field: string): string => problems[field] === undefined ? "" : widgetFieldText(field, problems[field]);
  const host = props.widget?.address_host ?? null;
  const isBlocked = props.widget !== undefined && isAddressBlocked(props.widget);
  const sizeError = errorOf("w") || errorOf("h");
  const side = (field: "w" | "h", label: string) =>
    <input className="wg-number" inputMode="numeric" autoComplete="off" aria-label={label} aria-describedby="wg-page-size-help"
      aria-invalid={problems[field] !== undefined} value={draft[field]} onChange={(event) => edit({ [field]: event.currentTarget.value })} />;

  return <div className="wg-web-page">
    <div className="wg-form">
      <Field id="wg-name" label="Name" error={errorOf("name")}>
        {(aria) => <input {...aria} className="wg-name" data-widget-name maxLength={WIDGET_NAME_MAX} autoComplete="off"
          value={draft.name} onChange={(event) => edit({ name: event.currentTarget.value })} />}
      </Field>
      <Field id="wg-address" label={host === null && !isBlocked ? "Adresse" : "Neue Adresse"} error={errorOf("address")}
        help={isBlocked ? addressBlockedText : host === null ? "" : <span className="wg-host">{host} ist eingetragen.</span>}>
        {(aria) => <input {...aria} type="url" autoComplete="off" spellCheck={false} placeholder="https://…" value={draft.address}
          onChange={(event) => edit({ address: event.currentTarget.value })} />}
      </Field>
      <fieldset className="wg-operators wg-schedule">
        <legend>Größe</legend>
        <div className="wg-sentence">
          {side("w", "Breite in Pixeln")}<span aria-hidden="true">×</span>{side("h", "Höhe in Pixeln")}<span>Pixel</span>
        </div>
        <FieldHelp id="wg-page-size" error={sizeError} help="So groß wie die Browserquelle, die der Dienst vorschlägt." />
      </fieldset>
    </div>
    <p className="mt-help wg-note">{webPageHint}</p>
  </div>;
}
