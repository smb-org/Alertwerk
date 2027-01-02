/** Rechts zum gewählten Widget: sein Inhalt. Die Felder sind dieselben wie unter „Widgets“, hier schreiben sie in den Entwurf der Szene. */
import { useId, useLayoutEffect, type ReactNode } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import type { WidgetView } from "../../shared/widgets";
import type { EditorMedia } from "../editor/preview";
import "../styles/widgets.css";
import { HotWordsBasics, HotWordsChat, HotWordsLists } from "../widgets/HotWordsInputs";
import { ItemPreview, TextImageEntries, TextImageSetup, TextImageStyle } from "../widgets/TextImageInputs";
import { WebPageBasics, WebPageHint } from "../widgets/WebPageInputs";
import { pickedItem, type HotWordsValues, type Named, type TextImageValues, type WebPageValues } from "../widgets/widget-values";
import { onceClicked } from "./once-clicked";
import type { Conflict } from "./scene-conflicts";
import type { ContentPatch } from "./scene-content";
import { contentGroups, groupOfProblem, groupSummary, groupTitles, othersText, type ContentGroup } from "./scene-content-groups";
import { widgetTarget } from "./scene-geometry";
import { GO_TO_WIDGETS_LABEL, ONLY_HERE_TEXT, OPEN_WIDGET_LABEL, UNKNOWN_KIND_TEXT } from "./scene-texts";
import { SceneNames } from "./SceneDetails";
import type { ContentPanel } from "./use-content-panel";
import type { SceneEdits } from "./use-scene-draft";

type Content = NonNullable<ReturnType<SceneEdits["contentOf"]>>;
export type ContentConflict = Extract<Conflict, { kind: "content" }>;

interface SceneContentProps {
  channelId: string;
  /** Mit dem Entwurf darüber. */
  widget: WidgetView;
  /** Wie es gespeichert ist: Eingetragen ist nur dessen Adresse. */
  saved: WidgetView | undefined;
  sceneKey: string;
  scenes: readonly OverlayInfo[] | undefined;
  media: readonly EditorMedia[];
  /** `null` bei einer unbekannten Art. */
  content: Content | null;
  conflict: ContentConflict | undefined;
  isLocked: boolean;
  /** Ob die Bühne das Widget gerade zeichnet. */
  isOnStage: boolean;
  /** In einer Spalte steht die Bühne weit darüber. */
  isSingle: boolean;
  panel: ContentPanel;
  onEdit: (patch: ContentPatch) => void;
  onKeep: () => void;
  onTake: () => void;
  onOpenWidget: (id: number) => void;
  canCopy: boolean;
  copyBlocked: string | null;
  copyPending: boolean;
  onCopy: () => void;
}

export function SceneContent(props: SceneContentProps) {
  const copyReasonId = useId();
  const { widget, sceneKey, scenes, media, content, conflict, onKeep, onTake, onOpenWidget, canCopy, copyBlocked, copyPending, onCopy } = props;
  const elsewhere = widget.places.map(({ overlay }) => overlay).filter((key) => key !== sceneKey);
  const way = (label: string) =>
    <button type="button" className="scene-link" data-scene-open={widgetTarget(widget)} onClick={() => onOpenWidget(widget.id)}>{label}</button>;

  return <div className="scene-chosen-group scene-content" data-scene-content>
    <div className="scene-content-head"><h3>Inhalt</h3>
      {canCopy && <button type="button" className="scene-content-copy" aria-disabled={copyPending || copyBlocked !== null || undefined}
        aria-describedby={copyBlocked ? copyReasonId : undefined} title={copyBlocked ?? undefined}
        {...onceClicked(() => { if (!copyPending && copyBlocked === null) onCopy(); })}>
        {copyPending ? "Kopie wird angelegt …" : "Hier als Kopie"}
      </button>}
      {canCopy && copyBlocked && <span id={copyReasonId} className="sr-only">{copyBlocked}</span>}
    </div>
    <p className="scene-settings-note">{elsewhere.length === 0 ? ONLY_HERE_TEXT
      : <>Gilt überall, auch in <SceneNames keys={elsewhere} scenes={scenes} />.</>}</p>
    {conflict && <section className="scene-content-conflict" data-content-conflict aria-label="Inhalt nebenan geändert">
      <strong>Nebenan geändert</strong>
      <ul>{conflict.fields.map((field) => <li key={field}>{othersText(field, conflict.theirs, media)}</li>)}</ul>
      <div>
        <button type="button" {...onceClicked(onKeep)}>Meine Eingaben behalten</button>
        <button type="button" {...onceClicked(onTake)}>Stand von nebenan übernehmen</button>
      </div>
    </section>}
    {content === null ? <><p className="scene-settings-note">{UNKNOWN_KIND_TEXT}</p>{way(OPEN_WIDGET_LABEL)}</>
      : <>
        {content.held !== undefined && <div className="scene-content-held"><p role="status">{content.held}</p>{way(GO_TO_WIDGETS_LABEL)}</div>}
        <ContentFields {...props} content={content} />
      </>}
  </div>;
}

