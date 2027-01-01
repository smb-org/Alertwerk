import { useState } from "react";
import { HotWordsInputs } from "./HotWordsInputs";
import { useWidgetDraft, type WidgetFormProps } from "./widget-draft";
import { hasTypedWords, hotWordsFields, noTypedWords } from "./widget-values";

export function HotWordsForm(props: WidgetFormProps) {
  const [typed, setTyped] = useState(noTypedWords);
  const { draft, edit, problems } = useWidgetDraft(props, hotWordsFields, hasTypedWords(typed));
  if (!draft) return null;

  return <HotWordsInputs values={draft} edit={edit} problems={problems} typed={typed}
    onTyped={(field, text) => setTyped((current) => ({ ...current, [field]: text }))} />;
}
