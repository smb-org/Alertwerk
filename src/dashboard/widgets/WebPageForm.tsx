import { useWidgetDraft, type WidgetFormProps } from "./widget-draft";
import { webPageFields } from "./widget-values";
import { WebPageInputs } from "./WebPageInputs";

export function WebPageForm(props: WidgetFormProps) {
  const { draft, edit, problems } = useWidgetDraft(props, webPageFields);
  if (!draft) return null;

  return <WebPageInputs values={draft} edit={edit} problems={problems} widget={props.widget} />;
}