/** Oben das oft Gebrauchte, darunter die Gruppen. */
function ContentFields({ channelId, widget: { kind }, saved, media, content, isLocked, isOnStage, isSingle, panel, onEdit }:
  Omit<SceneContentProps, "content"> & { content: Content }) {
  const { inputs, typed, problems, held } = content;
  const { open, setOpen, picked } = panel;
  const isDisabled = isLocked || held !== undefined;
  const groups = contentGroups(kind);
  const wrong = groups.filter((group) => Object.keys(problems).some((field) => groupOfProblem(kind, field) === group)).join(" ");
  // Ein Fehler soll zu sehen sein. Wer die Gruppe danach zuklappt, behält recht.
  useLayoutEffect(() => {
    for (const group of wrong === "" ? [] : wrong.split(" ")) setOpen(group as ContentGroup, true);
  }, [setOpen, wrong]);

  const shared = { edit: (patch: ContentPatch["inputs"]) => onEdit({ inputs: patch }), problems, idPrefix: "sc", isCompact: true };
  // `inputs` gehört zur Art des Widgets, siehe `widgetFieldsOf`.
  const hotWords = { ...shared, values: inputs as unknown as Named<HotWordsValues> };
  const textImage = { ...shared, values: inputs as unknown as Named<TextImageValues>, picked };

  function basics(): ReactNode {
    if (kind === "hot_words") return <HotWordsBasics {...hotWords} />;
    if (kind === "web_page") return <WebPageBasics {...shared} values={inputs as unknown as Named<WebPageValues>} widget={saved} />;
    const { item } = pickedItem(textImage.values.items, picked.index);
    return <>
      {item && (!isOnStage || isSingle) && <ItemPreview item={item} format={textImage.values.format} media={media} />}
      <TextImageEntries {...textImage} channelId={channelId} />
    </>;
  }

  const inGroup: Record<ContentGroup, () => ReactNode> = {
    style: () => <TextImageStyle {...textImage} />,
    setup: () => <TextImageSetup {...textImage} />,
    chat: () => <HotWordsChat {...hotWords} />,
    lists: () => <HotWordsLists {...hotWords} typed={typed} onTyped={(field, text) => onEdit({ typed: { [field]: text } })} />,
    hint: () => <WebPageHint isCompact />
  };

  return <>
    <fieldset className="scene-content-fields" disabled={isDisabled}>{basics()}</fieldset>
    <div className="scene-folds">{groups.map((group) => <Fold key={group} title={groupTitles[group]} summary={groupSummary(group, inputs, picked.index)}
      isOpen={open.has(group)} isDisabled={isDisabled} onToggle={(isOpen) => setOpen(group, isOpen)}>{inGroup[group]}</Fold>)}</div>
  </>;
}

/** Zugeklappt nennt die Zeile den Stand. Sie lässt sich auch öffnen, solange die Felder gesperrt sind. */
function Fold({ title, summary, isOpen, isDisabled, onToggle, children }: {
  title: string; summary: string; isOpen: boolean; isDisabled: boolean; onToggle: (isOpen: boolean) => void; children: () => ReactNode;
}) {
  const id = useId();
  return <div className="scene-fold">
    <h3><button type="button" aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} onClick={() => onToggle(!isOpen)}>
      <span>{title}</span>{" "}<span className="scene-fold-summary" title={summary}>{summary}</span>
      <span className="scene-fold-way" aria-hidden="true">{isOpen ? "zuklappen" : "zeigen"}</span>
    </button></h3>
    {isOpen && <fieldset id={id} className="scene-content-fields" aria-label={title} disabled={isDisabled}>{children()}</fieldset>}
  </div>;
}
