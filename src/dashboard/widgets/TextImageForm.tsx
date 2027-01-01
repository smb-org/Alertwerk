import { TextImageInputs, usePickedItem } from "./TextImageInputs";
import { useWidgetDraft, type WidgetFormProps } from "./widget-draft";
import { textImageFields } from "./widget-values";

export function TextImageForm(props: WidgetFormProps) {
  const { draft, edit, problems } = useWidgetDraft(props, textImageFields);
  const picked = usePickedItem();
  if (!draft) return null;

  return <TextImageInputs channelId={props.channelId} values={draft} edit={edit} problems={problems} picked={picked} />;
}
